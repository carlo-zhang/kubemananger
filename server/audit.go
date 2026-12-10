package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const auditMemoryLimit = 2000

var (
	auditStorageState      atomic.Value
	auditRetentionDays     = 90
	auditBackRetentionDays = 30
	auditShellCommands     = false
	auditSettingsMu        sync.RWMutex
	auditBackLog           struct {
		sync.Mutex
		Items []auditEntry
	}
)

type auditSettings struct {
	RetentionDays     int  `json:"retentionDays"`
	BackRetentionDays int  `json:"backRetentionDays"`
	ShellCommandAudit bool `json:"shellCommandAudit"`
}

type auditRequestMetadata struct {
	Namespace, Kind, Name, Action, Detail string
}

type auditMetadataContextKey struct{}

var auditColumns = "id,time_ms,actor_id,actor,platform_role,source_ip,http_method,http_path,operation_type,cluster_id,namespace,resource_kind,resource_name,status_code,duration_ms,user_agent,details,archived_at"

func init() { auditStorageState.Store("temporary") }

func auditStorageStatus() string {
	value, _ := auditStorageState.Load().(string)
	if value == "" {
		return "temporary"
	}
	return value
}

func auditEnvDays(name string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 1 || value > 3650 {
		return fallback
	}
	return value
}

