package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"gopkg.in/yaml.v3"
)

const (
	maxHelmRepositoryBody = 128 << 10
	maxHelmIndexBytes     = 24 << 20
	defaultHelmPageSize   = 10
)

type helmCatalogRepository struct {
	ID                  string `json:"id"`
	Name                string `json:"name"`
	URL                 string `json:"url"`
	Username            string `json:"username,omitempty"`
	PasswordCiphertext  string `json:"-"`
	HasPassword         bool   `json:"hasPassword"`
	InsecureSkipTLS     bool   `json:"insecureSkipTLS"`
	SyncIntervalMinutes int    `json:"syncIntervalMinutes"`
	LastSyncAt          int64  `json:"lastSyncAt,omitempty"`
	Status              string `json:"status"`
	SyncError           string `json:"syncError,omitempty"`
	ChartCount          int    `json:"chartCount"`
	CreatedAt           int64  `json:"createdAt"`
	UpdatedAt           int64  `json:"updatedAt"`
}

type helmCatalogRepositoryInput struct {
	ID                  string `json:"id"`
	Name                string `json:"name"`
	URL                 string `json:"url"`
	Username            string `json:"username"`
	Password            string `json:"password"`
	ClearPassword       bool   `json:"clearPassword"`
	InsecureSkipTLS     bool   `json:"insecureSkipTLS"`
	SyncIntervalMinutes int    `json:"syncIntervalMinutes"`
}

type helmIndex struct {
	Entries map[string][]helmIndexVersion `yaml:"entries"`
}

type helmIndexVersion struct {
	Version     string   `yaml:"version"`
	AppVersion  string   `yaml:"appVersion"`
	Description string   `yaml:"description"`
	Icon        string   `yaml:"icon"`
	Home        string   `yaml:"home"`
	Keywords    []string `yaml:"keywords"`
	Deprecated  bool     `yaml:"deprecated"`
	Created     string   `yaml:"created"`
}

type helmCatalogChart struct {
	RepositoryID   string   `json:"repositoryId"`
	RepositoryName string   `json:"repositoryName"`
	Name           string   `json:"name"`
	Version        string   `json:"version"`
	Versions       []string `json:"versions"`
	AppVersion     string   `json:"appVersion,omitempty"`
	Description    string   `json:"description,omitempty"`
	Icon           string   `json:"icon,omitempty"`
	Home           string   `json:"home,omitempty"`
	Keywords       []string `json:"keywords,omitempty"`
	Deprecated     bool     `json:"deprecated,omitempty"`
	Created        string   `json:"created,omitempty"`
}

type helmCatalogAction struct {
	RepositoryID  string `json:"repositoryId"`
	Chart         string `json:"chart"`
	Version       string `json:"version"`
	Release       string `json:"release"`
	Namespace     string `json:"namespace"`
	ValuesYAML    string `json:"valuesYaml"`
	Wait          bool   `json:"wait"`
	Atomic        bool   `json:"atomic"`
	TimeoutSecond int    `json:"timeoutSeconds"`
}

var helmCatalogSyncMu sync.Mutex

func initHelmCatalog(ctx context.Context) error {
	if platformDB == nil {
		return errors.New("platform database is unavailable")
	}
	if err := migrateHelmCatalog(ctx); err != nil {
		return err
	}
	go helmCatalogSyncLoop()
	return nil
}

