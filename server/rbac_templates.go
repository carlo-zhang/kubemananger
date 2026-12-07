package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

const maxPlatformRBACTemplateBody = 256 << 10

const (
	platformRBACManagedByLabel = "app.kubernetes.io/managed-by"
	platformRBACTemplateLabel  = "kubemanager.io/template-id"
	platformRBACBindingLabel   = "kubemanager.io/binding-id"
	platformRBACDisplayName    = "kubemanager.io/display-name"
	platformRBACUserAnnotation = "kubemanager.io/platform-user"
)

var (
	rbacTemplateResourcePattern = regexp.MustCompile(`^(?:\*|[a-z0-9][a-z0-9.-]*(?:/[a-z0-9*][a-z0-9*.-]*)?)$`)
	rbacTemplateAPIGroupPattern = regexp.MustCompile(`^(?:\*|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)$`)
	rbacNamespacePattern        = regexp.MustCompile(`^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$`)
	rbacTemplateAllowedVerbs    = map[string]struct{}{
		"*": {}, "get": {}, "list": {}, "watch": {}, "create": {}, "update": {}, "patch": {},
		"delete": {}, "deletecollection": {}, "impersonate": {}, "bind": {}, "escalate": {},
	}
)

type platformRBACRule struct {
	Verbs           []string `json:"verbs" yaml:"verbs"`
	APIGroups       []string `json:"apiGroups" yaml:"apiGroups"`
	Resources       []string `json:"resources,omitempty" yaml:"resources,omitempty"`
	ResourceNames   []string `json:"resourceNames,omitempty" yaml:"resourceNames,omitempty"`
	NonResourceURLs []string `json:"nonResourceURLs,omitempty" yaml:"nonResourceURLs,omitempty"`
}

type platformRBACTemplate struct {
	ID           string             `json:"id"`
	DisplayName  string             `json:"displayName"`
	Description  string             `json:"description,omitempty"`
	Scope        string             `json:"scope"`
	Rules        []platformRBACRule `json:"rules"`
	CreatedBy    string             `json:"createdBy,omitempty"`
	CreatedAt    string             `json:"createdAt,omitempty"`
	UpdatedAt    string             `json:"updatedAt,omitempty"`
	BindingCount int                `json:"bindingCount"`
}

type platformRBACBinding struct {
	ID              string `json:"id"`
	TemplateID      string `json:"templateId"`
	TemplateName    string `json:"templateName"`
	Scope           string `json:"scope"`
	UserID          string `json:"userId"`
	Username        string `json:"username"`
	UserDisplayName string `json:"userDisplayName,omitempty"`
	ClusterID       string `json:"clusterId"`
	Namespace       string `json:"namespace,omitempty"`
	RoleName        string `json:"roleName"`
	BindingName     string `json:"bindingName"`
	Principal       string `json:"principal"`
	CreatedBy       string `json:"createdBy,omitempty"`
	CreatedAt       string `json:"createdAt,omitempty"`
	UpdatedAt       string `json:"updatedAt,omitempty"`
}

type platformRBACBindingInput struct {
	TemplateID string `json:"templateId"`
	UserID     string `json:"userId"`
	ClusterID  string `json:"clusterId"`
	Namespace  string `json:"namespace"`
}

func migratePlatformRBACTemplates(ctx context.Context) error {
	if platformDB == nil {
		return errors.New("platform database unavailable")
	}
	statements := []string{
		`CREATE TABLE IF NOT EXISTS platform_rbac_templates (
			id VARCHAR(64) PRIMARY KEY,
			display_name VARCHAR(128) NOT NULL,
			description VARCHAR(512) NOT NULL DEFAULT '',
			scope VARCHAR(16) NOT NULL,
			rules_json TEXT NOT NULL,
			created_by VARCHAR(64) NOT NULL DEFAULT '',
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS platform_rbac_bindings (
			id VARCHAR(64) PRIMARY KEY,
			template_id VARCHAR(64) NOT NULL,
			user_id VARCHAR(64) NOT NULL,
			cluster_id VARCHAR(64) NOT NULL,
			namespace VARCHAR(253) NOT NULL DEFAULT '',
			role_name VARCHAR(253) NOT NULL,
			binding_name VARCHAR(253) NOT NULL,
			principal VARCHAR(253) NOT NULL,
			created_by VARCHAR(64) NOT NULL DEFAULT '',
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL,
			UNIQUE (template_id,user_id,cluster_id,namespace)
		)`,
	}
	for _, statement := range statements {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("migrate Kubernetes RBAC template database: %w", err)
		}
	}
	return nil
}

