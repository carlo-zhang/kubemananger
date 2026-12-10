package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// Group permissions are stored as configuration on the group and merged into
// each member's effective identity at authentication time. Keeping them as
// group-owned rows (rather than copying onto every user) means adding/removing
// a member or editing the group takes effect without rewriting per-user data.

type groupNamespacePermission struct {
	ID        string `json:"id"`
	ClusterID string `json:"clusterId"`
	Namespace string `json:"namespace"`
	Access    string `json:"access"`
}

type groupRBACBinding struct {
	ID         string `json:"id"`
	TemplateID string `json:"templateId"`
	ClusterID  string `json:"clusterId"`
	Namespace  string `json:"namespace,omitempty"`
}

type groupPermissionInput struct {
	Permissions  []groupNamespacePermission `json:"permissions"`
	RBACBindings []groupRBACBinding         `json:"rbacBindings"`
}

const groupPermissionSource = "group"

func migrateGroupPermissions(ctx context.Context) error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS platform_group_permissions (
			id VARCHAR(64) PRIMARY KEY,
			group_id VARCHAR(64) NOT NULL,
			cluster_id VARCHAR(64) NOT NULL,
			namespace VARCHAR(253) NOT NULL,
			access_level VARCHAR(32) NOT NULL,
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL,
			UNIQUE (group_id,cluster_id,namespace)
		)`,
		`CREATE TABLE IF NOT EXISTS platform_group_rbac_bindings (
			id VARCHAR(64) PRIMARY KEY,
			group_id VARCHAR(64) NOT NULL,
			template_id VARCHAR(64) NOT NULL,
			cluster_id VARCHAR(64) NOT NULL,
			namespace VARCHAR(253) NOT NULL DEFAULT '',
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL,
			UNIQUE (group_id,template_id,cluster_id,namespace)
		)`,
	}
	for _, statement := range statements {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("migrate group permission database: %w", err)
		}
	}
	return nil
}

func loadGroupNamespacePermissions(ctx context.Context, groupID string) ([]groupNamespacePermission, error) {
	rows, err := platformDB.QueryContext(ctx, bindSQL(`SELECT id,cluster_id,namespace,access_level FROM platform_group_permissions WHERE group_id=? ORDER BY cluster_id,namespace`), groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []groupNamespacePermission{}
	for rows.Next() {
		var item groupNamespacePermission
		if err = rows.Scan(&item.ID, &item.ClusterID, &item.Namespace, &item.Access); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func loadGroupRBACBindings(ctx context.Context, groupID string) ([]groupRBACBinding, error) {
	rows, err := platformDB.QueryContext(ctx, bindSQL(`SELECT id,template_id,cluster_id,namespace FROM platform_group_rbac_bindings WHERE group_id=? ORDER BY cluster_id,namespace,template_id`), groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []groupRBACBinding{}
	for rows.Next() {
		var item groupRBACBinding
		if err = rows.Scan(&item.ID, &item.TemplateID, &item.ClusterID, &item.Namespace); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func saveGroupPermissions(ctx context.Context, tx *sql.Tx, groupID string, input groupPermissionInput) error {
	now := time.Now().UnixMilli()
	if _, err := tx.ExecContext(ctx, bindSQL(`DELETE FROM platform_group_permissions WHERE group_id=?`), groupID); err != nil {
		return err
	}
	seen := map[string]struct{}{}
	for _, item := range input.Permissions {
		item.ClusterID = strings.TrimSpace(item.ClusterID)
		item.Namespace = strings.TrimSpace(item.Namespace)
		item.Access = strings.ToLower(strings.TrimSpace(item.Access))
		if item.ClusterID == "" || item.Namespace == "" || (item.Access != "viewer" && item.Access != "editor") {
			return errors.New("命名空间授权项包含无效的集群、命名空间或权限级别")
		}
		key := item.ClusterID + "\x00" + item.Namespace
		if _, duplicate := seen[key]; duplicate {
			continue
		}
		seen[key] = struct{}{}
		if _, err := tx.ExecContext(ctx, bindSQL(`INSERT INTO platform_group_permissions (id,group_id,cluster_id,namespace,access_level,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`), "gperm-"+randomID()[:12], groupID, item.ClusterID, item.Namespace, item.Access, now, now); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, bindSQL(`DELETE FROM platform_group_rbac_bindings WHERE group_id=?`), groupID); err != nil {
		return err
	}
	seenBinding := map[string]struct{}{}
	for _, item := range input.RBACBindings {
		item.TemplateID = strings.TrimSpace(item.TemplateID)
		item.ClusterID = strings.TrimSpace(item.ClusterID)
		item.Namespace = strings.TrimSpace(item.Namespace)
		if item.TemplateID == "" || item.ClusterID == "" {
			return errors.New("RBAC 绑定项缺少模板或集群")
		}
		key := item.TemplateID + "\x00" + item.ClusterID + "\x00" + item.Namespace
		if _, duplicate := seenBinding[key]; duplicate {
			continue
		}
		seenBinding[key] = struct{}{}
		if _, err := tx.ExecContext(ctx, bindSQL(`INSERT INTO platform_group_rbac_bindings (id,group_id,template_id,cluster_id,namespace,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`), "grbac-"+randomID()[:12], groupID, item.TemplateID, item.ClusterID, item.Namespace, now, now); err != nil {
			return err
		}
	}
	return nil
}