func initAuditStore(ctx context.Context) error {
	setAuditSettings(auditSettings{RetentionDays: auditEnvDays("AUDIT_RETENTION_DAYS", 90), BackRetentionDays: auditEnvDays("AUDIT_BACK_RETENTION_DAYS", 30)})
	if platformDB == nil {
		auditStorageState.Store("temporary")
		return errors.New("platform database is not configured")
	}
	for _, table := range []string{"audit_logs", "audit_logs_back"} {
		statement := fmt.Sprintf(`CREATE TABLE IF NOT EXISTS %s (
			id VARCHAR(64) PRIMARY KEY,
			time_ms BIGINT NOT NULL,
			actor_id VARCHAR(64) NOT NULL DEFAULT '',
			actor VARCHAR(64) NOT NULL DEFAULT '',
			platform_role VARCHAR(32) NOT NULL DEFAULT '',
			source_ip VARCHAR(128) NOT NULL DEFAULT '',
			http_method VARCHAR(16) NOT NULL DEFAULT '',
			http_path VARCHAR(512) NOT NULL DEFAULT '',
			operation_type VARCHAR(96) NOT NULL DEFAULT '',
			cluster_id VARCHAR(128) NOT NULL DEFAULT '',
			namespace VARCHAR(128) NOT NULL DEFAULT '',
			resource_kind VARCHAR(128) NOT NULL DEFAULT '',
			resource_name VARCHAR(253) NOT NULL DEFAULT '',
			status_code INTEGER NOT NULL DEFAULT 0,
			duration_ms BIGINT NOT NULL DEFAULT 0,
			user_agent VARCHAR(512) NOT NULL DEFAULT '',
			details TEXT NOT NULL,
			archived_at BIGINT NULL
		)`, table)
		if _, err := platformDB.ExecContext(ctx, statement); err != nil {
			auditStorageState.Store("temporary")
			return fmt.Errorf("migrate %s: %w", table, err)
		}
	}
	if _, err := platformDB.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS platform_audit_settings (
		id INTEGER PRIMARY KEY,
		retention_days INTEGER NOT NULL,
		back_retention_days INTEGER NOT NULL,
		shell_command_audit INTEGER NOT NULL DEFAULT 0,
		updated_at BIGINT NOT NULL
	)`); err != nil {
		auditStorageState.Store("temporary")
		return fmt.Errorf("migrate audit settings: %w", err)
	}
	if _, err := platformDB.ExecContext(ctx, `ALTER TABLE platform_audit_settings ADD COLUMN shell_command_audit INTEGER NOT NULL DEFAULT 0`); err != nil && !duplicateColumnError(err) {
		auditStorageState.Store("temporary")
		return fmt.Errorf("migrate shell command audit setting: %w", err)
	}
	if err := loadOrCreateAuditSettings(ctx); err != nil {
		auditStorageState.Store("temporary")
		return err
	}
	indexes := []string{
		`CREATE INDEX audit_logs_time_idx ON audit_logs (time_ms)`,
		`CREATE INDEX audit_logs_actor_idx ON audit_logs (actor)`,
		`CREATE INDEX audit_logs_operation_idx ON audit_logs (operation_type)`,
		`CREATE INDEX audit_logs_cluster_idx ON audit_logs (cluster_id)`,
		`CREATE INDEX audit_logs_source_ip_idx ON audit_logs (source_ip)`,
		`CREATE INDEX audit_logs_resource_idx ON audit_logs (resource_kind,resource_name)`,
		`CREATE INDEX audit_logs_back_time_idx ON audit_logs_back (time_ms)`,
		`CREATE INDEX audit_logs_back_archived_idx ON audit_logs_back (archived_at)`,
		`CREATE INDEX audit_logs_back_source_ip_idx ON audit_logs_back (source_ip)`,
		`CREATE INDEX audit_logs_back_resource_idx ON audit_logs_back (resource_kind,resource_name)`,
	}
	for _, statement := range indexes {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil && !auditIndexExistsError(err) {
			auditStorageState.Store("temporary")
			return fmt.Errorf("create audit index: %w", err)
		}
	}
	auditStorageState.Store("database")
	if err := maintainAuditStore(ctx); err != nil {
		log.Printf("audit retention maintenance: %v", err)
	}
	go func() {
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			maintenanceCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			if err := maintainAuditStore(maintenanceCtx); err != nil {
				log.Printf("audit retention maintenance: %v", err)
			}
			cancel()
		}
	}()
	return nil
}

func setAuditSettings(settings auditSettings) {
	auditSettingsMu.Lock()
	auditRetentionDays = settings.RetentionDays
	auditBackRetentionDays = settings.BackRetentionDays
	auditShellCommands = settings.ShellCommandAudit
	auditSettingsMu.Unlock()
}

func currentAuditSettings() auditSettings {
	auditSettingsMu.RLock()
	defer auditSettingsMu.RUnlock()
	return auditSettings{RetentionDays: auditRetentionDays, BackRetentionDays: auditBackRetentionDays, ShellCommandAudit: auditShellCommands}
}

func loadOrCreateAuditSettings(ctx context.Context) error {
	var settings auditSettings
	var shellCommandAudit int
	err := platformDB.QueryRowContext(ctx, `SELECT retention_days,back_retention_days,shell_command_audit FROM platform_audit_settings WHERE id=1`).Scan(&settings.RetentionDays, &settings.BackRetentionDays, &shellCommandAudit)
	settings.ShellCommandAudit = shellCommandAudit != 0
	if errors.Is(err, sql.ErrNoRows) {
		settings = currentAuditSettings()
		_, err = platformDB.ExecContext(ctx, bindSQL(`INSERT INTO platform_audit_settings (id,retention_days,back_retention_days,shell_command_audit,updated_at) VALUES (?,?,?,?,?)`), 1, settings.RetentionDays, settings.BackRetentionDays, boolInt(settings.ShellCommandAudit), time.Now().UnixMilli())
	}
	if err != nil {
		return fmt.Errorf("initialize audit settings: %w", err)
	}
	if !validAuditSettings(settings) {
		return errors.New("stored audit settings are outside the supported range")
	}
	setAuditSettings(settings)
	return nil
}

func validAuditSettings(settings auditSettings) bool {
	return settings.RetentionDays >= 1 && settings.RetentionDays <= 3650 && settings.BackRetentionDays >= 1 && settings.BackRetentionDays <= 3650
}

func auditIndexExistsError(err error) bool {
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "already exists") || strings.Contains(message, "duplicate key name") || strings.Contains(message, "duplicate relation")
}

func maintainAuditStore(ctx context.Context) error {
	if platformDB == nil || auditStorageStatus() == "temporary" {
		return nil
	}
	tx, err := platformDB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	settings := currentAuditSettings()
	activeCutoff := time.Now().AddDate(0, 0, -settings.RetentionDays).UnixMilli()
	if _, err = archiveAuditRows(ctx, tx, "time_ms<?", time.Now().UnixMilli(), activeCutoff); err != nil {
		tx.Rollback()
		return err
	}
	backCutoff := time.Now().AddDate(0, 0, -settings.BackRetentionDays).UnixMilli()
	if _, err = tx.ExecContext(ctx, bindSQL(`DELETE FROM audit_logs_back WHERE archived_at IS NOT NULL AND archived_at<?`), backCutoff); err != nil {
		tx.Rollback()
		return err
	}
	return tx.Commit()
}

func archiveAuditRows(ctx context.Context, tx *sql.Tx, where string, archivedAt int64, args ...any) (int64, error) {
	var count int64
	countQuery := `SELECT COUNT(*) FROM audit_logs`
	if where != "" {
		countQuery += " WHERE " + where
	}
	if err := tx.QueryRowContext(ctx, bindSQL(countQuery), args...).Scan(&count); err != nil {
		return 0, err
	}
	if count == 0 {
		return 0, nil
	}
	selectColumns := strings.TrimSuffix(auditColumns, ",archived_at")
	insert := fmt.Sprintf(`INSERT INTO audit_logs_back (%s) SELECT %s,? FROM audit_logs`, auditColumns, selectColumns)
	if where != "" {
		insert += " WHERE " + where
	}
	insertArgs := append([]any{archivedAt}, args...)
	if _, err := tx.ExecContext(ctx, bindSQL(insert), insertArgs...); err != nil {
		return 0, err
	}
	deleteQuery := `DELETE FROM audit_logs`
	if where != "" {
		deleteQuery += " WHERE " + where
	}
	if _, err := tx.ExecContext(ctx, bindSQL(deleteQuery), args...); err != nil {
		return 0, err
	}
	return count, nil
}

func auditSourceIP(r *http.Request) string {
	if strings.EqualFold(os.Getenv("KUBEMANAGER_TRUST_PROXY"), "true") {
		if forwarded := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-For"), ",")[0]); forwarded != "" {
			return truncateAuditText(forwarded, 128)
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil {
		return truncateAuditText(host, 128)
	}
	return truncateAuditText(strings.TrimSpace(r.RemoteAddr), 128)
}

func truncateAuditText(value string, limit int) string {
	value = strings.TrimSpace(value)
	if len(value) > limit {
		return value[:limit]
	}
	return value
}

func auditOperation(r *http.Request) string {
	path := r.URL.Path
	switch path {
	case "/api/auth/login":
		return "auth.login"
	case "/api/auth/logout":
		return "auth.logout"
	case "/api/apply":
		return "resource.apply"
	case "/api/resource":
		if r.Method == http.MethodDelete {
			return "resource.delete"
		}
		return "resource.update"
	case "/api/image":
		return "workload.image.update"
	case "/api/scale":
		return "workload.scale"
	case "/api/restart", "/api/rollout":
		return "workload.rollout"
	case "/api/workload-state":
		return "workload.state"
	case "/api/file", "/api/files":
		return "container.file"
	case "/api/node":
		return "node.manage"
	case "/api/helm", "/api/helm-release":
		return "helm.manage"
	case "/api/port-forward":
		return "port-forward.manage"
	case "/api/platform-users":
		switch r.Method {
		case http.MethodPost:
			return "platform-user.create"
		case http.MethodPut, http.MethodPatch:
			return "platform-user.update"
		case http.MethodDelete:
			return "platform-user.delete"
		default:
			return "platform-user.manage"
		}
	case "/api/platform-groups":
		switch r.Method {
		case http.MethodPost:
			return "platform-group.create"
		case http.MethodPut, http.MethodPatch:
			return "platform-group.update"
		case http.MethodDelete:
			return "platform-group.delete"
		default:
			return "platform-group.manage"
		}
	case "/api/platform-user-permissions":
		return "platform-user.permission.update"
	case "/api/platform-rbac-templates":
		return "platform-rbac-template.manage"
	case "/api/platform-rbac-bindings":
		if r.Method == http.MethodDelete {
			return "platform-rbac-binding.delete"
		}
		return "platform-rbac-binding.create"
	case "/api/platform-security":
		return "platform-security.update"
	case "/api/platform-users/reset-password":
		return "platform-user.password.reset"
	case "/api/platform-users/unlock":
		return "platform-user.unlock"
	case "/api/platform-users/reset-totp":
		return "platform-user.totp.reset"
	case "/api/clusters", "/api/clusters/test":
		return "cluster.manage"
	case "/api/rbac":
		return "rbac.manage"
	case "/api/helm-repos":
		return "helm.repository"
	case "/api/exec":
		return "container.exec"
	case "/api/audit/settings":
		return "audit.settings.update"
	case "/api/audit/clear":
		return "audit.clear"
	}
	switch r.Method {
	case http.MethodPost:
		return "resource.create-or-action"
	case http.MethodPut, http.MethodPatch:
		return "resource.update"
	case http.MethodDelete:
		return "resource.delete"
	default:
		return strings.ToLower(r.Method)
	}
}

func shouldAuditRequest(r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, "/api/") || r.Method == http.MethodGet || r.Method == http.MethodHead || r.Method == http.MethodOptions {
		return false
	}
	switch r.URL.Path {
	case "/api/validate", "/api/manifest-format", "/api/complete", "/api/rbac/check":
		return false
	default:
		return true
	}
}

// captureAuditRequestMetadata extracts only resource identity and action names.
// It deliberately never stores raw request bodies, Secret data, passwords,
// kubeconfigs, file contents or command input.
func captureAuditRequestMetadata(r *http.Request) *http.Request {
	if r.Body == nil || r.Method == http.MethodGet || r.Method == http.MethodHead || r.ContentLength <= 0 || r.ContentLength > maxYAMLDocumentBytes {
		return r
	}
	contentType := strings.ToLower(r.Header.Get("Content-Type"))
	if !strings.Contains(contentType, "json") && !strings.Contains(contentType, "yaml") && r.URL.Path != "/api/apply" {
		return r
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxYAMLDocumentBytes+1))
	if err != nil || len(body) > maxYAMLDocumentBytes {
		return r
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	metadata := auditRequestMetadata{}
	var input struct {
		Namespace string `json:"namespace"`
		Kind      string `json:"kind"`
		Name      string `json:"name"`
		Action    string `json:"action"`
		Service   string `json:"service"`
		Pod       string `json:"pod"`
		Username  string `json:"username"`
		Metadata  struct {
			Namespace string `json:"namespace"`
			Name      string `json:"name"`
		} `json:"metadata"`
	}
	if json.Unmarshal(body, &input) == nil {
		metadata.Namespace = firstAuditValue(input.Namespace, input.Metadata.Namespace)
		metadata.Kind = input.Kind
		metadata.Name = firstAuditValue(input.Name, input.Metadata.Name, input.Service, input.Pod, input.Username)
		metadata.Action = input.Action
	}
	if r.URL.Path == "/api/apply" {
		if documents, decodeErr := decodeManifestDocuments(body); decodeErr == nil && len(documents) > 0 {
			var first manifestAuthorizationMetadata
			if documents[0].Decode(&first) == nil {
				metadata.Namespace = first.Metadata.Namespace
				metadata.Kind = first.Kind
				metadata.Name = first.Metadata.Name
				metadata.Detail = fmt.Sprintf("documents=%d", len(documents))
			}
		}
	}
	applyAuditEndpointDefaults(r, &metadata)
	if metadata == (auditRequestMetadata{}) {
		return r
	}
	return r.WithContext(context.WithValue(r.Context(), auditMetadataContextKey{}, metadata))
}

func firstAuditValue(values ...string) string {
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			return value
		}
	}
	return ""
}

func applyAuditEndpointDefaults(r *http.Request, metadata *auditRequestMetadata) {
	switch r.URL.Path {
	case "/api/platform-users", "/api/platform-users/reset-password", "/api/platform-users/unlock", "/api/platform-users/reset-totp":
		metadata.Kind = "PlatformUser"
	case "/api/platform-groups":
		metadata.Kind = "PlatformUserGroup"
		// For PUT/DELETE prefer the id in the query string; on create the
		// group name is already captured from the JSON "name" field above.
		if id := r.URL.Query().Get("id"); id != "" {
			metadata.Name = id
		}
	case "/api/platform-user-permissions":
		metadata.Kind, metadata.Name = "PlatformUserPermission", r.URL.Query().Get("userId")
	case "/api/platform-rbac-templates":
		metadata.Kind, metadata.Name = "KubernetesRoleTemplate", r.URL.Query().Get("id")
	case "/api/platform-rbac-bindings":
		metadata.Kind, metadata.Name = "KubernetesRoleBinding", r.URL.Query().Get("id")
	case "/api/platform-security":
		metadata.Kind, metadata.Name = "PlatformSecurity", "login-policy"
	case "/api/audit/settings":
		metadata.Kind, metadata.Name = "AuditSettings", "retention-policy"
	case "/api/node":
		metadata.Kind = "Node"
	case "/api/port-forward":
		metadata.Kind = "Service"
	case "/api/image", "/api/scale", "/api/restart", "/api/rollout", "/api/workload-state":
		if metadata.Kind == "" {
			metadata.Kind = "Workload"
		}
	}
}

func safeAuditDetails(r *http.Request) string {
	values := r.URL.Query()
	parts := make([]string, 0, len(values))
	for key, items := range values {
		lower := strings.ToLower(key)
		if strings.Contains(lower, "password") || strings.Contains(lower, "token") || strings.Contains(lower, "secret") || strings.Contains(lower, "cookie") || strings.Contains(lower, "dsn") || strings.Contains(lower, "kubeconfig") || strings.Contains(lower, "authorization") {
			continue
		}
		for _, value := range items {
			parts = append(parts, key+"="+truncateAuditText(value, 256))
		}
	}
	sort.Strings(parts)
	if metadata, ok := r.Context().Value(auditMetadataContextKey{}).(auditRequestMetadata); ok {
		if metadata.Action != "" {
			parts = append(parts, "action="+truncateAuditText(metadata.Action, 96))
		}
		if metadata.Detail != "" {
			parts = append(parts, truncateAuditText(metadata.Detail, 256))
		}
	}
	return truncateAuditText(strings.Join(parts, "&"), 2048)
}

func auditResourceFields(r *http.Request) (namespace, kind, name string) {
	query := r.URL.Query()
	namespace = query.Get("namespace")
	kind = query.Get("kind")
	if kind == "" {
		kind = query.Get("resource")
	}
	name = query.Get("name")
	if name == "" {
		name = query.Get("pod")
	}
	if name == "" {
		name = query.Get("service")
	}
	metadata, _ := r.Context().Value(auditMetadataContextKey{}).(auditRequestMetadata)
	applyAuditEndpointDefaults(r, &metadata)
	namespace = firstAuditValue(metadata.Namespace, namespace)
	kind = firstAuditValue(metadata.Kind, kind)
	name = firstAuditValue(metadata.Name, name)
	if name == "" {
		name = firstAuditValue(query.Get("id"), query.Get("userId"))
	}
	return truncateAuditText(namespace, 128), truncateAuditText(kind, 128), truncateAuditText(name, 253)
}

func recordHTTPRequestAudit(r *http.Request, status, durationMS int) {
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	namespace, kind, name := auditResourceFields(r)
	recordAuditEntry(auditEntry{
		ID: randomID(), Time: time.Now().UTC().Format(time.RFC3339Nano), ActorID: identity.ID,
		Actor: identity.Username, Role: identity.Role, SourceIP: auditSourceIP(r), Method: r.Method,
		Path: r.URL.Path, Operation: auditOperation(r), Cluster: clusterIDFromRequest(r), Namespace: namespace,
		ResourceKind: kind, ResourceName: name, Status: status, DurationMS: durationMS,
		UserAgent: truncateAuditText(r.UserAgent(), 512), Details: safeAuditDetails(r),
	})
}

// recordAuditEvent is the explicit audit hook for long-lived shell and other
// operations which do not fit the normal non-GET request middleware. Details
// must be metadata only; never pass terminal input, passwords, tokens or DSNs.
func recordAuditEvent(r *http.Request, operation, namespace, kind, name string, status, durationMS int, details string) {
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	recordAuditEntry(auditEntry{
		ID: randomID(), Time: time.Now().UTC().Format(time.RFC3339Nano), ActorID: identity.ID,
		Actor: identity.Username, Role: identity.Role, SourceIP: auditSourceIP(r), Method: r.Method,
		Path: r.URL.Path, Operation: truncateAuditText(operation, 96), Cluster: clusterIDFromRequest(r),
		Namespace: truncateAuditText(namespace, 128), ResourceKind: truncateAuditText(kind, 128), ResourceName: truncateAuditText(name, 253),
		Status: status, DurationMS: durationMS, UserAgent: truncateAuditText(r.UserAgent(), 512), Details: truncateAuditText(details, 2048),
	})
}

func recordAuditEntry(entry auditEntry) {
	if entry.ID == "" {
		entry.ID = randomID()
	}
	if entry.Time == "" {
		entry.Time = time.Now().UTC().Format(time.RFC3339Nano)
	}
	if platformDB != nil && auditStorageStatus() != "temporary" {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		when, err := time.Parse(time.RFC3339Nano, entry.Time)
		if err != nil {
			when = time.Now()
		}
		query := fmt.Sprintf(`INSERT INTO audit_logs (%s) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, auditColumns)
		_, err = platformDB.ExecContext(ctx, bindSQL(query), entry.ID, when.UnixMilli(), entry.ActorID, entry.Actor, entry.Role, entry.SourceIP, entry.Method, entry.Path, entry.Operation, entry.Cluster, entry.Namespace, entry.ResourceKind, entry.ResourceName, entry.Status, entry.DurationMS, entry.UserAgent, entry.Details, nil)
		if err == nil {
			return
		}
		log.Printf("persist audit record: %v", err)
		auditStorageState.Store("database-degraded")
	}
	auditLog.Lock()
	auditLog.Items = append(auditLog.Items, entry)
	if len(auditLog.Items) > auditMemoryLimit {
		auditLog.Items = auditLog.Items[len(auditLog.Items)-auditMemoryLimit:]
	}
	auditLog.Unlock()
}

