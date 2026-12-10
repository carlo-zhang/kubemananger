package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
)

type platformRoleDefinition struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	BaseRole    string   `json:"baseRole"`
	Modules     []string `json:"modules"`
	BuiltIn     bool     `json:"builtIn"`
	CreatedAt   string   `json:"createdAt,omitempty"`
	UpdatedAt   string   `json:"updatedAt,omitempty"`
}

var platformRoleIDPattern = regexp.MustCompile(`^[a-z][a-z0-9._-]{1,31}$`)

var platformModuleCatalog = []map[string]string{
	{"id": "overview", "name": "总览"},
	{"id": "workloads", "name": "工作负载"},
	{"id": "network", "name": "网络与服务"},
	{"id": "helm", "name": "Helm"},
	{"id": "config", "name": "配置"},
	{"id": "rbac", "name": "访问控制"},
	{"id": "crd", "name": "自定义资源"},
	{"id": "storage", "name": "存储"},
	{"id": "events", "name": "事件"},
	{"id": "platform", "name": "平台管理"},
}

var platformModuleSet = func() map[string]struct{} {
	items := make(map[string]struct{}, len(platformModuleCatalog))
	for _, module := range platformModuleCatalog {
		items[module["id"]] = struct{}{}
	}
	return items
}()

func defaultRoleModules(baseRole string) []string {
	modules := make([]string, 0, len(platformModuleCatalog))
	for _, module := range platformModuleCatalog {
		if module["id"] == "platform" && baseRole != "admin" {
			continue
		}
		modules = append(modules, module["id"])
	}
	return modules
}