func migrateHelmCatalog(ctx context.Context) error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS platform_helm_repositories (
			id VARCHAR(64) PRIMARY KEY,
			name VARCHAR(128) NOT NULL UNIQUE,
			url TEXT NOT NULL,
			username VARCHAR(255) NOT NULL DEFAULT '',
			password_ciphertext TEXT NOT NULL,
			sync_interval_minutes INTEGER NOT NULL DEFAULT 60,
			last_sync_at BIGINT NOT NULL DEFAULT 0,
			last_sync_status VARCHAR(24) NOT NULL DEFAULT 'pending',
			last_sync_error TEXT NOT NULL,
			chart_count INTEGER NOT NULL DEFAULT 0,
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS platform_helm_charts (
			repository_id VARCHAR(64) NOT NULL,
			chart_name VARCHAR(255) NOT NULL,
			chart_version VARCHAR(128) NOT NULL,
			app_version VARCHAR(128) NOT NULL DEFAULT '',
			description TEXT NOT NULL,
			icon TEXT NOT NULL,
			home TEXT NOT NULL,
			keywords_json TEXT NOT NULL,
			deprecated INTEGER NOT NULL DEFAULT 0,
			chart_created VARCHAR(96) NOT NULL DEFAULT '',
			sort_order INTEGER NOT NULL DEFAULT 0,
			updated_at BIGINT NOT NULL
		)`,
	}
	for _, statement := range statements {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("migrate Helm catalog database: %w", err)
		}
	}
	if _, err := platformDB.ExecContext(ctx, `ALTER TABLE platform_helm_repositories ADD COLUMN insecure_skip_tls INTEGER NOT NULL DEFAULT 0`); err != nil && !duplicateColumnError(err) {
		return fmt.Errorf("migrate Helm repository TLS setting: %w", err)
	}
	return nil
}

func registerHelmCatalog(mux *http.ServeMux) {
	mux.HandleFunc("/api/helm/repositories", helmCatalogRepositoriesAPI)
	mux.HandleFunc("/api/helm/repositories/sync", helmCatalogRepositorySyncAPI)
	mux.HandleFunc("/api/helm/catalog", helmCatalogAPI)
	mux.HandleFunc("/api/helm/catalog/values", helmCatalogValuesAPI)
	mux.HandleFunc("/api/helm/catalog/render", helmCatalogRenderAPI)
	mux.HandleFunc("/api/helm/catalog/install", helmCatalogInstallAPI)
}

func helmCatalogRepositoriesAPI(w http.ResponseWriter, r *http.Request) {
	if platformDB == nil {
		respond(w, http.StatusServiceUnavailable, commandResult{Error: "平台数据库不可用，无法管理 Helm 仓库"})
		return
	}
	switch r.Method {
	case http.MethodGet:
		repositories, err := listHelmCatalogRepositories(r.Context())
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: err.Error()})
			return
		}
		respond(w, http.StatusOK, map[string]any{"items": repositories})
	case http.MethodPost:
		input, err := decodeHelmRepositoryInput(r)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		repository, err := createHelmCatalogRepository(r.Context(), input)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		resetHelmRepositoryRuntime()
		go syncHelmCatalogRepository(context.Background(), repository.ID)
		respond(w, http.StatusCreated, repository)
	case http.MethodPut:
		input, err := decodeHelmRepositoryInput(r)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		if input.ID == "" {
			input.ID = strings.TrimSpace(r.URL.Query().Get("id"))
		}
		repository, err := updateHelmCatalogRepository(r.Context(), input)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		resetHelmRepositoryRuntime()
		go syncHelmCatalogRepository(context.Background(), repository.ID)
		respond(w, http.StatusOK, repository)
	case http.MethodDelete:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		if id == "" {
			respond(w, http.StatusBadRequest, commandResult{Error: "缺少 Helm 仓库 ID"})
			return
		}
		if err := deleteHelmCatalogRepository(r.Context(), id); err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		resetHelmRepositoryRuntime()
		respond(w, http.StatusOK, map[string]any{"ok": true})
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}

func helmCatalogRepositorySyncAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		var input struct {
			ID string `json:"id"`
		}
		_ = json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&input)
		id = strings.TrimSpace(input.ID)
	}
	if id == "" {
		respond(w, http.StatusBadRequest, commandResult{Error: "缺少 Helm 仓库 ID"})
		return
	}
	if err := syncHelmCatalogRepository(r.Context(), id); err != nil {
		respond(w, http.StatusBadGateway, commandResult{Error: err.Error()})
		return
	}
	repository, err := getHelmCatalogRepository(r.Context(), id, false)
	if err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: err.Error()})
		return
	}
	respond(w, http.StatusOK, repository)
}

func helmCatalogAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	repositoryID := strings.TrimSpace(r.URL.Query().Get("repositoryId"))
	page := parseBoundedInt(r.URL.Query().Get("page"), 1, 1, 100000)
	pageSize := parseBoundedInt(r.URL.Query().Get("pageSize"), defaultHelmPageSize, 1, 100)
	charts, err := readHelmCatalogCharts(r.Context(), repositoryID)
	if err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: err.Error()})
		return
	}
	filtered := charts[:0]
	for _, chart := range charts {
		haystack := strings.ToLower(strings.Join([]string{chart.Name, chart.RepositoryName, chart.Description, strings.Join(chart.Keywords, " ")}, " "))
		if query == "" || strings.Contains(haystack, query) {
			filtered = append(filtered, chart)
		}
	}
	total := len(filtered)
	start := (page - 1) * pageSize
	if start > total {
		start = total
	}
	end := start + pageSize
	if end > total {
		end = total
	}
	respond(w, http.StatusOK, map[string]any{"items": filtered[start:end], "page": page, "pageSize": pageSize, "total": total})
}

func helmCatalogValuesAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	repository, chart, version, err := resolveHelmCatalogReference(r.Context(), r.URL.Query().Get("repositoryId"), r.URL.Query().Get("chart"), r.URL.Query().Get("version"))
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	args := append([]string{"show", "values", chart}, helmRepositoryCommandArgs(repository, version)...)
	result := runForRequestTimeout(r, 90*time.Second, "helm", args, nil)
	if !result.OK {
		respond(w, http.StatusBadGateway, result)
		return
	}
	respond(w, http.StatusOK, map[string]any{"ok": true, "valuesYaml": result.Output})
}

func helmCatalogRenderAPI(w http.ResponseWriter, r *http.Request) {
	action, repository, err := decodeHelmCatalogAction(r)
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	args := []string{"template", action.Release, action.Chart, "--namespace", action.Namespace}
	args = append(args, helmRepositoryCommandArgs(repository, action.Version)...)
	var stdin []byte
	if strings.TrimSpace(action.ValuesYAML) != "" {
		args = append(args, "--values", "-")
		stdin = []byte(action.ValuesYAML)
	}
	result := runForRequestTimeout(r, 120*time.Second, "helm", args, stdin)
	if !result.OK {
		respond(w, http.StatusBadRequest, result)
		return
	}
	respond(w, http.StatusOK, map[string]any{"ok": true, "manifest": result.Output})
}

func helmCatalogInstallAPI(w http.ResponseWriter, r *http.Request) {
	action, repository, err := decodeHelmCatalogAction(r)
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	timeout := action.TimeoutSecond
	if timeout == 0 {
		timeout = 180
	}
	if timeout < 15 || timeout > 600 {
		respond(w, http.StatusBadRequest, commandResult{Error: "超时时间必须在 15 到 600 秒之间"})
		return
	}
	args := []string{"upgrade", "--install", action.Release, action.Chart, "--namespace", action.Namespace, "--create-namespace", "--timeout", strconv.Itoa(timeout) + "s", "--history-max", "20"}
	args = append(args, helmRepositoryCommandArgs(repository, action.Version)...)
	if action.Wait || action.Atomic {
		args = append(args, "--wait")
	}
	if action.Atomic {
		args = append(args, "--atomic")
	}
	var stdin []byte
	if strings.TrimSpace(action.ValuesYAML) != "" {
		args = append(args, "--values", "-")
		stdin = []byte(action.ValuesYAML)
	}
	result := runForRequestTimeout(r, time.Duration(timeout+30)*time.Second, "helm", args, stdin)
	if !result.OK {
		respond(w, http.StatusBadRequest, result)
		return
	}
	respond(w, http.StatusOK, map[string]any{"ok": true, "output": result.Output})
}

func decodeHelmCatalogAction(r *http.Request) (helmCatalogAction, helmCatalogRepository, error) {
	if r.Method != http.MethodPost {
		return helmCatalogAction{}, helmCatalogRepository{}, errors.New("不支持的请求方法")
	}
	var action helmCatalogAction
	decoder := json.NewDecoder(io.LimitReader(r.Body, maxHelmValuesBytes+(64<<10)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&action); err != nil {
		return action, helmCatalogRepository{}, errors.New("Helm 操作请求无效")
	}
	action.RepositoryID = strings.TrimSpace(action.RepositoryID)
	action.Chart = strings.TrimSpace(action.Chart)
	action.Version = strings.TrimSpace(action.Version)
	action.Release = strings.TrimSpace(action.Release)
	action.Namespace = strings.TrimSpace(action.Namespace)
	if len(action.ValuesYAML) > maxHelmValuesBytes {
		return action, helmCatalogRepository{}, errors.New("Values YAML 不能超过 1 MiB")
	}
	repository, chart, version, err := resolveHelmCatalogReference(r.Context(), action.RepositoryID, action.Chart, action.Version)
	if err != nil {
		return action, repository, err
	}
	action.Chart, action.Version = chart, version
	if !valid(action.Release, action.Namespace) {
		return action, repository, errors.New("Release 或命名空间无效")
	}
	return action, repository, nil
}

func helmRepositoryCommandArgs(repository helmCatalogRepository, version string) []string {
	args := []string{"--repo", repository.URL}
	if repository.InsecureSkipTLS {
		args = append(args, "--insecure-skip-tls-verify")
	}
	if version != "" {
		args = append(args, "--version", version)
	}
	if repository.Username != "" {
		args = append(args, "--username", repository.Username)
	}
	if repository.PasswordCiphertext != "" {
		if password, err := decryptHelmCredential(repository.PasswordCiphertext); err == nil && password != "" {
			args = append(args, "--password", password)
		}
	}
	return args
}

func resolveHelmCatalogReference(ctx context.Context, repositoryID, chart, version string) (helmCatalogRepository, string, string, error) {
	repositoryID, chart, version = strings.TrimSpace(repositoryID), strings.TrimSpace(chart), strings.TrimSpace(version)
	if repositoryID == "" || !valid(chart) || (version != "" && !valid(version)) {
		return helmCatalogRepository{}, "", "", errors.New("仓库、Chart 或版本参数无效")
	}
	repository, err := getHelmCatalogRepository(ctx, repositoryID, true)
	if err != nil {
		return repository, "", "", err
	}
	var exists int
	err = platformDB.QueryRowContext(ctx, bindSQL(`SELECT COUNT(*) FROM platform_helm_charts WHERE repository_id=? AND chart_name=? AND (?='' OR chart_version=?)`), repositoryID, chart, version, version).Scan(&exists)
	if err != nil || exists == 0 {
		return repository, "", "", errors.New("缓存中不存在指定 Chart 版本，请先同步仓库")
	}
	return repository, chart, version, nil
}

func decodeHelmRepositoryInput(r *http.Request) (helmCatalogRepositoryInput, error) {
	var input helmCatalogRepositoryInput
	decoder := json.NewDecoder(io.LimitReader(r.Body, maxHelmRepositoryBody))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		return input, errors.New("Helm 仓库请求格式无效")
	}
	input.ID = strings.TrimSpace(input.ID)
	input.Name = strings.TrimSpace(input.Name)
	input.URL = strings.TrimRight(strings.TrimSpace(input.URL), "/")
	input.Username = strings.TrimSpace(input.Username)
	if !valid(input.Name) || len(input.Name) > 128 {
		return input, errors.New("仓库名称无效")
	}
	parsed, err := url.Parse(input.URL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil {
		return input, errors.New("仓库地址必须是有效且不内嵌凭据的 HTTP 或 HTTPS URL")
	}
	if input.SyncIntervalMinutes == 0 {
		input.SyncIntervalMinutes = 60
	}
	if input.SyncIntervalMinutes < 5 || input.SyncIntervalMinutes > 10080 {
		return input, errors.New("同步周期必须在 5 到 10080 分钟之间")
	}
	if len(input.Username) > 255 || len(input.Password) > 4096 {
		return input, errors.New("仓库认证信息过长")
	}
	return input, nil
}

func createHelmCatalogRepository(ctx context.Context, input helmCatalogRepositoryInput) (helmCatalogRepository, error) {
	now, id := time.Now().UnixMilli(), randomID()
	ciphertext, err := encryptHelmCredential(input.Password)
	if err != nil {
		return helmCatalogRepository{}, err
	}
	_, err = platformDB.ExecContext(ctx, bindSQL(`INSERT INTO platform_helm_repositories (id,name,url,username,password_ciphertext,insecure_skip_tls,sync_interval_minutes,last_sync_at,last_sync_status,last_sync_error,chart_count,created_at,updated_at) VALUES (?,?,?,?,?,?,?,0,'pending','',0,?,?)`), id, input.Name, input.URL, input.Username, ciphertext, boolInt(input.InsecureSkipTLS), input.SyncIntervalMinutes, now, now)
	if err != nil {
		return helmCatalogRepository{}, fmt.Errorf("保存 Helm 仓库失败，名称可能已存在: %w", err)
	}
	return getHelmCatalogRepository(ctx, id, false)
}

func updateHelmCatalogRepository(ctx context.Context, input helmCatalogRepositoryInput) (helmCatalogRepository, error) {
	if input.ID == "" {
		return helmCatalogRepository{}, errors.New("缺少 Helm 仓库 ID")
	}
	existing, err := getHelmCatalogRepository(ctx, input.ID, true)
	if err != nil {
		return helmCatalogRepository{}, err
	}
	ciphertext := existing.PasswordCiphertext
	if input.ClearPassword {
		ciphertext = ""
	} else if input.Password != "" {
		ciphertext, err = encryptHelmCredential(input.Password)
		if err != nil {
			return helmCatalogRepository{}, err
		}
	}
	_, err = platformDB.ExecContext(ctx, bindSQL(`UPDATE platform_helm_repositories SET name=?,url=?,username=?,password_ciphertext=?,insecure_skip_tls=?,sync_interval_minutes=?,last_sync_status='pending',last_sync_error='',updated_at=? WHERE id=?`), input.Name, input.URL, input.Username, ciphertext, boolInt(input.InsecureSkipTLS), input.SyncIntervalMinutes, time.Now().UnixMilli(), input.ID)
	if err != nil {
		return helmCatalogRepository{}, fmt.Errorf("更新 Helm 仓库失败: %w", err)
	}
	return getHelmCatalogRepository(ctx, input.ID, false)
}

func deleteHelmCatalogRepository(ctx context.Context, id string) error {
	helmCatalogSyncMu.Lock()
	defer helmCatalogSyncMu.Unlock()
	repository, err := getHelmCatalogRepository(ctx, id, false)
	if err != nil {
		return err
	}
	tx, err := platformDB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, bindSQL(`DELETE FROM platform_helm_charts WHERE repository_id=?`), id); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, bindSQL(`DELETE FROM platform_helm_repositories WHERE id=?`), id)
	if err != nil {
		return err
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		return errors.New("Helm 仓库不存在")
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	// The database is authoritative. Removing the CLI cache prevents a deleted
	// repository name from remaining usable by the legacy release workflow.
	_ = runManagement("helm", []string{"repo", "remove", repository.Name}, nil)
	return nil
}

func listHelmCatalogRepositories(ctx context.Context) ([]helmCatalogRepository, error) {
	rows, err := platformDB.QueryContext(ctx, `SELECT id,name,url,username,password_ciphertext,insecure_skip_tls,sync_interval_minutes,last_sync_at,last_sync_status,last_sync_error,chart_count,created_at,updated_at FROM platform_helm_repositories ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []helmCatalogRepository{}
	for rows.Next() {
		var item helmCatalogRepository
		var insecureSkipTLS int
		if err = rows.Scan(&item.ID, &item.Name, &item.URL, &item.Username, &item.PasswordCiphertext, &insecureSkipTLS, &item.SyncIntervalMinutes, &item.LastSyncAt, &item.Status, &item.SyncError, &item.ChartCount, &item.CreatedAt, &item.UpdatedAt); err != nil {
			return nil, err
		}
		item.InsecureSkipTLS = insecureSkipTLS != 0
		item.HasPassword = item.PasswordCiphertext != ""
		item.PasswordCiphertext = ""
		items = append(items, item)
	}
	return items, rows.Err()
}