type auditQuery struct {
	Scope, Search, Actor, Operation, Cluster string
	SourceIP, Resource                       string
	Page, PageSize                           int
}

func parseAuditQuery(r *http.Request) (auditQuery, error) {
	query := auditQuery{Scope: strings.ToLower(strings.TrimSpace(r.URL.Query().Get("scope"))), Search: strings.TrimSpace(r.URL.Query().Get("q")), Actor: strings.TrimSpace(r.URL.Query().Get("actor")), Operation: strings.TrimSpace(r.URL.Query().Get("operation")), Cluster: strings.TrimSpace(r.URL.Query().Get("cluster")), SourceIP: strings.TrimSpace(r.URL.Query().Get("ip")), Resource: strings.TrimSpace(r.URL.Query().Get("resource")), Page: 1, PageSize: 10}
	if query.Scope == "" {
		query.Scope = "active"
	}
	if query.Scope != "active" && query.Scope != "back" {
		return query, errors.New("scope must be active or back")
	}
	if value, err := strconv.Atoi(r.URL.Query().Get("page")); err == nil && value > 0 {
		query.Page = value
	}
	if value, err := strconv.Atoi(r.URL.Query().Get("pageSize")); err == nil && value >= 1 && value <= 500 {
		query.PageSize = value
	}
	return query, nil
}