func migratePlatformRoles(ctx context.Context) error {
	if _, err := platformDB.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS platform_roles (
		id VARCHAR(64) PRIMARY KEY,
		name VARCHAR(64) NOT NULL UNIQUE,
		description VARCHAR(256) NOT NULL DEFAULT '',
		base_role VARCHAR(16) NOT NULL,
		modules_json TEXT NOT NULL,
		built_in INTEGER NOT NULL DEFAULT 0,
		created_at BIGINT NOT NULL,
		updated_at BIGINT NOT NULL
	)`); err != nil {
		return err
	}
	if _, err := platformDB.ExecContext(ctx, `ALTER TABLE platform_users ADD COLUMN role_id VARCHAR(64) NOT NULL DEFAULT ''`); err != nil && !duplicateColumnError(err) {
		return err
	}
	now := time.Now().UnixMilli()
	builtIns := []platformRoleDefinition{
		{ID: "admin", Name: "平台管理员", Description: "管理平台、全部集群与资源", BaseRole: "admin", Modules: defaultRoleModules("admin"), BuiltIn: true},
		{ID: "editor", Name: "平台编辑者", Description: "管理授权范围内的应用资源", BaseRole: "editor", Modules: defaultRoleModules("editor"), BuiltIn: true},
		{ID: "viewer", Name: "只读用户", Description: "查看授权范围内的资源", BaseRole: "viewer", Modules: defaultRoleModules("viewer"), BuiltIn: true},
	}
	for _, role := range builtIns {
		encoded, _ := json.Marshal(role.Modules)
		var count int
		if err := platformDB.QueryRowContext(ctx, bindSQL(`SELECT COUNT(*) FROM platform_roles WHERE id=?`), role.ID).Scan(&count); err != nil {
			return err
		}
		if count == 0 {
			if _, err := platformDB.ExecContext(ctx, bindSQL(`INSERT INTO platform_roles (id,name,description,base_role,modules_json,built_in,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`), role.ID, role.Name, role.Description, role.BaseRole, string(encoded), 1, now, now); err != nil {
				return err
			}
		}
	}
	_, err := platformDB.ExecContext(ctx, `UPDATE platform_users SET role_id=platform_role WHERE role_id='' OR role_id IS NULL`)
	if err != nil {
		return err
	}
	if err := migratePlatformGroups(ctx); err != nil {
		return err
	}
	return migrateGroupPermissions(ctx)
}

func scanPlatformRole(scanner interface{ Scan(...any) error }) (platformRoleDefinition, error) {
	var role platformRoleDefinition
	var modules string
	var builtIn int
	var created, updated int64
	err := scanner.Scan(&role.ID, &role.Name, &role.Description, &role.BaseRole, &modules, &builtIn, &created, &updated)
	if err != nil {
		return role, err
	}
	role.BuiltIn = builtIn != 0
	role.CreatedAt, role.UpdatedAt = millisTime(created), millisTime(updated)
	_ = json.Unmarshal([]byte(modules), &role.Modules)
	return role, nil
}

func findPlatformRole(ctx context.Context, id string) (platformRoleDefinition, error) {
	id = strings.ToLower(strings.TrimSpace(id))
	return scanPlatformRole(platformDB.QueryRowContext(ctx, bindSQL(`SELECT id,name,description,base_role,modules_json,built_in,created_at,updated_at FROM platform_roles WHERE id=?`), id))
}

func resolvePlatformUserRole(ctx context.Context, input platformUserInput) (platformRoleDefinition, error) {
	id := strings.TrimSpace(input.RoleID)
	if id == "" {
		id = strings.TrimSpace(input.Role)
	}
	if id == "" {
		id = "viewer"
	}
	role, err := findPlatformRole(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return role, errors.New("所选平台角色不存在")
	}
	return role, err
}

func listPlatformRoles(ctx context.Context) ([]platformRoleDefinition, error) {
	rows, err := platformDB.QueryContext(ctx, `SELECT id,name,description,base_role,modules_json,built_in,created_at,updated_at FROM platform_roles ORDER BY built_in DESC,name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []platformRoleDefinition{}
	for rows.Next() {
		role, scanErr := scanPlatformRole(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		items = append(items, role)
	}
	return items, rows.Err()
}

func attachPlatformRole(ctx context.Context, identity *platformIdentity) error {
	if identity.RoleID == "" {
		identity.RoleID = identity.Role
	}
	role, err := findPlatformRole(ctx, identity.RoleID)
	if errors.Is(err, sql.ErrNoRows) && identity.RoleID != identity.Role {
		identity.RoleID = identity.Role
		role, err = findPlatformRole(ctx, identity.Role)
	}
	if err != nil {
		return err
	}
	identity.Role = role.BaseRole
	identity.RoleID = role.ID
	identity.RoleName = role.Name
	identity.PlatformModules = append([]string(nil), role.Modules...)
	return applyGroupRoleInheritance(ctx, identity)
}

func normalizePlatformModules(input []string) ([]string, error) {
	seen := map[string]struct{}{}
	modules := make([]string, 0, len(input))
	for _, item := range input {
		item = strings.ToLower(strings.TrimSpace(item))
		if _, ok := platformModuleSet[item]; !ok {
			return nil, errors.New("包含未知的平台模块")
		}
		if _, duplicate := seen[item]; duplicate {
			continue
		}
		seen[item] = struct{}{}
		modules = append(modules, item)
	}
	if len(modules) == 0 {
		return nil, errors.New("角色至少需要一个可见模块")
	}
	sort.Strings(modules)
	return modules, nil
}

func decodePlatformRoleInput(w http.ResponseWriter, r *http.Request) (platformRoleDefinition, error) {
	var input platformRoleDefinition
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil {
		return input, errors.New("角色参数无效")
	}
	input.ID = strings.ToLower(strings.TrimSpace(input.ID))
	input.Name = strings.TrimSpace(input.Name)
	input.Description = strings.TrimSpace(input.Description)
	input.BaseRole = strings.ToLower(strings.TrimSpace(input.BaseRole))
	if input.ID != "" && !platformRoleIDPattern.MatchString(input.ID) {
		return input, errors.New("角色标识需为 2-32 位小写字母、数字、点、下划线或短横线")
	}
	if input.Name == "" || len([]rune(input.Name)) > 64 || len([]rune(input.Description)) > 256 {
		return input, errors.New("角色名称不能为空且不能超过 64 字，说明不能超过 256 字")
	}
	if roleLevel(input.BaseRole) == 0 {
		return input, errors.New("执行权限必须是 admin、editor 或 viewer")
	}
	modules, err := normalizePlatformModules(input.Modules)
	input.Modules = modules
	if err == nil && input.BaseRole != "admin" {
		for _, module := range input.Modules {
			if module == "platform" {
				return input, errors.New("只有管理员基础角色可以访问平台管理模块")
			}
		}
	}
	return input, err
}

func registerPlatformRoles(mux *http.ServeMux) {
	mux.HandleFunc("/api/platform-roles", platformRolesAPI)
	mux.HandleFunc("/api/platform-role-modules", platformRoleModulesAPI)
	mux.HandleFunc("/api/platform-groups", platformGroupsAPI)
}

func platformRoleModulesAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	respond(w, http.StatusOK, map[string]any{"items": platformModuleCatalog})
}

func platformRolesAPI(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := listPlatformRoles(r.Context())
		if err != nil {
			respond(w, 500, commandResult{Error: "角色列表读取失败"})
			return
		}
		respond(w, 200, map[string]any{"items": items})
	case http.MethodPost:
		input, err := decodePlatformRoleInput(w, r)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		if input.ID == "" {
			input.ID = "role-" + randomID()[:12]
		}
		encoded, _ := json.Marshal(input.Modules)
		now := time.Now().UnixMilli()
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`INSERT INTO platform_roles (id,name,description,base_role,modules_json,built_in,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`), input.ID, input.Name, input.Description, input.BaseRole, string(encoded), 0, now, now)
		if err != nil {
			respond(w, 409, commandResult{Error: "角色标识或名称已存在"})
			return
		}
		created, _ := findPlatformRole(r.Context(), input.ID)
		respond(w, 201, map[string]any{"ok": true, "role": created})
	case http.MethodPut:
		id := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("id")))
		current, err := findPlatformRole(r.Context(), id)
		if err != nil {
			respond(w, 404, commandResult{Error: "角色不存在"})
			return
		}
		if current.BuiltIn {
			respond(w, 400, commandResult{Error: "内置角色不能修改"})
			return
		}
		input, err := decodePlatformRoleInput(w, r)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		encoded, _ := json.Marshal(input.Modules)
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_roles SET name=?,description=?,base_role=?,modules_json=?,updated_at=? WHERE id=?`), input.Name, input.Description, input.BaseRole, string(encoded), time.Now().UnixMilli(), id)
		if err != nil {
			respond(w, 409, commandResult{Error: "角色名称已存在"})
			return
		}
		platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_users SET platform_role=?,updated_at=? WHERE role_id=?`), input.BaseRole, time.Now().UnixMilli(), id)
		platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_sessions WHERE user_id IN (SELECT id FROM platform_users WHERE role_id=?)`), id)
		respond(w, 200, map[string]any{"ok": true})
	case http.MethodDelete:
		id := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("id")))
		current, err := findPlatformRole(r.Context(), id)
		if err != nil {
			respond(w, 404, commandResult{Error: "角色不存在"})
			return
		}
		if current.BuiltIn {
			respond(w, 400, commandResult{Error: "内置角色不能删除"})
			return
		}
		var users int
		if err = platformDB.QueryRowContext(r.Context(), bindSQL(`SELECT COUNT(*) FROM platform_users WHERE role_id=?`), id).Scan(&users); err != nil {
			respond(w, 500, commandResult{Error: "角色绑定检查失败"})
			return
		}
		if users > 0 {
			respond(w, 409, commandResult{Error: "角色仍绑定用户，不能删除"})
			return
		}
		var groups int
		if err = platformDB.QueryRowContext(r.Context(), bindSQL(`SELECT COUNT(*) FROM platform_groups WHERE role_id=?`), id).Scan(&groups); err != nil {
			respond(w, 500, commandResult{Error: "角色用户组绑定检查失败"})
			return
		}
		if groups > 0 {
			respond(w, 409, commandResult{Error: "角色仍绑定用户组，不能删除"})
			return
		}
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_roles WHERE id=?`), id)
		if err != nil {
			respond(w, 500, commandResult{Error: "角色删除失败"})
			return
		}
		respond(w, 200, map[string]any{"ok": true})
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}