func getHelmCatalogRepository(ctx context.Context, id string, includeCredential bool) (helmCatalogRepository, error) {
	var item helmCatalogRepository
	var insecureSkipTLS int
	err := platformDB.QueryRowContext(ctx, bindSQL(`SELECT id,name,url,username,password_ciphertext,insecure_skip_tls,sync_interval_minutes,last_sync_at,last_sync_status,last_sync_error,chart_count,created_at,updated_at FROM platform_helm_repositories WHERE id=?`), id).Scan(&item.ID, &item.Name, &item.URL, &item.Username, &item.PasswordCiphertext, &insecureSkipTLS, &item.SyncIntervalMinutes, &item.LastSyncAt, &item.Status, &item.SyncError, &item.ChartCount, &item.CreatedAt, &item.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return item, errors.New("Helm 仓库不存在")
	}
	if err != nil {
		return item, err
	}
	item.InsecureSkipTLS = insecureSkipTLS != 0
	item.HasPassword = item.PasswordCiphertext != ""
	if !includeCredential {
		item.PasswordCiphertext = ""
	}
	return item, nil
}

func readHelmCatalogCharts(ctx context.Context, repositoryID string) ([]helmCatalogChart, error) {
	query := `SELECT c.repository_id,r.name,c.chart_name,c.chart_version,c.app_version,c.description,c.icon,c.home,c.keywords_json,c.deprecated,c.chart_created,c.sort_order FROM platform_helm_charts c JOIN platform_helm_repositories r ON r.id=c.repository_id`
	args := []any{}
	if repositoryID != "" {
		query += ` WHERE c.repository_id=?`
		args = append(args, repositoryID)
	}
	query += ` ORDER BY r.name,c.chart_name,c.sort_order,c.chart_version DESC`
	rows, err := platformDB.QueryContext(ctx, bindSQL(query), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type key struct{ repository, chart string }
	positions := map[key]int{}
	items := []helmCatalogChart{}
	for rows.Next() {
		var repositoryIDValue, repositoryName, name, version, appVersion, description, icon, home, keywordsJSON, created string
		var deprecated, order int
		if err = rows.Scan(&repositoryIDValue, &repositoryName, &name, &version, &appVersion, &description, &icon, &home, &keywordsJSON, &deprecated, &created, &order); err != nil {
			return nil, err
		}
		itemKey := key{repositoryIDValue, name}
		position, exists := positions[itemKey]
		if !exists {
			keywords := []string{}
			_ = json.Unmarshal([]byte(keywordsJSON), &keywords)
			position = len(items)
			positions[itemKey] = position
			items = append(items, helmCatalogChart{RepositoryID: repositoryIDValue, RepositoryName: repositoryName, Name: name, Version: version, AppVersion: appVersion, Description: description, Icon: icon, Home: home, Keywords: keywords, Deprecated: deprecated != 0, Created: created})
		}
		items[position].Versions = append(items[position].Versions, version)
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].RepositoryName == items[j].RepositoryName {
			return items[i].Name < items[j].Name
		}
		return items[i].RepositoryName < items[j].RepositoryName
	})
	return items, rows.Err()
}