func auditWhere(query auditQuery) (string, []any) {
	conditions := []string{}
	args := []any{}
	if query.Search != "" {
		like := "%" + strings.ToLower(query.Search) + "%"
		conditions = append(conditions, `(LOWER(actor) LIKE ? OR LOWER(operation_type) LIKE ? OR LOWER(http_path) LIKE ? OR LOWER(resource_kind) LIKE ? OR LOWER(resource_name) LIKE ? OR LOWER(namespace) LIKE ? OR LOWER(source_ip) LIKE ? OR LOWER(details) LIKE ?)`)
		for range 8 {
			args = append(args, like)
		}
	}
	if query.Actor != "" {
		conditions = append(conditions, "actor=?")
		args = append(args, query.Actor)
	}
	if query.Cluster != "" {
		conditions = append(conditions, "cluster_id=?")
		args = append(args, query.Cluster)
	}
	for _, filter := range []struct{ column, value string }{{"source_ip", query.SourceIP}, {"operation_type", query.Operation}} {
		if filter.value != "" {
			conditions = append(conditions, "LOWER("+filter.column+") LIKE ?")
			args = append(args, "%"+strings.ToLower(filter.value)+"%")
		}
	}
	if query.Resource != "" {
		like := "%" + strings.ToLower(query.Resource) + "%"
		conditions = append(conditions, "(LOWER(resource_kind) LIKE ? OR LOWER(resource_name) LIKE ? OR LOWER(namespace) LIKE ?)")
		args = append(args, like, like, like)
	}
	if len(conditions) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(conditions, " AND "), args
}