func registerPlatformRBACTemplates(mux *http.ServeMux) {
	mux.HandleFunc("/api/platform-rbac-templates", platformRBACTemplatesAPI)
	mux.HandleFunc("/api/platform-rbac-bindings", platformRBACBindingsAPI)
}

func normalizePlatformRBACTemplate(input platformRBACTemplate) (platformRBACTemplate, error) {
	input.DisplayName = strings.TrimSpace(input.DisplayName)
	input.Description = strings.TrimSpace(input.Description)
	switch strings.ToLower(strings.TrimSpace(input.Scope)) {
	case "role", "namespaced":
		input.Scope = "Role"
	case "clusterrole", "cluster":
		input.Scope = "ClusterRole"
	default:
		return input, errors.New("作用域必须是 Role 或 ClusterRole")
	}
	if input.DisplayName == "" || len([]rune(input.DisplayName)) > 128 {
		return input, errors.New("模板中文名称不能为空且不能超过 128 个字符")
	}
	if len([]rune(input.Description)) > 512 {
		return input, errors.New("模板说明不能超过 512 个字符")
	}
	if len(input.Rules) == 0 || len(input.Rules) > 64 {
		return input, errors.New("模板需要 1-64 条权限规则")
	}
	for index := range input.Rules {
		rule, err := normalizePlatformRBACRule(input.Rules[index], input.Scope)
		if err != nil {
			return input, fmt.Errorf("第 %d 条规则：%w", index+1, err)
		}
		input.Rules[index] = rule
	}
	return input, nil
}

func normalizePlatformRBACRule(rule platformRBACRule, scope string) (platformRBACRule, error) {
	var err error
	if rule.Verbs, err = normalizeRBACStringSet(rule.Verbs, 32, func(value string) bool {
		_, ok := rbacTemplateAllowedVerbs[value]
		return ok
	}); err != nil || len(rule.Verbs) == 0 {
		return rule, errors.New("verbs 必须选择有效的 Kubernetes 操作")
	}
	if len(rule.APIGroups) == 0 {
		rule.APIGroups = []string{""}
	}
	if rule.APIGroups, err = normalizeRBACStringSet(rule.APIGroups, 32, func(value string) bool {
		return value == "" || rbacTemplateAPIGroupPattern.MatchString(value)
	}); err != nil {
		return rule, errors.New("apiGroups 包含无效值")
	}
	if rule.Resources, err = normalizeRBACStringSet(rule.Resources, 64, rbacTemplateResourcePattern.MatchString); err != nil {
		return rule, errors.New("resources 包含无效值")
	}
	if rule.ResourceNames, err = normalizeRBACStringSet(rule.ResourceNames, 64, validRBACRuleValue); err != nil {
		return rule, errors.New("resourceNames 包含无效值")
	}
	if rule.NonResourceURLs, err = normalizeRBACStringSet(rule.NonResourceURLs, 64, validNonResourceURL); err != nil {
		return rule, errors.New("nonResourceURLs 包含无效值")
	}
	if len(rule.Resources) == 0 && len(rule.NonResourceURLs) == 0 {
		return rule, errors.New("resources 与 nonResourceURLs 至少填写一项")
	}
	if len(rule.NonResourceURLs) > 0 && scope != "ClusterRole" {
		return rule, errors.New("nonResourceURLs 仅可用于 ClusterRole")
	}
	if len(rule.Resources) == 0 {
		// Non-resource rules do not use API groups or resource name constraints.
		rule.APIGroups = nil
		rule.ResourceNames = nil
	}
	return rule, nil
}