func syncHelmCatalogRepository(ctx context.Context, id string) error {
	helmCatalogSyncMu.Lock()
	defer helmCatalogSyncMu.Unlock()
	repository, err := getHelmCatalogRepository(ctx, id, true)
	if err != nil {
		return err
	}
	_ = setHelmRepositorySyncState(context.Background(), id, "syncing", "", repository.LastSyncAt, repository.ChartCount)
	indexURL := strings.TrimRight(repository.URL, "/") + "/index.yaml"
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, indexURL, nil)
	if err != nil {
		return failHelmRepositorySync(id, err)
	}
	request.Header.Set("Accept", "application/x-yaml, text/yaml, application/yaml, text/plain")
	if repository.Username != "" || repository.PasswordCiphertext != "" {
		password, decryptErr := decryptHelmCredential(repository.PasswordCiphertext)
		if decryptErr != nil {
			return failHelmRepositorySync(id, decryptErr)
		}
		request.SetBasicAuth(repository.Username, password)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if repository.InsecureSkipTLS {
		// This is an explicit per-repository setting for private repositories
		// with self-signed certificates. It is never enabled by default.
		transport.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: true} // #nosec G402
	}
	client := &http.Client{Timeout: 30 * time.Second, Transport: transport}
	response, err := client.Do(request)
	if err != nil {
		return failHelmRepositorySync(id, fmt.Errorf("读取仓库索引失败: %w", err))
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return failHelmRepositorySync(id, fmt.Errorf("仓库索引返回 HTTP %d", response.StatusCode))
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxHelmIndexBytes+1))
	if err != nil {
		return failHelmRepositorySync(id, err)
	}
	if len(body) > maxHelmIndexBytes {
		return failHelmRepositorySync(id, errors.New("仓库 index.yaml 超过 24 MiB 限制"))
	}
	var index helmIndex
	if err = yaml.Unmarshal(body, &index); err != nil {
		return failHelmRepositorySync(id, fmt.Errorf("解析仓库 index.yaml 失败: %w", err))
	}
	if index.Entries == nil {
		return failHelmRepositorySync(id, errors.New("仓库 index.yaml 没有 entries"))
	}
	tx, err := platformDB.BeginTx(ctx, nil)
	if err != nil {
		return failHelmRepositorySync(id, err)
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, bindSQL(`DELETE FROM platform_helm_charts WHERE repository_id=?`), id); err != nil {
		return failHelmRepositorySync(id, err)
	}
	chartCount, now := 0, time.Now().UnixMilli()
	for name, versions := range index.Entries {
		if strings.TrimSpace(name) == "" {
			continue
		}
		chartCount++
		for order, version := range versions {
			if strings.TrimSpace(version.Version) == "" {
				continue
			}
			keywords, _ := json.Marshal(version.Keywords)
			deprecated := 0
			if version.Deprecated {
				deprecated = 1
			}
			_, err = tx.ExecContext(ctx, bindSQL(`INSERT INTO platform_helm_charts (repository_id,chart_name,chart_version,app_version,description,icon,home,keywords_json,deprecated,chart_created,sort_order,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`), id, name, version.Version, version.AppVersion, version.Description, version.Icon, version.Home, string(keywords), deprecated, version.Created, order, now)
			if err != nil {
				return failHelmRepositorySync(id, err)
			}
		}
	}
	if _, err = tx.ExecContext(ctx, bindSQL(`UPDATE platform_helm_repositories SET last_sync_at=?,last_sync_status='ready',last_sync_error='',chart_count=?,updated_at=? WHERE id=?`), now, chartCount, now, id); err != nil {
		return failHelmRepositorySync(id, err)
	}
	if err = tx.Commit(); err != nil {
		return failHelmRepositorySync(id, err)
	}
	return nil
}

