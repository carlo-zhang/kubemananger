package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

type namespacePermission struct {
	ID        string `json:"id,omitempty"`
	ClusterID string `json:"clusterId"`
	Namespace string `json:"namespace"`
	Access    string `json:"access"`
}

func initNamespacePermissionStore(ctx context.Context) error {
	if platformDB == nil {
		return errors.New("platform database unavailable")
	}
	_, err := platformDB.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS platform_namespace_permissions (
		id VARCHAR(64) PRIMARY KEY,
		user_id VARCHAR(64) NOT NULL,
		cluster_id VARCHAR(64) NOT NULL,
		namespace VARCHAR(253) NOT NULL,
		access_level VARCHAR(16) NOT NULL,
		created_at BIGINT NOT NULL,
		updated_at BIGINT NOT NULL,
		UNIQUE (user_id, cluster_id, namespace)
	)`)
	return err
}

func loadNamespacePermissions(ctx context.Context, userID string) ([]namespacePermission, error) {
	if platformDB == nil || strings.TrimSpace(userID) == "" {
		return nil, nil
	}
	rows, err := platformDB.QueryContext(ctx, bindSQL(`SELECT id,cluster_id,namespace,access_level FROM platform_namespace_permissions WHERE user_id=? ORDER BY cluster_id,namespace`), userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []namespacePermission{}
	for rows.Next() {
		var item namespacePermission
		if err = rows.Scan(&item.ID, &item.ClusterID, &item.Namespace, &item.Access); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func attachNamespacePermissions(ctx context.Context, identity *platformIdentity) error {
	items, err := loadNamespacePermissions(ctx, identity.ID)
	if err == nil {
		identity.NamespacePermissions = items
		err = attachPlatformRole(ctx, identity)
	}
	return err
}

func registerNamespacePermissions(mux *http.ServeMux) {
	mux.HandleFunc("/api/platform-user-permissions", platformUserPermissions)
	mux.HandleFunc("/api/platform-role-templates", platformRoleTemplates)
}

func platformRoleTemplates(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	respond(w, http.StatusOK, map[string]any{"items": []map[string]any{
		{"id": "admin", "name": "平台管理员", "scope": "all", "access": "admin", "description": "管理平台、全部集群及资源"},
		{"id": "editor", "name": "平台编辑者", "scope": "all-or-grants", "access": "editor", "description": "管理授权命名空间内的应用资源"},
		{"id": "viewer", "name": "只读用户", "scope": "all-or-grants", "access": "viewer", "description": "查看授权命名空间内的资源"},
	}})
}

func platformUserPermissions(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(r.URL.Query().Get("userId"))
	if userID == "" {
		respond(w, http.StatusBadRequest, commandResult{Error: "缺少用户 ID"})
		return
	}
	if _, err := findPlatformIdentityByID(r.Context(), userID); err != nil {
		respond(w, http.StatusNotFound, commandResult{Error: "用户不存在"})
		return
	}
	switch r.Method {
	case http.MethodGet:
		items, err := loadNamespacePermissions(r.Context(), userID)
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "命名空间授权读取失败"})
			return
		}
		respond(w, http.StatusOK, map[string]any{"items": items})
	case http.MethodPut:
		var input struct {
			Items []namespacePermission `json:"items"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&input) != nil || len(input.Items) > 100 {
			respond(w, http.StatusBadRequest, commandResult{Error: "命名空间授权参数无效"})
			return
		}
		seen := map[string]struct{}{}
		for index := range input.Items {
			item := &input.Items[index]
			item.ClusterID = strings.TrimSpace(item.ClusterID)
			item.Namespace = strings.TrimSpace(item.Namespace)
			item.Access = strings.ToLower(strings.TrimSpace(item.Access))
			if item.ClusterID == "" {
				item.ClusterID = "*"
			}
			if item.Namespace == "" {
				item.Namespace = "*"
			}
			clusterValid := item.ClusterID == "*" || clusterIDPattern.MatchString(item.ClusterID)
			namespaceValid := item.Namespace == "*" || valid(item.Namespace)
			if !clusterValid || !namespaceValid || (item.Access != "viewer" && item.Access != "editor") || isProtectedNamespace(item.Namespace) {
				respond(w, http.StatusBadRequest, commandResult{Error: "授权必须包含有效的集群、命名空间和 viewer/editor 访问级别"})
				return
			}
			key := item.ClusterID + "\x00" + item.Namespace
			if _, duplicate := seen[key]; duplicate {
				respond(w, http.StatusBadRequest, commandResult{Error: "同一集群和命名空间不能重复授权"})
				return
			}
			seen[key] = struct{}{}
		}
		tx, err := platformDB.BeginTx(r.Context(), nil)
		if err == nil {
			_, err = tx.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_namespace_permissions WHERE user_id=?`), userID)
		}
		now := time.Now().UnixMilli()
		for _, item := range input.Items {
			if err != nil {
				break
			}
			_, err = tx.ExecContext(r.Context(), bindSQL(`INSERT INTO platform_namespace_permissions (id,user_id,cluster_id,namespace,access_level,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`), randomID(), userID, item.ClusterID, item.Namespace, item.Access, now, now)
		}
		if err != nil {
			if tx != nil {
				_ = tx.Rollback()
			}
			respond(w, http.StatusInternalServerError, commandResult{Error: "命名空间授权保存失败"})
			return
		}
		if err = tx.Commit(); err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "命名空间授权提交失败"})
			return
		}
		respond(w, http.StatusOK, map[string]any{"ok": true, "items": input.Items})
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}

func namespacePermissionAllows(identity platformIdentity, clusterID, namespace string, write bool) bool {
	if identity.Role == "admin" {
		return true
	}
	if len(identity.NamespacePermissions) == 0 {
		return true
	}
	clusterID = strings.TrimSpace(clusterID)
	if clusterID == "" {
		clusterID = "in-cluster"
	}
	for _, permission := range identity.NamespacePermissions {
		if permission.ClusterID != "*" && permission.ClusterID != clusterID {
			continue
		}
		if permission.Namespace != "*" && permission.Namespace != namespace {
			continue
		}
		if !write || permission.Access == "editor" {
			return true
		}
	}
	return false
}

func clusterPermissionAllows(identity platformIdentity, clusterID string) bool {
	if !hasNamespaceScope(identity) {
		return true
	}
	if clusterID == "" {
		clusterID = "in-cluster"
	}
	for _, permission := range identity.NamespacePermissions {
		if permission.ClusterID == "*" || permission.ClusterID == clusterID {
			return true
		}
	}
	return false
}

func hasNamespaceScope(identity platformIdentity) bool {
	return identity.Role != "admin" && len(identity.NamespacePermissions) > 0
}

func allowedNamespaces(identity platformIdentity, clusterID string) (bool, []string) {
	if !hasNamespaceScope(identity) {
		return true, nil
	}
	seen := map[string]struct{}{}
	items := []string{}
	for _, permission := range identity.NamespacePermissions {
		if permission.ClusterID != "*" && permission.ClusterID != clusterID {
			continue
		}
		if permission.Namespace == "*" {
			return true, nil
		}
		if _, exists := seen[permission.Namespace]; !exists {
			seen[permission.Namespace] = struct{}{}
			items = append(items, permission.Namespace)
		}
	}
	return false, items
}

func scanNamespacePermissionRows(rows *sql.Rows) ([]namespacePermission, error) {
	items := []namespacePermission{}
	for rows.Next() {
		var item namespacePermission
		if err := rows.Scan(&item.ID, &item.ClusterID, &item.Namespace, &item.Access); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