func normalizeRBACStringSet(values []string, maximum int, validValue func(string) bool) ([]string, error) {
	if len(values) > maximum {
		return nil, errors.New("too many values")
	}
	seen := map[string]struct{}{}
	items := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if !validValue(value) {
			return nil, errors.New("invalid value")
		}
		if _, duplicate := seen[value]; duplicate {
			continue
		}
		seen[value] = struct{}{}
		items = append(items, value)
	}
	sort.Strings(items)
	return items, nil
}

func validRBACRuleValue(value string) bool {
	if value == "" || len(value) > 253 || strings.TrimSpace(value) != value {
		return false
	}
	for _, character := range value {
		if character < 0x21 || character == 0x7f {
			return false
		}
	}
	return true
}

func validNonResourceURL(value string) bool {
	if !strings.HasPrefix(value, "/") || len(value) > 253 || strings.ContainsAny(value, "\r\n\t ") {
		return false
	}
	return !strings.Contains(strings.TrimSuffix(value, "*"), "*")
}

func decodePlatformRBACTemplate(w http.ResponseWriter, r *http.Request) (platformRBACTemplate, error) {
	var input platformRBACTemplate
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPlatformRBACTemplateBody))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil {
		return input, errors.New("集群角色模板参数无效")
	}
	return normalizePlatformRBACTemplate(input)
}

func scanPlatformRBACTemplate(scanner interface{ Scan(...any) error }) (platformRBACTemplate, error) {
	var item platformRBACTemplate
	var rulesJSON string
	var createdAt, updatedAt int64
	err := scanner.Scan(&item.ID, &item.DisplayName, &item.Description, &item.Scope, &rulesJSON, &item.CreatedBy, &createdAt, &updatedAt, &item.BindingCount)
	if err != nil {
		return item, err
	}
	if err = json.Unmarshal([]byte(rulesJSON), &item.Rules); err != nil {
		return item, err
	}
	item.CreatedAt, item.UpdatedAt = millisTime(createdAt), millisTime(updatedAt)
	return item, nil
}

const platformRBACTemplateSelect = `SELECT t.id,t.display_name,t.description,t.scope,t.rules_json,t.created_by,t.created_at,t.updated_at,
	(SELECT COUNT(*) FROM platform_rbac_bindings b WHERE b.template_id=t.id) FROM platform_rbac_templates t`

func findPlatformRBACTemplate(ctx context.Context, id string) (platformRBACTemplate, error) {
	return scanPlatformRBACTemplate(platformDB.QueryRowContext(ctx, bindSQL(platformRBACTemplateSelect+` WHERE t.id=?`), strings.TrimSpace(id)))
}