func setHelmRepositorySyncState(ctx context.Context, id, status, message string, lastSync int64, chartCount int) error {
	_, err := platformDB.ExecContext(ctx, bindSQL(`UPDATE platform_helm_repositories SET last_sync_status=?,last_sync_error=?,last_sync_at=?,chart_count=?,updated_at=? WHERE id=?`), status, message, lastSync, chartCount, time.Now().UnixMilli(), id)
	return err
}

func failHelmRepositorySync(id string, cause error) error {
	message := cause.Error()
	if len(message) > 2000 {
		message = message[:2000]
	}
	if platformDB != nil {
		_, _ = platformDB.ExecContext(context.Background(), bindSQL(`UPDATE platform_helm_repositories SET last_sync_status='error',last_sync_error=?,updated_at=? WHERE id=?`), message, time.Now().UnixMilli(), id)
	}
	return cause
}

func helmCatalogSyncLoop() {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		repositories, err := listHelmCatalogRepositories(ctx)
		if err == nil {
			now := time.Now().UnixMilli()
			for _, repository := range repositories {
				interval := int64(repository.SyncIntervalMinutes) * int64(time.Minute/time.Millisecond)
				if repository.Status != "syncing" && (repository.LastSyncAt == 0 || now-repository.LastSyncAt >= interval) {
					_ = syncHelmCatalogRepository(ctx, repository.ID)
				}
			}
		}
		cancel()
	}
}

