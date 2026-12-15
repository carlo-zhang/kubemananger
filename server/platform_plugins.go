package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// Built-in modules are registered here so the UI and API share one catalog.
// Modules start disabled until an administrator explicitly enables them.
// A disabled module remains installed and can be re-enabled without data loss.
type platformPlugin struct {
	routes      []string
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Category    string `json:"category"`
	Version     string `json:"version"`
	Enabled     bool   `json:"enabled"`
	UpdatedAt   string `json:"updatedAt,omitempty"`
}

var builtInPlugins = []platformPlugin{
	{ID: "helm", routes: []string{"/api/helm", "/api/helm-release", "/api/helm-repos"}, Name: "Helm", Description: "应用、商店与仓库管理", Category: "应用交付", Version: "内置 · " + displayVersion()},
	{ID: "cluster-console", routes: []string{"/api/cluster-terminal"}, Name: "集群控制台", Description: "在节点管理中打开交互式集群终端", Category: "运维工具", Version: "内置 · " + displayVersion()},
	{ID: "multi-cluster", routes: []string{"/api/clusters"}, Name: "多集群管理", Description: "接入远程集群并切换当前集群", Category: "集群管理", Version: "内置 · " + displayVersion()},
	{ID: "identity-providers", routes: []string{"/api/platform-identity-providers"}, Name: "身份提供商", Description: "OIDC 企业登录与用户组映射", Category: "平台管理", Version: "内置 · " + displayVersion()},
}

func migratePlatformPlugins(ctx context.Context) error {
	_, err := platformDB.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS platform_plugins (
		id VARCHAR(64) PRIMARY KEY,
		enabled INTEGER NOT NULL,
		updated_at BIGINT NOT NULL
	)`)
	if err != nil {
		return fmt.Errorf("migrate platform plugins: %w", err)
	}
	return nil
}

func knownPlugin(id string) bool {
	for _, plugin := range builtInPlugins {
		if plugin.ID == id {
			return true
		}
	}
	return false
}

func platformPluginEnabled(ctx context.Context, id string) (bool, error) {
	if !knownPlugin(id) {
		return false, fmt.Errorf("unknown plugin %q", id)
	}
	var enabled int
	err := platformDB.QueryRowContext(ctx, bindSQL(`SELECT enabled FROM platform_plugins WHERE id = ?`), id).Scan(&enabled)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	return enabled != 0, nil
}

func pluginForPath(path string) string {
	for _, p := range builtInPlugins {
		for _, route := range p.routes {
			if path == route || strings.HasPrefix(path, route+"/") {
				return p.ID
			}
		}
	}
	return ""
}

func pluginForRequest(r *http.Request) string {
	if r.URL.Path == "/api/clusters" && r.Method == http.MethodGet {
		return ""
	}
	return pluginForPath(r.URL.Path)
}

func platformPluginsAPI(w http.ResponseWriter, r *http.Request) {
	if platformDB == nil {
		respond(w, http.StatusServiceUnavailable, commandResult{Error: "平台数据库不可用"})
		return
	}
	switch r.Method {
	case http.MethodGet:
		items := make([]platformPlugin, len(builtInPlugins))
		copy(items, builtInPlugins)
		rows, err := platformDB.QueryContext(r.Context(), `SELECT id,enabled,updated_at FROM platform_plugins`)
		if err != nil {
			respond(w, 500, commandResult{Error: "读取插件状态失败"})
			return
		}
		defer rows.Close()
		byID := make(map[string]*platformPlugin, len(items))
		for i := range items {
			byID[items[i].ID] = &items[i]
		}
		for rows.Next() {
			var id string
			var enabled int
			var updated int64
			if err := rows.Scan(&id, &enabled, &updated); err != nil {
				respond(w, 500, commandResult{Error: "读取插件状态失败"})
				return
			}
			if item := byID[id]; item != nil {
				item.Enabled = enabled != 0
				item.UpdatedAt = time.Unix(updated, 0).UTC().Format(time.RFC3339)
			}
		}
		if rows.Err() != nil {
			respond(w, 500, commandResult{Error: "读取插件状态失败"})
			return
		}
		respond(w, http.StatusOK, map[string]any{"items": items})
	case http.MethodPut:
		var input struct {
			ID      string `json:"id"`
			Enabled *bool  `json:"enabled"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&input); err != nil || input.Enabled == nil || !knownPlugin(input.ID) {
			respond(w, http.StatusBadRequest, commandResult{Error: "插件配置无效"})
			return
		}
		value := 0
		if *input.Enabled {
			value = 1
		}
		tx, err := platformDB.BeginTx(r.Context(), nil)
		if err == nil {
			_, err = tx.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_plugins WHERE id = ?`), input.ID)
		}
		if err == nil {
			_, err = tx.ExecContext(r.Context(), bindSQL(`INSERT INTO platform_plugins (id, enabled, updated_at) VALUES (?, ?, ?)`), input.ID, value, time.Now().Unix())
		}
		if err == nil && input.ID == "identity-providers" && value == 0 {
			for _, q := range []string{`DELETE FROM platform_sessions WHERE user_id IN (SELECT user_id FROM oidc_members)`, `DELETE FROM oidc_challenges`} {
				if _, err = tx.ExecContext(r.Context(), q); err != nil {
					break
				}
			}
		}
		if err != nil {
			if tx != nil {
				_ = tx.Rollback()
			}
			respond(w, http.StatusInternalServerError, commandResult{Error: "保存插件配置失败"})
			return
		}
		if err = tx.Commit(); err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "保存插件配置失败"})
			return
		}
		respond(w, http.StatusOK, map[string]any{"ok": true, "id": input.ID, "enabled": *input.Enabled})
	default:
		w.Header().Set("Allow", "GET, PUT")
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持此请求方法"})
	}
}

// Forward links carry the target in the stored session, not the current sidebar selection.
func needsRemoteCluster(r *http.Request) bool {
	path := r.URL.Path
	if strings.HasPrefix(path, "/forward/") {
		id, _, _ := strings.Cut(strings.TrimPrefix(path, "/forward/"), "/")
		portForwards.Lock()
		defer portForwards.Unlock()
		s := portForwards.Items[id]
		return s != nil && s.Cluster != "" && s.Cluster != "in-cluster"
	}
	if path == "/api/clusters" || path == "/api/platform-plugins" || strings.HasPrefix(path, "/api/auth/") || path == "/api/platform-security" && r.Method == http.MethodGet {
		return false
	}
	return clusterIDFromRequest(r) != "in-cluster"
}