func scanAudit(scanner interface{ Scan(...any) error }) (auditEntry, error) {
	var entry auditEntry
	var timeMS int64
	var archived sql.NullInt64
	err := scanner.Scan(&entry.ID, &timeMS, &entry.ActorID, &entry.Actor, &entry.Role, &entry.SourceIP, &entry.Method, &entry.Path, &entry.Operation, &entry.Cluster, &entry.Namespace, &entry.ResourceKind, &entry.ResourceName, &entry.Status, &entry.DurationMS, &entry.UserAgent, &entry.Details, &archived)
	entry.Time = time.UnixMilli(timeMS).UTC().Format(time.RFC3339Nano)
	if archived.Valid {
		entry.ArchivedAt = time.UnixMilli(archived.Int64).UTC().Format(time.RFC3339Nano)
	}
	return entry, err
}

func readAuditDatabase(ctx context.Context, query auditQuery, export bool) ([]auditEntry, int, error) {
	table := "audit_logs"
	if query.Scope == "back" {
		table = "audit_logs_back"
	}
	where, args := auditWhere(query)
	var total int
	if err := platformDB.QueryRowContext(ctx, bindSQL("SELECT COUNT(*) FROM "+table+where), args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	statement := "SELECT " + auditColumns + " FROM " + table + where + " ORDER BY time_ms DESC"
	queryArgs := append([]any{}, args...)
	if !export {
		statement += " LIMIT ? OFFSET ?"
		queryArgs = append(queryArgs, query.PageSize, (query.Page-1)*query.PageSize)
	}
	rows, err := platformDB.QueryContext(ctx, bindSQL(statement), queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := []auditEntry{}
	for rows.Next() {
		item, scanErr := scanAudit(rows)
		if scanErr != nil {
			return nil, 0, scanErr
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}

func readAuditMemory(query auditQuery, export bool) ([]auditEntry, int) {
	if query.Scope == "back" {
		auditBackLog.Lock()
		defer auditBackLog.Unlock()
	} else {
		auditLog.Lock()
		defer auditLog.Unlock()
	}
	source := auditLog.Items
	if query.Scope == "back" {
		source = auditBackLog.Items
	}
	filtered := make([]auditEntry, 0, len(source))
	for i := len(source) - 1; i >= 0; i-- {
		item := source[i]
		haystack := strings.ToLower(strings.Join([]string{item.Actor, item.Operation, item.Path, item.ResourceKind, item.ResourceName, item.Namespace, item.SourceIP, item.Details}, " "))
		if query.Search != "" && !strings.Contains(haystack, strings.ToLower(query.Search)) {
			continue
		}
		if query.Actor != "" && item.Actor != query.Actor {
			continue
		}
		if query.Operation != "" && !strings.Contains(strings.ToLower(item.Operation), strings.ToLower(query.Operation)) {
			continue
		}
		if query.Cluster != "" && item.Cluster != query.Cluster {
			continue
		}
		if query.SourceIP != "" && !strings.Contains(strings.ToLower(item.SourceIP), strings.ToLower(query.SourceIP)) {
			continue
		}
		resource := strings.ToLower(strings.Join([]string{item.ResourceKind, item.ResourceName, item.Namespace}, " "))
		if query.Resource != "" && !strings.Contains(resource, strings.ToLower(query.Resource)) {
			continue
		}
		filtered = append(filtered, item)
	}
	total := len(filtered)
	if !export {
		start := (query.Page - 1) * query.PageSize
		if start >= total {
			return []auditEntry{}, total
		}
		end := start + query.PageSize
		if end > total {
			end = total
		}
		filtered = filtered[start:end]
	}
	return filtered, total
}

func readAudit(ctx context.Context, query auditQuery, export bool) ([]auditEntry, int, error) {
	if platformDB != nil && auditStorageStatus() != "temporary" {
		items, total, err := readAuditDatabase(ctx, query, export)
		if err == nil {
			return items, total, nil
		}
		log.Printf("read audit database: %v", err)
	}
	items, total := readAuditMemory(query, export)
	return items, total, nil
}

func auditAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	query, err := parseAuditQuery(r)
	if err != nil {
		respond(w, 400, commandResult{Error: err.Error()})
		return
	}
	items, total, err := readAudit(r.Context(), query, false)
	if err != nil {
		respond(w, 500, commandResult{Error: "审计记录读取失败"})
		return
	}
	settings := currentAuditSettings()
	respond(w, 200, map[string]any{"items": items, "total": total, "page": query.Page, "pageSize": query.PageSize, "scope": query.Scope, "storage": auditStorageStatus(), "retentionDays": settings.RetentionDays, "backRetentionDays": settings.BackRetentionDays})
}

func auditSettingsAPI(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		settings := currentAuditSettings()
		respond(w, http.StatusOK, map[string]any{"retentionDays": settings.RetentionDays, "backRetentionDays": settings.BackRetentionDays, "shellCommandAudit": settings.ShellCommandAudit, "storage": auditStorageStatus()})
	case http.MethodPut:
		var settings auditSettings
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&settings) != nil || !validAuditSettings(settings) {
			respond(w, http.StatusBadRequest, commandResult{Error: "当前审计与归档保留时间需为 1-3650 天"})
			return
		}
		if platformDB == nil || auditStorageStatus() == "temporary" {
			respond(w, http.StatusServiceUnavailable, commandResult{Error: "临时审计模式不支持持久化保留策略"})
			return
		}
		_, err := platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_audit_settings SET retention_days=?,back_retention_days=?,shell_command_audit=?,updated_at=? WHERE id=1`), settings.RetentionDays, settings.BackRetentionDays, boolInt(settings.ShellCommandAudit), time.Now().UnixMilli())
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "审计保留策略保存失败"})
			return
		}
		setAuditSettings(settings)
		if err = maintainAuditStore(r.Context()); err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "策略已保存，但立即清理执行失败"})
			return
		}
		respond(w, http.StatusOK, map[string]any{"ok": true, "retentionDays": settings.RetentionDays, "backRetentionDays": settings.BackRetentionDays, "shellCommandAudit": settings.ShellCommandAudit})
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}

func auditExport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	query, err := parseAuditQuery(r)
	if err != nil {
		respond(w, 400, commandResult{Error: err.Error()})
		return
	}
	items, _, err := readAudit(r.Context(), query, true)
	if err != nil {
		respond(w, 500, commandResult{Error: "审计记录导出失败"})
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="kubemanager-audit.csv"`)
	w.Write([]byte{0xef, 0xbb, 0xbf})
	writer := csv.NewWriter(w)
	writer.Write([]string{"时间", "用户", "用户ID", "角色", "来源IP", "操作类型", "方法", "API", "集群", "命名空间", "资源类型", "资源名称", "状态码", "耗时(ms)", "用户代理", "详情", "归档时间"})
	for _, item := range items {
		writer.Write([]string{csvAuditCell(item.Time), csvAuditCell(item.Actor), csvAuditCell(item.ActorID), csvAuditCell(item.Role), csvAuditCell(item.SourceIP), csvAuditCell(item.Operation), csvAuditCell(item.Method), csvAuditCell(item.Path), csvAuditCell(item.Cluster), csvAuditCell(item.Namespace), csvAuditCell(item.ResourceKind), csvAuditCell(item.ResourceName), strconv.Itoa(item.Status), strconv.Itoa(item.DurationMS), csvAuditCell(item.UserAgent), csvAuditCell(item.Details), csvAuditCell(item.ArchivedAt)})
	}
	writer.Flush()
	recordAuditEvent(r, "audit.export", "", "AuditLog", query.Scope, http.StatusOK, 0, fmt.Sprintf("scope=%s,count=%d", query.Scope, len(items)))
}

func csvAuditCell(value string) string {
	if value != "" && strings.ContainsRune("=+-@\t\r", rune(value[0])) {
		return "'" + value
	}
	return value
}

func auditClear(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	archived := int64(0)
	if platformDB != nil && auditStorageStatus() != "temporary" {
		tx, err := platformDB.BeginTx(r.Context(), nil)
		if err != nil {
			respond(w, 500, commandResult{Error: "审计清理事务创建失败"})
			return
		}
		archived, err = archiveAuditRows(r.Context(), tx, "", time.Now().UnixMilli())
		if err != nil {
			tx.Rollback()
			respond(w, 500, commandResult{Error: "审计归档失败"})
			return
		}
		if err = tx.Commit(); err != nil {
			respond(w, 500, commandResult{Error: "审计归档提交失败"})
			return
		}
	} else {
		auditLog.Lock()
		items := append([]auditEntry(nil), auditLog.Items...)
		auditLog.Items = nil
		auditLog.Unlock()
		archivedAt := time.Now().UTC().Format(time.RFC3339Nano)
		for index := range items {
			items[index].ArchivedAt = archivedAt
		}
		auditBackLog.Lock()
		auditBackLog.Items = append(auditBackLog.Items, items...)
		auditBackLog.Unlock()
		archived = int64(len(items))
	}
	recordAuditEvent(r, "audit.clear", "", "AuditLog", "active", http.StatusOK, 0, fmt.Sprintf("archived=%d", archived))
	respond(w, 200, map[string]any{"ok": true, "archived": archived, "backRetentionDays": currentAuditSettings().BackRetentionDays})
}