func encryptHelmCredential(value string) (string, error) {
	if value == "" {
		return "", nil
	}
	block, err := aes.NewCipher(helmCredentialKey())
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nonce, nonce, []byte(value), []byte("kubemanager-helm-repository"))
	return "v1:" + base64.RawStdEncoding.EncodeToString(sealed), nil
}

func decryptHelmCredential(value string) (string, error) {
	if value == "" {
		return "", nil
	}
	if !strings.HasPrefix(value, "v1:") {
		return "", errors.New("Helm 仓库凭据格式无效")
	}
	encoded, err := base64.RawStdEncoding.DecodeString(strings.TrimPrefix(value, "v1:"))
	if err != nil {
		return "", errors.New("Helm 仓库凭据解码失败")
	}
	block, err := aes.NewCipher(helmCredentialKey())
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil || len(encoded) < gcm.NonceSize() {
		return "", errors.New("Helm 仓库凭据无效")
	}
	plain, err := gcm.Open(nil, encoded[:gcm.NonceSize()], encoded[gcm.NonceSize():], []byte("kubemanager-helm-repository"))
	if err != nil {
		return "", errors.New("Helm 仓库凭据无法解密，请检查 KUBEMANAGER_CREDENTIAL_KEY")
	}
	return string(plain), nil
}