func listPlatformRBACTemplates(ctx context.Context) ([]platformRBACTemplate, error) {
	rows, err := platformDB.QueryContext(ctx, platformRBACTemplateSelect+` ORDER BY t.display_name,t.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []platformRBACTemplate{}
	for rows.Next() {
		item, scanErr := scanPlatformRBACTemplate(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func requestActorID(r *http.Request) string {
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	return identity.ID
}

func platformRBACTemplatesAPI(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := listPlatformRBACTemplates(r.Context())
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "集群角色模板读取失败"})
			return
		}
		respond(w, http.StatusOK, map[string]any{"items": items})
	case http.MethodPost:
		input, err := decodePlatformRBACTemplate(w, r)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		input.ID = randomID()
		rulesJSON, _ := json.Marshal(input.Rules)
		now := time.Now().UnixMilli()
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`INSERT INTO platform_rbac_templates (id,display_name,description,scope,rules_json,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`), input.ID, input.DisplayName, input.Description, input.Scope, string(rulesJSON), requestActorID(r), now, now)
		if err != nil {
			respond(w, http.StatusConflict, commandResult{Error: "集群角色模板保存失败"})
			return
		}
		created, _ := findPlatformRBACTemplate(r.Context(), input.ID)
		respond(w, http.StatusCreated, map[string]any{"ok": true, "template": created})
	case http.MethodPut:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		current, err := findPlatformRBACTemplate(r.Context(), id)
		if err != nil {
			respond(w, http.StatusNotFound, commandResult{Error: "集群角色模板不存在"})
			return
		}
		input, err := decodePlatformRBACTemplate(w, r)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		if current.BindingCount > 0 && current.Scope != input.Scope {
			respond(w, http.StatusConflict, commandResult{Error: "模板已有用户绑定，不能改变 Role / ClusterRole 作用域"})
			return
		}
		rulesJSON, _ := json.Marshal(input.Rules)
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_rbac_templates SET display_name=?,description=?,scope=?,rules_json=?,updated_at=? WHERE id=?`), input.DisplayName, input.Description, input.Scope, string(rulesJSON), time.Now().UnixMilli(), id)
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "集群角色模板更新失败"})
			return
		}
		updated, _ := findPlatformRBACTemplate(r.Context(), id)
		if current.BindingCount > 0 {
			if err = reconcilePlatformRBACTemplate(r.Context(), updated); err != nil {
				respond(w, http.StatusBadGateway, commandResult{Error: "模板已保存，但目标集群权限同步失败：" + err.Error()})
				return
			}
		}
		respond(w, http.StatusOK, map[string]any{"ok": true, "template": updated})
	case http.MethodDelete:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		current, err := findPlatformRBACTemplate(r.Context(), id)
		if err != nil {
			respond(w, http.StatusNotFound, commandResult{Error: "集群角色模板不存在"})
			return
		}
		if current.BindingCount > 0 {
			respond(w, http.StatusConflict, commandResult{Error: "模板仍绑定用户，请先在用户管理中解绑"})
			return
		}
		if _, err = platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_rbac_templates WHERE id=?`), id); err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "集群角色模板删除失败"})
			return
		}
		respond(w, http.StatusOK, map[string]any{"ok": true})
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}

func scanPlatformRBACBinding(scanner interface{ Scan(...any) error }) (platformRBACBinding, error) {
	var item platformRBACBinding
	var createdAt, updatedAt int64
	err := scanner.Scan(&item.ID, &item.TemplateID, &item.UserID, &item.ClusterID, &item.Namespace, &item.RoleName, &item.BindingName, &item.Principal, &item.CreatedBy, &createdAt, &updatedAt, &item.TemplateName, &item.Scope, &item.Username, &item.UserDisplayName)
	item.CreatedAt, item.UpdatedAt = millisTime(createdAt), millisTime(updatedAt)
	return item, err
}

const platformRBACBindingSelect = `SELECT b.id,b.template_id,b.user_id,b.cluster_id,b.namespace,b.role_name,b.binding_name,b.principal,b.created_by,b.created_at,b.updated_at,
	t.display_name,t.scope,u.username,u.display_name FROM platform_rbac_bindings b
	JOIN platform_rbac_templates t ON t.id=b.template_id JOIN platform_users u ON u.id=b.user_id`

func listPlatformRBACBindings(ctx context.Context, userID, templateID string) ([]platformRBACBinding, error) {
	query := platformRBACBindingSelect
	args := []any{}
	conditions := []string{}
	if userID = strings.TrimSpace(userID); userID != "" {
		conditions = append(conditions, "b.user_id=?")
		args = append(args, userID)
	}
	if templateID = strings.TrimSpace(templateID); templateID != "" {
		conditions = append(conditions, "b.template_id=?")
		args = append(args, templateID)
	}
	if len(conditions) > 0 {
		query += " WHERE " + strings.Join(conditions, " AND ")
	}
	query += " ORDER BY u.username,t.display_name,b.cluster_id,b.namespace"
	rows, err := platformDB.QueryContext(ctx, bindSQL(query), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []platformRBACBinding{}
	for rows.Next() {
		item, scanErr := scanPlatformRBACBinding(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func findPlatformRBACBinding(ctx context.Context, id string) (platformRBACBinding, error) {
	return scanPlatformRBACBinding(platformDB.QueryRowContext(ctx, bindSQL(platformRBACBindingSelect+` WHERE b.id=?`), strings.TrimSpace(id)))
}

func normalizePlatformRBACBindingInput(input platformRBACBindingInput) (platformRBACBindingInput, error) {
	input.TemplateID = strings.TrimSpace(input.TemplateID)
	input.UserID = strings.TrimSpace(input.UserID)
	input.ClusterID = strings.TrimSpace(input.ClusterID)
	input.Namespace = strings.TrimSpace(input.Namespace)
	if input.TemplateID == "" || input.UserID == "" {
		return input, errors.New("请选择用户和集群角色模板")
	}
	if input.ClusterID == "" {
		input.ClusterID = "in-cluster"
	}
	if input.ClusterID != "in-cluster" && !clusterIDPattern.MatchString(input.ClusterID) {
		return input, errors.New("集群 ID 无效")
	}
	return input, nil
}

func decodePlatformRBACBinding(w http.ResponseWriter, r *http.Request) (platformRBACBindingInput, error) {
	var input platformRBACBindingInput
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPlatformRBACTemplateBody))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil {
		return input, errors.New("用户 Kubernetes 权限绑定参数无效")
	}
	return normalizePlatformRBACBindingInput(input)
}

func platformRBACObjectName(prefix, id string) string {
	id = strings.ToLower(strings.TrimSpace(id))
	id = regexp.MustCompile(`[^a-z0-9]+`).ReplaceAllString(id, "-")
	id = strings.Trim(id, "-")
	if len(id) > 20 {
		id = id[:20]
	}
	if id == "" {
		id = fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return prefix + id
}

func platformRBACPrincipal(username string) string {
	return "kubemanager:" + strings.ToLower(strings.TrimSpace(username))
}

func platformRBACBindingsAPI(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := listPlatformRBACBindings(r.Context(), r.URL.Query().Get("userId"), r.URL.Query().Get("templateId"))
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "用户 Kubernetes 权限绑定读取失败"})
			return
		}
		respond(w, http.StatusOK, map[string]any{"items": items})
	case http.MethodPost:
		input, err := decodePlatformRBACBinding(w, r)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		template, err := findPlatformRBACTemplate(r.Context(), input.TemplateID)
		if err != nil {
			respond(w, http.StatusNotFound, commandResult{Error: "集群角色模板不存在"})
			return
		}
		user, err := findPlatformIdentityByID(r.Context(), input.UserID)
		if err != nil {
			respond(w, http.StatusNotFound, commandResult{Error: "平台用户不存在"})
			return
		}
		if template.Scope == "Role" {
			if !rbacNamespacePattern.MatchString(input.Namespace) || isProtectedNamespace(input.Namespace) {
				respond(w, http.StatusBadRequest, commandResult{Error: "Role 模板必须选择有效且非系统保留的命名空间"})
				return
			}
		} else if input.Namespace != "" {
			respond(w, http.StatusBadRequest, commandResult{Error: "ClusterRole 模板不使用命名空间"})
			return
		}
		var duplicate int
		if err = platformDB.QueryRowContext(r.Context(), bindSQL(`SELECT COUNT(*) FROM platform_rbac_bindings WHERE template_id=? AND user_id=? AND cluster_id=? AND namespace=?`), template.ID, user.ID, input.ClusterID, input.Namespace).Scan(&duplicate); err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "权限绑定检查失败"})
			return
		}
		if duplicate > 0 {
			respond(w, http.StatusConflict, commandResult{Error: "该用户已绑定此集群与作用域下的模板"})
			return
		}
		binding := platformRBACBinding{
			ID: randomID(), TemplateID: template.ID, TemplateName: template.DisplayName, Scope: template.Scope,
			UserID: user.ID, Username: user.Username, UserDisplayName: user.DisplayName,
			ClusterID: input.ClusterID, Namespace: input.Namespace, Principal: platformRBACPrincipal(user.Username),
		}
		binding.RoleName = platformRBACObjectName("kubemanager-role-", template.ID)
		binding.BindingName = platformRBACObjectName("kubemanager-binding-", binding.ID)
		binding.CreatedBy = requestActorID(r)
		existingRoleBindings, countErr := countPlatformRBACRoleBindings(r.Context(), binding)
		if countErr != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "平台生成角色引用检查失败"})
			return
		}
		if err = applyPlatformRBACBinding(r.Context(), template, binding); err != nil {
			_ = deletePlatformRBACBindingObjects(r.Context(), binding, existingRoleBindings == 0)
			respond(w, http.StatusBadGateway, commandResult{Error: "目标集群 RBAC 创建失败：" + err.Error()})
			return
		}
		now := time.Now().UnixMilli()
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`INSERT INTO platform_rbac_bindings (id,template_id,user_id,cluster_id,namespace,role_name,binding_name,principal,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`), binding.ID, binding.TemplateID, binding.UserID, binding.ClusterID, binding.Namespace, binding.RoleName, binding.BindingName, binding.Principal, binding.CreatedBy, now, now)
		if err != nil {
			_ = deletePlatformRBACBindingObjects(r.Context(), binding, existingRoleBindings == 0)
			respond(w, http.StatusConflict, commandResult{Error: "平台权限绑定保存失败，目标集群变更已回滚"})
			return
		}
		created, _ := findPlatformRBACBinding(r.Context(), binding.ID)
		respond(w, http.StatusCreated, map[string]any{"ok": true, "binding": created})
	case http.MethodDelete:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		warning, err := deletePlatformRBACBinding(r.Context(), id)
		if errors.Is(err, sql.ErrNoRows) {
			respond(w, http.StatusNotFound, commandResult{Error: "用户 Kubernetes 权限绑定不存在"})
			return
		}
		if err != nil {
			respond(w, http.StatusBadGateway, commandResult{Error: "权限解绑失败：" + err.Error()})
			return
		}
		respond(w, http.StatusOK, map[string]any{"ok": true, "warning": warning})
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}

func buildPlatformRBACDocuments(template platformRBACTemplate, binding platformRBACBinding) ([]byte, error) {
	roleMetadata := map[string]any{
		"name":        binding.RoleName,
		"labels":      map[string]string{platformRBACManagedByLabel: managedByLabelValue, platformRBACTemplateLabel: template.ID},
		"annotations": map[string]string{platformRBACDisplayName: template.DisplayName, "kubemanager.io/template-id": template.ID},
	}
	bindingMetadata := map[string]any{
		"name":        binding.BindingName,
		"labels":      map[string]string{platformRBACManagedByLabel: managedByLabelValue, platformRBACTemplateLabel: template.ID, platformRBACBindingLabel: binding.ID},
		"annotations": map[string]string{platformRBACDisplayName: template.DisplayName, platformRBACUserAnnotation: binding.Username, "kubemanager.io/user-display-name": binding.UserDisplayName},
	}
	if template.Scope == "Role" {
		roleMetadata["namespace"] = binding.Namespace
		bindingMetadata["namespace"] = binding.Namespace
	}
	role := map[string]any{"apiVersion": "rbac.authorization.k8s.io/v1", "kind": template.Scope, "metadata": roleMetadata, "rules": template.Rules}
	bindingKind := "ClusterRoleBinding"
	if template.Scope == "Role" {
		bindingKind = "RoleBinding"
	}
	bindingDocument := map[string]any{
		"apiVersion": "rbac.authorization.k8s.io/v1",
		"kind":       bindingKind,
		"metadata":   bindingMetadata,
		"roleRef":    map[string]string{"apiGroup": "rbac.authorization.k8s.io", "kind": template.Scope, "name": binding.RoleName},
		"subjects":   []map[string]string{{"apiGroup": "rbac.authorization.k8s.io", "kind": "User", "name": binding.Principal}},
	}
	roleYAML, err := yaml.Marshal(role)
	if err != nil {
		return nil, err
	}
	bindingYAML, err := yaml.Marshal(bindingDocument)
	if err != nil {
		return nil, err
	}
	return append(append(roleYAML, []byte("---\n")...), bindingYAML...), nil
}

var runPlatformRBACCommand = func(ctx context.Context, clusterID string, args []string, stdin []byte) commandResult {
	path, err := kubeconfigForCluster(clusterID)
	if err != nil {
		return commandResult{Error: err.Error()}
	}
	commandContext, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	command := commandWithKubeconfig(commandContext, path, "kubectl", args...)
	if stdin != nil {
		command.Stdin = bytes.NewReader(stdin)
	}
	output, commandErr := command.CombinedOutput()
	result := commandResult{OK: commandErr == nil, Output: string(output)}
	if commandErr != nil {
		result.Error = commandErr.Error()
		if commandContext.Err() == context.DeadlineExceeded {
			result.Error = "命令执行超时"
		}
	}
	return result
}

func applyPlatformRBACBinding(ctx context.Context, template platformRBACTemplate, binding platformRBACBinding) error {
	documents, err := buildPlatformRBACDocuments(template, binding)
	if err != nil {
		return err
	}
	result := runPlatformRBACCommand(ctx, binding.ClusterID, []string{"apply", "--server-side", "--field-manager=kubemanager-rbac", "--validate=true", "-f", "-"}, documents)
	if !result.OK {
		return commandFailure(result)
	}
	return nil
}

func commandFailure(result commandResult) error {
	message := strings.TrimSpace(result.Output)
	if message == "" {
		message = strings.TrimSpace(result.Error)
	}
	if message == "" {
		message = "Kubernetes API 请求失败"
	}
	return errors.New(message)
}

func deletePlatformRBACBindingObjects(ctx context.Context, binding platformRBACBinding, includeRole bool) error {
	bindingKind := "clusterrolebinding"
	roleKind := "clusterrole"
	if binding.Scope == "Role" {
		bindingKind, roleKind = "rolebinding", "role"
	}
	args := []string{"delete", bindingKind, binding.BindingName, "--ignore-not-found=true", "--wait=false"}
	if binding.Namespace != "" {
		args = append(args, "-n", binding.Namespace)
	}
	if result := runPlatformRBACCommand(ctx, binding.ClusterID, args, nil); !result.OK {
		return commandFailure(result)
	}
	if !includeRole {
		return nil
	}
	args = []string{"delete", roleKind, binding.RoleName, "--ignore-not-found=true", "--wait=false"}
	if binding.Namespace != "" {
		args = append(args, "-n", binding.Namespace)
	}
	if result := runPlatformRBACCommand(ctx, binding.ClusterID, args, nil); !result.OK {
		return commandFailure(result)
	}
	return nil
}

func deletePlatformRBACBinding(ctx context.Context, id string) (string, error) {
	binding, err := findPlatformRBACBinding(ctx, id)
	if err != nil {
		return "", err
	}
	if err = deletePlatformRBACBindingObjects(ctx, binding, false); err != nil {
		return "", err
	}
	if _, err = platformDB.ExecContext(ctx, bindSQL(`DELETE FROM platform_rbac_bindings WHERE id=?`), binding.ID); err != nil {
		return "", err
	}
	remaining, err := countPlatformRBACRoleBindings(ctx, binding)
	if err != nil {
		return "", err
	}
	if remaining == 0 {
		if cleanupErr := deletePlatformRBACBindingObjects(ctx, binding, true); cleanupErr != nil {
			return "绑定已删除，但无引用角色清理失败：" + cleanupErr.Error(), nil
		}
	}
	return "", nil
}

func countPlatformRBACRoleBindings(ctx context.Context, binding platformRBACBinding) (int, error) {
	var count int
	err := platformDB.QueryRowContext(ctx, bindSQL(`SELECT COUNT(*) FROM platform_rbac_bindings WHERE template_id=? AND cluster_id=? AND namespace=?`), binding.TemplateID, binding.ClusterID, binding.Namespace).Scan(&count)
	return count, err
}

func reconcilePlatformRBACTemplate(ctx context.Context, template platformRBACTemplate) error {
	bindings, err := listPlatformRBACBindings(ctx, "", template.ID)
	if err != nil {
		return err
	}
	for _, binding := range bindings {
		if err = applyPlatformRBACBinding(ctx, template, binding); err != nil {
			return fmt.Errorf("集群 %s%s: %w", binding.ClusterID, namespaceErrorSuffix(binding.Namespace), err)
		}
	}
	return nil
}

func namespaceErrorSuffix(namespace string) string {
	if namespace == "" {
		return ""
	}
	return "/" + namespace
}

func removeAllPlatformRBACBindingsForUser(ctx context.Context, userID string) error {
	bindings, err := listPlatformRBACBindings(ctx, userID, "")
	if err != nil {
		return err
	}
	for _, binding := range bindings {
		if _, err = deletePlatformRBACBinding(ctx, binding.ID); err != nil {
			return fmt.Errorf("%s/%s: %w", binding.ClusterID, binding.BindingName, err)
		}
	}
	return nil
}

func managedPlatformRBACMetadata(raw []byte) bool {
	var object struct {
		Metadata struct {
			Labels map[string]string `json:"labels" yaml:"labels"`
		} `json:"metadata" yaml:"metadata"`
	}
	if json.Unmarshal(raw, &object) != nil {
		if yaml.Unmarshal(raw, &object) != nil {
			return false
		}
	}
	labels := object.Metadata.Labels
	return strings.EqualFold(labels[platformRBACManagedByLabel], managedByLabelValue) && strings.TrimSpace(labels[platformRBACTemplateLabel]) != ""
}

// rejectManagedPlatformRBACManifest protects template-owned roles and bindings
// even when an administrator bypasses the UI and calls /api/apply directly.
func rejectManagedPlatformRBACManifest(r *http.Request, input []byte) error {
	documents, err := decodeManifestDocuments(input)
	if err != nil {
		return err
	}
	for _, document := range documents {
		var metadata manifestAuthorizationMetadata
		if document.Decode(&metadata) != nil {
			continue
		}
		kind := canonicalResourceName(metadata.Kind)
		if kind != "role" && kind != "clusterrole" && kind != "rolebinding" && kind != "clusterrolebinding" {
			continue
		}
		if strings.EqualFold(metadata.Metadata.Labels[platformRBACManagedByLabel], managedByLabelValue) && metadata.Metadata.Labels[platformRBACTemplateLabel] != "" {
			return errors.New("该 RBAC 资源由 kubemanager 模板托管，请在用户管理中调整绑定")
		}
		args := []string{"get", kind, metadata.Metadata.Name, "-o", "json"}
		if kind == "role" || kind == "rolebinding" {
			namespace := strings.TrimSpace(metadata.Metadata.Namespace)
			if namespace == "" {
				namespace = "default"
			}
			args = append(args, "-n", namespace)
		}
		result := runForRequest(r, "kubectl", args, nil)
		if result.OK && managedPlatformRBACMetadata([]byte(result.Output)) {
			return errors.New("该 RBAC 资源由 kubemanager 模板托管，请在用户管理中调整绑定")
		}
		if !result.OK {
			lower := strings.ToLower(result.Output + " " + result.Error)
			if !strings.Contains(lower, "notfound") && !strings.Contains(lower, "not found") {
				return errors.New("无法确认 RBAC 资源托管状态，已拒绝更新")
			}
		}
	}
	return nil
}

func managedPlatformRBACResource(r *http.Request, kind, namespace, name string) (bool, error) {
	kind = canonicalManagedRBACKind(kind)
	if kind != "role" && kind != "clusterrole" && kind != "rolebinding" && kind != "clusterrolebinding" {
		return false, nil
	}
	args := []string{"get", kind, name, "-o", "json"}
	if kind == "role" || kind == "rolebinding" {
		args = append(args, "-n", namespace)
	}
	result := runForRequest(r, "kubectl", args, nil)
	if !result.OK {
		return false, commandFailure(result)
	}
	return managedPlatformRBACMetadata([]byte(result.Output)), nil
}

func canonicalManagedRBACKind(kind string) string {
	switch canonicalResourceName(kind) {
	case "role", "roles":
		return "role"
	case "clusterrole", "clusterroles":
		return "clusterrole"
	case "rolebinding", "rolebindings":
		return "rolebinding"
	case "clusterrolebinding", "clusterrolebindings":
		return "clusterrolebinding"
	default:
		return canonicalResourceName(kind)
	}
}
