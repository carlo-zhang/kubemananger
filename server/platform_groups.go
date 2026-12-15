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

type platformGroupSummary struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	RoleID   string `json:"roleId"`
	RoleName string `json:"roleName,omitempty"`
}

type platformGroup struct {
	ID           string                     `json:"id"`
	Name         string                     `json:"name"`
	Description  string                     `json:"description,omitempty"`
	RoleID       string                     `json:"roleId"`
	RoleName     string                     `json:"roleName,omitempty"`
	BaseRole     string                     `json:"baseRole,omitempty"`
	UserIDs      []string                   `json:"userIds"`
	Permissions  []groupNamespacePermission `json:"permissions,omitempty"`
	RBACBindings []groupRBACBinding         `json:"rbacBindings,omitempty"`
	CreatedAt    string                     `json:"createdAt,omitempty"`
	UpdatedAt    string                     `json:"updatedAt,omitempty"`
}

func migratePlatformGroups(ctx context.Context) error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS platform_groups (
			id VARCHAR(64) PRIMARY KEY,
			name VARCHAR(64) NOT NULL UNIQUE,
			description VARCHAR(256) NOT NULL DEFAULT '',
			role_id VARCHAR(64) NOT NULL,
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS platform_group_members (
			group_id VARCHAR(64) NOT NULL,
			user_id VARCHAR(64) NOT NULL,
			created_at BIGINT NOT NULL,
			PRIMARY KEY (group_id,user_id)
		)`,
	}
	for _, statement := range statements {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	return nil
}

func loadIdentityGroups(ctx context.Context, userID string) ([]platformGroupSummary, error) {
	members := `SELECT group_id FROM platform_group_members WHERE user_id=?`
	args := []any{userID}
	if strings.HasPrefix(userID, "oidc-") {
		members += ` UNION SELECT group_id FROM oidc_members WHERE user_id=?`
		args = append(args, userID)
	}
	rows, err := platformDB.QueryContext(ctx, bindSQL(`SELECT g.id,g.name,g.role_id,r.name FROM platform_groups g JOIN platform_roles r ON r.id=g.role_id WHERE g.id IN (`+members+`) ORDER BY g.name`), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []platformGroupSummary{}
	for rows.Next() {
		var item platformGroupSummary
		if err = rows.Scan(&item.ID, &item.Name, &item.RoleID, &item.RoleName); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// mergeNamespacePermissions unions existing (user-owned) permissions with
// inherited group permissions. For the same cluster/namespace scope the higher
// access level wins, so a group never silently downgrades a user's own grant.
func mergeNamespacePermissions(existing, inherited []namespacePermission) []namespacePermission {
	level := map[string]int{"viewer": 1, "editor": 2}
	byScope := map[string]namespacePermission{}
	order := []string{}
	add := func(item namespacePermission) {
		key := item.ClusterID + "\x00" + item.Namespace
		if current, ok := byScope[key]; ok {
			if level[item.Access] > level[current.Access] {
				current.Access = item.Access
				byScope[key] = current
			}
			return
		}
		byScope[key] = item
		order = append(order, key)
	}
	for _, item := range existing {
		add(item)
	}
	for _, item := range inherited {
		add(namespacePermission{ID: item.ID, ClusterID: item.ClusterID, Namespace: item.Namespace, Access: item.Access})
	}
	merged := make([]namespacePermission, 0, len(order))
	for _, key := range order {
		merged = append(merged, byScope[key])
	}
	return merged
}

func applyGroupRoleInheritance(ctx context.Context, identity *platformIdentity) error {
	groups, err := loadIdentityGroups(ctx, identity.ID)
	if err != nil {
		return err
	}
	identity.Groups = groups
	modules := map[string]struct{}{}
	for _, module := range identity.PlatformModules {
		modules[module] = struct{}{}
	}
	for _, group := range groups {
		role, roleErr := findPlatformRole(ctx, group.RoleID)
		if roleErr != nil {
			return roleErr
		}
		if roleLevel(role.BaseRole) > roleLevel(identity.Role) {
			identity.Role = role.BaseRole
		}
		for _, module := range role.Modules {
			modules[module] = struct{}{}
		}
		// Merge the group's namespace authorisations into the identity. The
		// result is a union with the highest access level winning per scope,
		// so members inherit every group's permissions alongside their own.
		perms, permErr := loadGroupNamespacePermissions(ctx, group.ID)
		if permErr != nil {
			return permErr
		}
		inherited := make([]namespacePermission, 0, len(perms))
		for _, item := range perms {
			inherited = append(inherited, namespacePermission{ID: item.ID, ClusterID: item.ClusterID, Namespace: item.Namespace, Access: item.Access})
		}
		identity.NamespacePermissions = mergeNamespacePermissions(identity.NamespacePermissions, inherited)
	}
	identity.PlatformModules = identity.PlatformModules[:0]
	for _, module := range platformModuleCatalog {
		if _, ok := modules[module["id"]]; ok {
			identity.PlatformModules = append(identity.PlatformModules, module["id"])
		}
	}
	return nil
}

func listPlatformGroups(ctx context.Context) ([]platformGroup, error) {
	rows, err := platformDB.QueryContext(ctx, `SELECT g.id,g.name,g.description,g.role_id,r.name,r.base_role,g.created_at,g.updated_at FROM platform_groups g JOIN platform_roles r ON r.id=g.role_id ORDER BY g.name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []platformGroup{}
	for rows.Next() {
		var item platformGroup
		var created, updated int64
		if err = rows.Scan(&item.ID, &item.Name, &item.Description, &item.RoleID, &item.RoleName, &item.BaseRole, &created, &updated); err != nil {
			return nil, err
		}
		item.CreatedAt, item.UpdatedAt = millisTime(created), millisTime(updated)
		memberRows, memberErr := platformDB.QueryContext(ctx, bindSQL(`SELECT user_id FROM platform_group_members WHERE group_id=? ORDER BY user_id`), item.ID)
		if memberErr != nil {
			return nil, memberErr
		}
		for memberRows.Next() {
			var userID string
			if memberErr = memberRows.Scan(&userID); memberErr != nil {
				memberRows.Close()
				return nil, memberErr
			}
			item.UserIDs = append(item.UserIDs, userID)
		}
		memberRows.Close()
		if perms, permErr := loadGroupNamespacePermissions(ctx, item.ID); permErr != nil {
			return nil, permErr
		} else {
			item.Permissions = perms
		}
		if rbac, rbacErr := loadGroupRBACBindings(ctx, item.ID); rbacErr != nil {
			return nil, rbacErr
		} else {
			item.RBACBindings = rbac
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func decodePlatformGroupInput(w http.ResponseWriter, r *http.Request) (platformGroup, error) {
	var input platformGroup
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil {
		return input, errors.New("用户组参数无效")
	}
	input.Name = strings.TrimSpace(input.Name)
	input.Description = strings.TrimSpace(input.Description)
	input.RoleID = strings.ToLower(strings.TrimSpace(input.RoleID))
	if input.Name == "" || len([]rune(input.Name)) > 64 || len([]rune(input.Description)) > 256 {
		return input, errors.New("用户组名称不能为空且不能超过 64 字，说明不能超过 256 字")
	}
	if _, err := findPlatformRole(r.Context(), input.RoleID); err != nil {
		return input, errors.New("用户组绑定的角色不存在")
	}
	seen := map[string]struct{}{}
	users := input.UserIDs[:0]
	for _, userID := range input.UserIDs {
		userID = strings.TrimSpace(userID)
		if userID == "" {
			continue
		}
		if _, duplicate := seen[userID]; duplicate {
			continue
		}
		if _, err := findPlatformIdentityByID(r.Context(), userID); err != nil {
			return input, errors.New("用户组包含不存在的用户")
		}
		seen[userID] = struct{}{}
		users = append(users, userID)
	}
	input.UserIDs = users
	return input, nil
}

func saveGroupMembers(ctx context.Context, tx *sql.Tx, groupID string, userIDs []string) error {
	if _, err := tx.ExecContext(ctx, bindSQL(`DELETE FROM platform_group_members WHERE group_id=?`), groupID); err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	for _, userID := range userIDs {
		if _, err := tx.ExecContext(ctx, bindSQL(`INSERT INTO platform_group_members (group_id,user_id,created_at) VALUES (?,?,?)`), groupID, userID, now); err != nil {
			return err
		}
	}
	return nil
}

func platformGroupsAPI(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := listPlatformGroups(r.Context())
		if err != nil {
			respond(w, 500, commandResult{Error: "用户组列表读取失败"})
			return
		}
		respond(w, 200, map[string]any{"items": items})
	case http.MethodPost:
		input, err := decodePlatformGroupInput(w, r)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		input.ID = "group-" + randomID()[:12]
		tx, err := platformDB.BeginTx(r.Context(), nil)
		if err == nil {
			now := time.Now().UnixMilli()
			_, err = tx.ExecContext(r.Context(), bindSQL(`INSERT INTO platform_groups (id,name,description,role_id,created_at,updated_at) VALUES (?,?,?,?,?,?)`), input.ID, input.Name, input.Description, input.RoleID, now, now)
		}
		if err == nil {
			err = saveGroupMembers(r.Context(), tx, input.ID, input.UserIDs)
		}
		if err == nil {
			err = saveGroupPermissions(r.Context(), tx, input.ID, groupPermissionInput{Permissions: input.Permissions, RBACBindings: input.RBACBindings})
		}
		if err != nil {
			if tx != nil {
				_ = tx.Rollback()
			}
			respond(w, 409, commandResult{Error: "用户组名称已存在、成员或权限保存失败"})
			return
		}
		_ = tx.Commit()
		respond(w, 201, map[string]any{"ok": true, "id": input.ID})
	case http.MethodPut:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		input, err := decodePlatformGroupInput(w, r)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		tx, err := platformDB.BeginTx(r.Context(), nil)
		if err == nil {
			result, updateErr := tx.ExecContext(r.Context(), bindSQL(`UPDATE platform_groups SET name=?,description=?,role_id=?,updated_at=? WHERE id=?`), input.Name, input.Description, input.RoleID, time.Now().UnixMilli(), id)
			err = updateErr
			if err == nil {
				if affected, _ := result.RowsAffected(); affected == 0 {
					err = sql.ErrNoRows
				}
			}
		}
		if err == nil {
			err = saveGroupMembers(r.Context(), tx, id, input.UserIDs)
		}
		if err == nil {
			err = saveGroupPermissions(r.Context(), tx, id, groupPermissionInput{Permissions: input.Permissions, RBACBindings: input.RBACBindings})
		}
		if err != nil {
			if tx != nil {
				_ = tx.Rollback()
			}
			respond(w, 409, commandResult{Error: "用户组不存在、名称冲突或成员权限保存失败"})
			return
		}
		_ = tx.Commit()
		platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_sessions WHERE user_id IN (SELECT user_id FROM platform_group_members WHERE group_id=?)`), id)
		respond(w, 200, map[string]any{"ok": true})
	case http.MethodDelete:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		tx, err := platformDB.BeginTx(r.Context(), nil)
		if err == nil {
			_, err = tx.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_group_members WHERE group_id=?`), id)
		}
		if err == nil {
			_, err = tx.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_group_permissions WHERE group_id=?`), id)
		}
		if err == nil {
			_, err = tx.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_group_rbac_bindings WHERE group_id=?`), id)
		}
		if err == nil {
			result, deleteErr := tx.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_groups WHERE id=?`), id)
			err = deleteErr
			if err == nil {
				if affected, _ := result.RowsAffected(); affected == 0 {
					err = sql.ErrNoRows
				}
			}
		}
		if err != nil {
			if tx != nil {
				_ = tx.Rollback()
			}
			respond(w, 404, commandResult{Error: "用户组不存在"})
			return
		}
		_ = tx.Commit()
		respond(w, 200, map[string]any{"ok": true})
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}