func helmCredentialKey() []byte {
	material := os.Getenv("KUBEMANAGER_CREDENTIAL_KEY")
	if material == "" {
		material = os.Getenv("KUBEMANAGER_ADMIN_PASSWORD")
	}
	sum := sha256.Sum256([]byte("kubemanager/helm/v1\x00" + material))
	return sum[:]
}

func parseBoundedInt(raw string, fallback, minimum, maximum int) int {
	value, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || value < minimum || value > maximum {
		return fallback
	}
	return value
}

// helmRepositoriesLegacy keeps the original endpoint working for older clients
// while repository definitions now live in the platform database.
func helmRepositoriesLegacy(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		repositories, err := listHelmCatalogRepositories(r.Context())
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: err.Error()})
			return
		}
		entries := make([]helmRepositoryEntry, 0, len(repositories))
		for _, repository := range repositories {
			entries = append(entries, helmRepositoryEntry{Name: repository.Name, URL: repository.URL})
		}
		respond(w, http.StatusOK, entries)
	case http.MethodPost:
		input, err := decodeHelmRepositoryInput(r)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		repository, err := createHelmCatalogRepository(r.Context(), input)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		resetHelmRepositoryRuntime()
		go syncHelmCatalogRepository(context.Background(), repository.ID)
		respond(w, http.StatusCreated, map[string]any{"ok": true, "name": repository.Name})
	case http.MethodPut:
		repositories, err := listHelmCatalogRepositories(r.Context())
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: err.Error()})
			return
		}
		for _, repository := range repositories {
			if err = syncHelmCatalogRepository(r.Context(), repository.ID); err != nil {
				respond(w, http.StatusBadGateway, commandResult{Error: err.Error()})
				return
			}
		}
		respond(w, http.StatusOK, map[string]any{"ok": true})
	case http.MethodDelete:
		name := strings.TrimSpace(r.URL.Query().Get("name"))
		repositories, err := listHelmCatalogRepositories(r.Context())
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: err.Error()})
			return
		}
		for _, repository := range repositories {
			if repository.Name != name {
				continue
			}
			if err = deleteHelmCatalogRepository(r.Context(), repository.ID); err != nil {
				respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
				return
			}
			resetHelmRepositoryRuntime()
			respond(w, http.StatusOK, map[string]any{"ok": true})
			return
		}
		respond(w, http.StatusNotFound, commandResult{Error: "Helm 仓库不存在"})
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}
