package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

const maxPlatformSettingsBody = 8 << 20

var (
	platformColorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	idpTypePattern       = regexp.MustCompile(`^(ldap|oidc|oauth2|sso)$`)
)

type platformBrandingSettings struct {
	PlatformName     string         `json:"platformName"`
	PrimaryColor     string         `json:"primaryColor"`
	Logo             string         `json:"logo,omitempty"`
	LoginLogo        string         `json:"loginLogo,omitempty"`
	ShowBrandName    bool           `json:"showBrandName"`
	ShowBrandLogo    bool           `json:"showBrandLogo"`
	GitHubLabel      string         `json:"githubLabel"`
	GitHubURL        string         `json:"githubURL"`
	GitHubIcon       string         `json:"githubIcon,omitempty"`
	ShowGitHubLink   bool           `json:"showGithubLink"`
	Favicon          string         `json:"favicon,omitempty"`
	RegistrationInfo string         `json:"registrationInfo,omitempty"`
	LoginBackground  string         `json:"loginBackground,omitempty"`
	LoginTitle       string         `json:"loginTitle,omitempty"`
	GPULabelKey      string         `json:"gpuLabelKey,omitempty"`
	GPULabelValues   string         `json:"gpuLabelValues,omitempty"`
	GPULabelRules    []gpuLabelRule `json:"gpuLabelRules,omitempty"`
	CustomCSS        string         `json:"customCSS,omitempty"`
	LoginCSS         string         `json:"loginCSS,omitempty"`
	ConsoleCSS       string         `json:"consoleCSS,omitempty"`
	UpdatedAt        string         `json:"updatedAt,omitempty"`
}

type gpuLabelRule struct {
	Type        string `json:"type"`
	LabelKey    string `json:"labelKey"`
	LabelValue  string `json:"labelValue"`
	ResourceKey string `json:"resourceKey,omitempty"`
}

var defaultGPULabelRules = []gpuLabelRule{
	{Type: "NVIDIA GPU", LabelKey: "gpu-mode", LabelValue: "nvidia-gpu", ResourceKey: "nvidia.com/gpu"},
}

type platformIdentityProviderInput struct {
	Name                  string            `json:"name"`
	Type                  string            `json:"type"`
	Enabled               bool              `json:"enabled"`
	Endpoint              string            `json:"endpoint"`
	Issuer                string            `json:"issuer"`
	ClientID              string            `json:"clientId"`
	ClientSecret          string            `json:"clientSecret"`
	RedirectURL           string            `json:"redirectUrl"`
	AuthorizationEndpoint string            `json:"authorizationEndpoint"`
	TokenEndpoint         string            `json:"tokenEndpoint"`
	UserInfoEndpoint      string            `json:"userinfoEndpoint"`
	JWKSURI               string            `json:"jwksUri"`
	LogoutEndpoint        string            `json:"logoutEndpoint"`
	Scopes                string            `json:"scopes"`
	UsernameClaim         string            `json:"usernameClaim"`
	EmailClaim            string            `json:"emailClaim"`
	GroupsClaim           string            `json:"groupsClaim"`
	BaseDN                string            `json:"baseDn"`
	BindDN                string            `json:"bindDn"`
	UsernameAttribute     string            `json:"usernameAttribute"`
	EmailAttribute        string            `json:"emailAttribute"`
	UserSearchFilter      string            `json:"userSearchFilter"`
	GroupBaseDN           string            `json:"groupBaseDn"`
	GroupSearchFilter     string            `json:"groupSearchFilter"`
	GroupNameAttribute    string            `json:"groupNameAttribute"`
	StartTLS              bool              `json:"startTls"`
	InsecureSkipTLS       bool              `json:"insecureSkipTls"`
	GroupMapping          map[string]string `json:"groupMapping,omitempty"`
	SSOMode               string            `json:"ssoMode"`
}

type platformIdentityProvider struct {
	ID                    string            `json:"id"`
	Name                  string            `json:"name"`
	Type                  string            `json:"type"`
	Enabled               bool              `json:"enabled"`
	Endpoint              string            `json:"endpoint,omitempty"`
	Issuer                string            `json:"issuer,omitempty"`
	ClientID              string            `json:"clientId,omitempty"`
	RedirectURL           string            `json:"redirectUrl,omitempty"`
	AuthorizationEndpoint string            `json:"authorizationEndpoint,omitempty"`
	TokenEndpoint         string            `json:"tokenEndpoint,omitempty"`
	UserInfoEndpoint      string            `json:"userinfoEndpoint,omitempty"`
	JWKSURI               string            `json:"jwksUri,omitempty"`
	LogoutEndpoint        string            `json:"logoutEndpoint,omitempty"`
	Scopes                string            `json:"scopes,omitempty"`
	UsernameClaim         string            `json:"usernameClaim,omitempty"`
	EmailClaim            string            `json:"emailClaim,omitempty"`
	GroupsClaim           string            `json:"groupsClaim,omitempty"`
	BaseDN                string            `json:"baseDn,omitempty"`
	BindDN                string            `json:"bindDn,omitempty"`
	UsernameAttribute     string            `json:"usernameAttribute,omitempty"`
	EmailAttribute        string            `json:"emailAttribute,omitempty"`
	UserSearchFilter      string            `json:"userSearchFilter,omitempty"`
	GroupBaseDN           string            `json:"groupBaseDn,omitempty"`
	GroupSearchFilter     string            `json:"groupSearchFilter,omitempty"`
	GroupNameAttribute    string            `json:"groupNameAttribute,omitempty"`
	StartTLS              bool              `json:"startTls"`
	InsecureSkipTLS       bool              `json:"insecureSkipTls"`
	GroupMapping          map[string]string `json:"groupMapping,omitempty"`
	SSOMode               string            `json:"ssoMode,omitempty"`
	SecretConfigured      bool              `json:"secretConfigured"`
	CreatedAt             string            `json:"createdAt,omitempty"`
	UpdatedAt             string            `json:"updatedAt,omitempty"`
}

func migratePlatformSettings(ctx context.Context) error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS platform_branding_settings (
			id INTEGER PRIMARY KEY,
			platform_name VARCHAR(80) NOT NULL,
			primary_color VARCHAR(16) NOT NULL,
			logo TEXT NOT NULL,
			login_logo TEXT NOT NULL DEFAULT '',
			show_brand_name INTEGER NOT NULL DEFAULT 1,
			show_brand_logo INTEGER NOT NULL DEFAULT 1,
			github_label VARCHAR(80) NOT NULL DEFAULT 'kubemanager',
			github_url VARCHAR(2048) NOT NULL DEFAULT 'https://github.com/carlo-zhang/kubemananger',
			github_icon TEXT NOT NULL DEFAULT '',
			show_github_link INTEGER NOT NULL DEFAULT 1,
			favicon TEXT NOT NULL,
			registration_info VARCHAR(512) NOT NULL,
			login_background TEXT NOT NULL DEFAULT '',
			login_title VARCHAR(80) NOT NULL DEFAULT '',
			gpu_label_key VARCHAR(253) NOT NULL DEFAULT 'gpu-mode',
			gpu_label_values TEXT NOT NULL DEFAULT 'nvidia-gpu:NVIDIA GPU',
			gpu_label_rules TEXT NOT NULL DEFAULT '',
			custom_css TEXT NOT NULL DEFAULT '',
			login_css TEXT NOT NULL DEFAULT '',
			console_css TEXT NOT NULL DEFAULT '',
			updated_at BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS platform_identity_providers (
			id VARCHAR(64) PRIMARY KEY,
			name VARCHAR(80) NOT NULL,
			provider_type VARCHAR(16) NOT NULL,
			enabled INTEGER NOT NULL,
			endpoint VARCHAR(2048) NOT NULL,
			issuer VARCHAR(2048) NOT NULL,
			client_id VARCHAR(256) NOT NULL,
			client_secret TEXT NOT NULL,
			base_dn VARCHAR(512) NOT NULL,
			bind_dn VARCHAR(512) NOT NULL,
			username_attribute VARCHAR(128) NOT NULL,
			scopes VARCHAR(512) NOT NULL,
			sso_mode VARCHAR(64) NOT NULL,
			redirect_url VARCHAR(2048) NOT NULL DEFAULT '',
			authorization_endpoint VARCHAR(2048) NOT NULL DEFAULT '',
			token_endpoint VARCHAR(2048) NOT NULL DEFAULT '',
			userinfo_endpoint VARCHAR(2048) NOT NULL DEFAULT '',
			jwks_uri VARCHAR(2048) NOT NULL DEFAULT '',
			logout_endpoint VARCHAR(2048) NOT NULL DEFAULT '',
			username_claim VARCHAR(128) NOT NULL DEFAULT '',
			email_claim VARCHAR(128) NOT NULL DEFAULT '',
			groups_claim VARCHAR(128) NOT NULL DEFAULT '',
			email_attribute VARCHAR(128) NOT NULL DEFAULT '',
			user_search_filter VARCHAR(512) NOT NULL DEFAULT '',
			group_base_dn VARCHAR(512) NOT NULL DEFAULT '',
			group_search_filter VARCHAR(512) NOT NULL DEFAULT '',
			group_name_attribute VARCHAR(128) NOT NULL DEFAULT '',
			start_tls INTEGER NOT NULL DEFAULT 0,
			insecure_skip_tls INTEGER NOT NULL DEFAULT 0,
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL
		)`,
	}
	for _, statement := range statements {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("migrate platform settings: %w", err)
		}
	}
	brandingColumns := []string{
		`ALTER TABLE platform_branding_settings ADD COLUMN login_background TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_branding_settings ADD COLUMN login_logo TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_branding_settings ADD COLUMN login_title VARCHAR(80) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_branding_settings ADD COLUMN custom_css TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_branding_settings ADD COLUMN login_css TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_branding_settings ADD COLUMN console_css TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_branding_settings ADD COLUMN show_brand_name INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE platform_branding_settings ADD COLUMN show_brand_logo INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE platform_branding_settings ADD COLUMN github_label VARCHAR(80) NOT NULL DEFAULT 'kubemanager'`,
		`ALTER TABLE platform_branding_settings ADD COLUMN github_url VARCHAR(2048) NOT NULL DEFAULT 'https://github.com/carlo-zhang/kubemananger'`,
		`ALTER TABLE platform_branding_settings ADD COLUMN github_icon TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_branding_settings ADD COLUMN show_github_link INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE platform_branding_settings ADD COLUMN gpu_label_key VARCHAR(253) NOT NULL DEFAULT 'gpu-mode'`,
		`ALTER TABLE platform_branding_settings ADD COLUMN gpu_label_values TEXT NOT NULL DEFAULT 'nvidia-gpu:NVIDIA GPU'`,
		`ALTER TABLE platform_branding_settings ADD COLUMN gpu_label_rules TEXT NOT NULL DEFAULT ''`,
	}
	for _, statement := range brandingColumns {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil && !duplicateColumnError(err) {
			return fmt.Errorf("migrate platform branding settings: %w", err)
		}
	}
	var legacyGPUKey, legacyGPUValues, storedGPURules string
	err := platformDB.QueryRowContext(ctx, `SELECT gpu_label_key,gpu_label_values,gpu_label_rules FROM platform_branding_settings WHERE id=1`).Scan(&legacyGPUKey, &legacyGPUValues, &storedGPURules)
	if err == nil {
		var stored []gpuLabelRule
		invalidStored := strings.TrimSpace(storedGPURules) == "" || json.Unmarshal([]byte(storedGPURules), &stored) != nil || len(stored) == 0 || gpuLabelRulesNeedRepair(stored)
		if invalidStored {
			rulesJSON, _ := json.Marshal(legacyGPULabelRules(legacyGPUKey, legacyGPUValues))
			if _, err = platformDB.ExecContext(ctx, bindSQL(`UPDATE platform_branding_settings SET gpu_label_rules=? WHERE id=1`), string(rulesJSON)); err != nil {
				return fmt.Errorf("migrate legacy GPU label rules: %w", err)
			}
		}
	} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("read legacy GPU label rules: %w", err)
	}
	identityProviderColumns := []string{
		`ALTER TABLE platform_identity_providers ADD COLUMN oidc_mapping TEXT NULL`,
		`ALTER TABLE platform_identity_providers ADD COLUMN redirect_url VARCHAR(2048) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN authorization_endpoint VARCHAR(2048) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN token_endpoint VARCHAR(2048) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN userinfo_endpoint VARCHAR(2048) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN jwks_uri VARCHAR(2048) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN logout_endpoint VARCHAR(2048) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN username_claim VARCHAR(128) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN email_claim VARCHAR(128) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN groups_claim VARCHAR(128) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN email_attribute VARCHAR(128) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN user_search_filter VARCHAR(512) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN group_base_dn VARCHAR(512) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN group_search_filter VARCHAR(512) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN group_name_attribute VARCHAR(128) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_identity_providers ADD COLUMN start_tls INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE platform_identity_providers ADD COLUMN insecure_skip_tls INTEGER NOT NULL DEFAULT 0`,
	}
	for _, statement := range identityProviderColumns {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil && !duplicateColumnError(err) {
			return fmt.Errorf("migrate platform identity providers: %w", err)
		}
	}
	if _, err := platformDB.ExecContext(ctx, `UPDATE platform_identity_providers SET provider_type='oidc' WHERE provider_type='keycloak'`); err != nil {
		return fmt.Errorf("migrate legacy keycloak providers: %w", err)
	}
	if _, err := platformDB.ExecContext(ctx, `UPDATE platform_identity_providers SET provider_type='sso' WHERE provider_type='cas'`); err != nil {
		return fmt.Errorf("migrate legacy cas providers: %w", err)
	}
	var count int
	if err := platformDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM platform_branding_settings WHERE id=1`).Scan(&count); err != nil {
		return fmt.Errorf("read platform branding settings: %w", err)
	}
	if count == 0 {
		settings := defaultPlatformBrandingSettings()
		rulesJSON, _ := json.Marshal(settings.GPULabelRules)
		_, err := platformDB.ExecContext(ctx, bindSQL(`INSERT INTO platform_branding_settings (id,platform_name,primary_color,logo,login_logo,show_brand_name,show_brand_logo,github_label,github_url,github_icon,show_github_link,favicon,registration_info,login_background,login_title,gpu_label_key,gpu_label_values,gpu_label_rules,custom_css,login_css,console_css,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`), 1, settings.PlatformName, settings.PrimaryColor, settings.Logo, settings.LoginLogo, boolInt(settings.ShowBrandName), boolInt(settings.ShowBrandLogo), settings.GitHubLabel, settings.GitHubURL, settings.GitHubIcon, boolInt(settings.ShowGitHubLink), settings.Favicon, settings.RegistrationInfo, settings.LoginBackground, settings.LoginTitle, settings.GPULabelKey, settings.GPULabelValues, string(rulesJSON), settings.CustomCSS, settings.LoginCSS, settings.ConsoleCSS, time.Now().UnixMilli())
		if err != nil {
			return fmt.Errorf("initialize platform branding settings: %w", err)
		}
	}
	return nil
}

func registerPlatformSettings(mux *http.ServeMux) {
	mux.HandleFunc("/api/platform-branding", platformBrandingAPI)
	mux.HandleFunc("/api/platform-identity-providers", platformIdentityProvidersAPI)
	mux.HandleFunc("/api/platform-identity-providers/test", platformIdentityProviderTestAPI)
}

func defaultPlatformBrandingSettings() platformBrandingSettings {
	name := strings.TrimSpace(os.Getenv("KUBEMANAGER_PLATFORM_NAME"))
	if name == "" {
		name = "kubemanager"
	}
	color := strings.TrimSpace(os.Getenv("KUBEMANAGER_PRIMARY_COLOR"))
	if !platformColorPattern.MatchString(color) {
		color = "#44e1e6"
	}
	return platformBrandingSettings{
		PlatformName: name, PrimaryColor: color, ShowBrandName: true, ShowBrandLogo: true,
		GitHubLabel: "kubemanager", GitHubURL: "https://github.com/carlo-zhang/kubemananger", ShowGitHubLink: true,
		GPULabelKey: "gpu-mode", GPULabelValues: "nvidia-gpu:NVIDIA GPU", GPULabelRules: append([]gpuLabelRule(nil), defaultGPULabelRules...),
	}
}

func getPlatformBrandingSettings(ctx context.Context) platformBrandingSettings {
	settings := defaultPlatformBrandingSettings()
	if platformDB == nil {
		return settings
	}
	var updated int64
	var gpuRulesJSON string
	var showBrandName, showBrandLogo, showGitHubLink int
	if err := platformDB.QueryRowContext(ctx, `SELECT platform_name,primary_color,logo,login_logo,show_brand_name,show_brand_logo,github_label,github_url,github_icon,show_github_link,favicon,registration_info,login_background,login_title,gpu_label_key,gpu_label_values,gpu_label_rules,custom_css,login_css,console_css,updated_at FROM platform_branding_settings WHERE id=1`).Scan(&settings.PlatformName, &settings.PrimaryColor, &settings.Logo, &settings.LoginLogo, &showBrandName, &showBrandLogo, &settings.GitHubLabel, &settings.GitHubURL, &settings.GitHubIcon, &showGitHubLink, &settings.Favicon, &settings.RegistrationInfo, &settings.LoginBackground, &settings.LoginTitle, &settings.GPULabelKey, &settings.GPULabelValues, &gpuRulesJSON, &settings.CustomCSS, &settings.LoginCSS, &settings.ConsoleCSS, &updated); err == nil {
		settings.ShowBrandName = showBrandName != 0
		settings.ShowBrandLogo = showBrandLogo != 0
		settings.ShowGitHubLink = showGitHubLink != 0
		settings.UpdatedAt = millisTime(updated)
		if strings.TrimSpace(gpuRulesJSON) == "" || json.Unmarshal([]byte(gpuRulesJSON), &settings.GPULabelRules) != nil || len(settings.GPULabelRules) == 0 || gpuLabelRulesNeedRepair(settings.GPULabelRules) {
			settings.GPULabelRules = legacyGPULabelRules(settings.GPULabelKey, settings.GPULabelValues)
		}
		if oldDefaultGPULabelRules(settings.GPULabelRules) && settings.GPULabelKey == "gpu-mode" && strings.ReplaceAll(settings.GPULabelValues, `\n`, "\n") == "nvidia-gpu:NVIDIA GPU\namd-gpu:AMD GPU" {
			settings.GPULabelRules = append([]gpuLabelRule(nil), defaultGPULabelRules...)
			settings.GPULabelValues = "nvidia-gpu:NVIDIA GPU"
		}
	}
	return settings
}

func oldDefaultGPULabelRules(rules []gpuLabelRule) bool {
	return len(rules) == 2 &&
		rules[0] == defaultGPULabelRules[0] &&
		rules[1] == (gpuLabelRule{Type: "AMD GPU", LabelKey: "gpu-mode", LabelValue: "amd-gpu", ResourceKey: "amd.com/gpu"})
}

func validKubernetesLabelKey(value string) bool {
	return value != "" && len(value) <= 253 && regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9_.\-/]{0,251}[A-Za-z0-9])?$`).MatchString(value)
}

func legacyGPULabelRules(key, values string) []gpuLabelRule {
	key = strings.TrimSpace(key)
	if key == "" {
		key = "gpu-mode"
	}
	// Older UI versions could persist escaped newlines as the two characters
	// "\\n". Treat those as row separators so the compatibility migration does
	// not merge multiple GPU types into one malformed rule.
	values = strings.ReplaceAll(values, `\r\n`, "\n")
	values = strings.ReplaceAll(values, `\n`, "\n")
	rules := make([]gpuLabelRule, 0)
	for _, line := range strings.Split(values, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		value, label, found := strings.Cut(line, ":")
		value = strings.TrimSpace(value)
		label = strings.TrimSpace(label)
		if !found {
			label = value
		}
		if value == "" {
			continue
		}
		resourceKey := ""
		switch {
		case strings.Contains(strings.ToLower(label+" "+value), "nvidia"):
			resourceKey = "nvidia.com/gpu"
		case strings.Contains(strings.ToLower(label+" "+value), "amd"):
			resourceKey = "amd.com/gpu"
		case strings.Contains(strings.ToLower(label+" "+value), "intel"):
			resourceKey = "gpu.intel.com/i915"
		}
		rules = append(rules, gpuLabelRule{Type: label, LabelKey: key, LabelValue: value, ResourceKey: resourceKey})
	}
	if len(rules) == 0 {
		return append([]gpuLabelRule(nil), defaultGPULabelRules...)
	}
	return rules
}

func gpuLabelRulesNeedRepair(rules []gpuLabelRule) bool {
	for _, rule := range rules {
		for _, value := range []string{rule.Type, rule.LabelKey, rule.LabelValue, rule.ResourceKey} {
			if strings.Contains(value, `\n`) || strings.ContainsAny(value, "\r\n") {
				return true
			}
		}
	}
	return false
}

func normalizePlatformBranding(input platformBrandingSettings) (platformBrandingSettings, error) {
	input.PlatformName = strings.TrimSpace(input.PlatformName)
	input.PrimaryColor = strings.TrimSpace(input.PrimaryColor)
	input.Logo = strings.TrimSpace(input.Logo)
	input.LoginLogo = strings.TrimSpace(input.LoginLogo)
	input.GitHubLabel = strings.TrimSpace(input.GitHubLabel)
	input.GitHubURL = strings.TrimSpace(input.GitHubURL)
	input.GitHubIcon = strings.TrimSpace(input.GitHubIcon)
	if input.GitHubLabel == "" {
		input.GitHubLabel = "kubemanager"
	}
	if input.GitHubURL == "" {
		input.GitHubURL = "https://github.com/carlo-zhang/kubemananger"
	}
	input.Favicon = strings.TrimSpace(input.Favicon)
	input.RegistrationInfo = strings.TrimSpace(input.RegistrationInfo)
	input.LoginBackground = strings.TrimSpace(input.LoginBackground)
	input.LoginTitle = strings.TrimSpace(input.LoginTitle)
	input.GPULabelKey = strings.TrimSpace(input.GPULabelKey)
	input.GPULabelValues = strings.TrimSpace(input.GPULabelValues)
	if len(input.GPULabelRules) == 0 {
		input.GPULabelRules = legacyGPULabelRules(input.GPULabelKey, input.GPULabelValues)
	}
	input.CustomCSS = strings.TrimSpace(input.CustomCSS)
	input.LoginCSS = strings.TrimSpace(input.LoginCSS)
	input.ConsoleCSS = strings.TrimSpace(input.ConsoleCSS)
	if len([]rune(input.PlatformName)) < 2 || len([]rune(input.PlatformName)) > 80 {
		return input, errors.New("平台名称需为 2-80 个字符")
	}
	if !platformColorPattern.MatchString(input.PrimaryColor) {
		return input, errors.New("主色必须是六位十六进制颜色")
	}
	if err := validateImageReference(input.Logo); err != nil {
		return input, fmt.Errorf("Logo 无效: %w", err)
	}
	if err := validateImageReference(input.LoginLogo); err != nil {
		return input, fmt.Errorf("登录 Logo 无效: %w", err)
	}
	if len([]rune(input.GitHubLabel)) < 1 || len([]rune(input.GitHubLabel)) > 80 {
		return input, errors.New("GitHub 入口名称需为 1-80 个字符")
	}
	if err := validateWebReference(input.GitHubURL); err != nil {
		return input, fmt.Errorf("GitHub 项目地址无效: %w", err)
	}
	if err := validateImageReference(input.GitHubIcon); err != nil {
		return input, fmt.Errorf("GitHub 图标无效: %w", err)
	}
	if err := validateImageReference(input.Favicon); err != nil {
		return input, fmt.Errorf("浏览器图标无效: %w", err)
	}
	if err := validateImageReference(input.LoginBackground); err != nil {
		return input, fmt.Errorf("登录背景无效: %w", err)
	}
	if len([]rune(input.LoginTitle)) > 80 {
		return input, errors.New("登录窗口标题不能超过 80 个字符")
	}
	if input.GPULabelKey == "" {
		input.GPULabelKey = "gpu-mode"
	}
	if len(input.GPULabelKey) > 253 || !regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9_.\-/]{0,251}[A-Za-z0-9])?$`).MatchString(input.GPULabelKey) {
		return input, errors.New("GPU 标签键格式不符合 Kubernetes 标签规范")
	}
	if len([]byte(input.GPULabelValues)) > 4096 {
		return input, errors.New("GPU 类型映射不能超过 4 KiB")
	}
	if len(input.GPULabelRules) > 32 {
		return input, errors.New("GPU 识别规则不能超过 32 条")
	}
	seenRules := map[string]bool{}
	for index := range input.GPULabelRules {
		rule := &input.GPULabelRules[index]
		rule.Type = strings.TrimSpace(rule.Type)
		rule.LabelKey = strings.TrimSpace(rule.LabelKey)
		rule.LabelValue = strings.TrimSpace(rule.LabelValue)
		rule.ResourceKey = strings.TrimSpace(rule.ResourceKey)
		if rule.Type == "" || len([]rune(rule.Type)) > 80 {
			return input, errors.New("GPU 类型名称需为 1-80 个字符")
		}
		if !validKubernetesLabelKey(rule.LabelKey) {
			return input, errors.New("GPU 节点标签键格式不符合 Kubernetes 规范")
		}
		if rule.LabelValue == "" || len(rule.LabelValue) > 63 || !regexp.MustCompile(`^[A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?$`).MatchString(rule.LabelValue) {
			return input, errors.New("GPU 节点标签值格式不符合 Kubernetes 规范")
		}
		if rule.ResourceKey != "" && !validKubernetesLabelKey(rule.ResourceKey) {
			return input, errors.New("GPU 扩展资源键格式不符合 Kubernetes 规范")
		}
		identity := rule.LabelKey + "\x00" + rule.LabelValue
		if seenRules[identity] {
			return input, errors.New("GPU 识别规则存在重复的标签键和值")
		}
		seenRules[identity] = true
	}
	if len(input.GPULabelRules) > 0 {
		input.GPULabelKey = input.GPULabelRules[0].LabelKey
		legacy := make([]string, 0, len(input.GPULabelRules))
		for _, rule := range input.GPULabelRules {
			if rule.LabelKey == input.GPULabelKey {
				legacy = append(legacy, rule.LabelValue+":"+rule.Type)
			}
		}
		input.GPULabelValues = strings.Join(legacy, "\n")
	}
	if len([]byte(input.CustomCSS)) > 65536 {
		return input, errors.New("自定义 CSS 不能超过 64 KiB")
	}
	if len([]byte(input.LoginCSS)) > 65536 {
		return input, errors.New("登录页 CSS 不能超过 64 KiB")
	}
	if len([]byte(input.ConsoleCSS)) > 65536 {
		return input, errors.New("登录后 CSS 不能超过 64 KiB")
	}
	if len([]rune(input.RegistrationInfo)) > 512 {
		return input, errors.New("登录页备案信息不能超过 512 个字符")
	}
	return input, nil
}

func validateWebReference(value string) error {
	parsed, err := url.Parse(value)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" || parsed.User != nil {
		return errors.New("请输入不含账号信息的 http(s) URL")
	}
	return nil
}

func validateImageReference(value string) error {
	if value == "" {
		return nil
	}
	if len(value) > 1400000 {
		return errors.New("图片文件不能超过 1 MB")
	}
	if strings.HasPrefix(value, "data:image/") {
		comma := strings.IndexByte(value, ',')
		if comma < 0 || !strings.Contains(strings.ToLower(value[:comma]), ";base64") {
			return errors.New("仅支持 base64 图片 data URL")
		}
		return nil
	}
	parsed, err := url.Parse(value)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
		return errors.New("请输入 http(s) URL 或上传图片")
	}
	return nil
}

func platformBrandingAPI(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		respond(w, http.StatusOK, getPlatformBrandingSettings(r.Context()))
	case http.MethodPut:
		var input platformBrandingSettings
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPlatformSettingsBody))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&input); err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: "平台外观参数无效"})
			return
		}
		normalized, err := normalizePlatformBranding(input)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		now := time.Now().UnixMilli()
		rulesJSON, _ := json.Marshal(normalized.GPULabelRules)
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_branding_settings SET platform_name=?,primary_color=?,logo=?,login_logo=?,show_brand_name=?,show_brand_logo=?,github_label=?,github_url=?,github_icon=?,show_github_link=?,favicon=?,registration_info=?,login_background=?,login_title=?,gpu_label_key=?,gpu_label_values=?,gpu_label_rules=?,custom_css=?,login_css=?,console_css=?,updated_at=? WHERE id=1`), normalized.PlatformName, normalized.PrimaryColor, normalized.Logo, normalized.LoginLogo, boolInt(normalized.ShowBrandName), boolInt(normalized.ShowBrandLogo), normalized.GitHubLabel, normalized.GitHubURL, normalized.GitHubIcon, boolInt(normalized.ShowGitHubLink), normalized.Favicon, normalized.RegistrationInfo, normalized.LoginBackground, normalized.LoginTitle, normalized.GPULabelKey, normalized.GPULabelValues, string(rulesJSON), normalized.CustomCSS, normalized.LoginCSS, normalized.ConsoleCSS, now)
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "平台外观保存失败"})
			return
		}
		normalized.UpdatedAt = millisTime(now)
		respond(w, http.StatusOK, map[string]any{"ok": true, "settings": normalized})
	default:
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
	}
}

func normalizeIdentityProvider(input platformIdentityProviderInput) (platformIdentityProviderInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	input.Type = strings.ToLower(strings.TrimSpace(input.Type))
	input.Endpoint = strings.TrimSpace(input.Endpoint)
	input.Issuer = strings.TrimSpace(input.Issuer)
	input.ClientID = strings.TrimSpace(input.ClientID)
	input.RedirectURL = strings.TrimSpace(input.RedirectURL)
	input.AuthorizationEndpoint = strings.TrimSpace(input.AuthorizationEndpoint)
	input.TokenEndpoint = strings.TrimSpace(input.TokenEndpoint)
	input.UserInfoEndpoint = strings.TrimSpace(input.UserInfoEndpoint)
	input.JWKSURI = strings.TrimSpace(input.JWKSURI)
	input.LogoutEndpoint = strings.TrimSpace(input.LogoutEndpoint)
	input.BaseDN = strings.TrimSpace(input.BaseDN)
	input.BindDN = strings.TrimSpace(input.BindDN)
	input.UsernameAttribute = strings.TrimSpace(input.UsernameAttribute)
	input.EmailAttribute = strings.TrimSpace(input.EmailAttribute)
	input.UserSearchFilter = strings.TrimSpace(input.UserSearchFilter)
	input.GroupBaseDN = strings.TrimSpace(input.GroupBaseDN)
	input.GroupSearchFilter = strings.TrimSpace(input.GroupSearchFilter)
	input.GroupNameAttribute = strings.TrimSpace(input.GroupNameAttribute)
	input.Scopes = strings.TrimSpace(input.Scopes)
	input.UsernameClaim = strings.TrimSpace(input.UsernameClaim)
	input.EmailClaim = strings.TrimSpace(input.EmailClaim)
	input.GroupsClaim = strings.TrimSpace(input.GroupsClaim)
	input.SSOMode = strings.TrimSpace(input.SSOMode)
	if input.Name == "" || len([]rune(input.Name)) > 80 || !idpTypePattern.MatchString(input.Type) {
		return input, errors.New("请填写名称并选择受支持的身份协议")
	}
	if input.Type == "ldap" {
		if input.Endpoint == "" || input.BaseDN == "" {
			return input, errors.New("LDAP 需要服务器地址和 Base DN")
		}
		if !strings.HasPrefix(input.Endpoint, "ldap://") && !strings.HasPrefix(input.Endpoint, "ldaps://") {
			return input, errors.New("LDAP 地址必须以 ldap:// 或 ldaps:// 开头")
		}
		ldapURL, err := url.Parse(input.Endpoint)
		if err != nil || ldapURL.Host == "" || ldapURL.User != nil || ldapURL.Fragment != "" {
			return input, errors.New("LDAP 地址必须包含有效主机，且不能内嵌凭据或片段")
		}
		if input.UsernameAttribute == "" {
			input.UsernameAttribute = "uid"
		}
		if input.EmailAttribute == "" {
			input.EmailAttribute = "mail"
		}
		if input.UserSearchFilter == "" {
			input.UserSearchFilter = "(" + input.UsernameAttribute + "={0})"
		}
		if input.GroupSearchFilter == "" && input.GroupBaseDN != "" {
			input.GroupSearchFilter = "(member={dn})"
		}
		if input.GroupNameAttribute == "" && input.GroupBaseDN != "" {
			input.GroupNameAttribute = "cn"
		}
		if input.StartTLS && strings.HasPrefix(input.Endpoint, "ldaps://") {
			return input, errors.New("StartTLS 仅用于 ldap://；使用 ldaps:// 时请关闭 StartTLS")
		}
		if input.StartTLS && !strings.HasPrefix(input.Endpoint, "ldap://") {
			return input, errors.New("启用 StartTLS 时 LDAP 地址必须以 ldap:// 开头")
		}
	} else {
		if input.ClientID == "" {
			return input, errors.New("请填写 Client ID")
		}
		if input.RedirectURL == "" {
			return input, errors.New("请填写平台回调地址")
		}
		if err := validateIdentityCallbackURL(input.RedirectURL); err != nil {
			return input, err
		}
		if input.Type == "oidc" {
			if len(input.GroupMapping) > 0 {
				if !validOIDCCallback(input.RedirectURL) {
					return input, errors.New("请使用自动生成的 OIDC 回调路径和 HTTPS 地址，本机调试可使用 HTTP")
				}
				if input.InsecureSkipTLS {
					return input, errors.New("OIDC 登录必须校验 TLS 证书")
				}
			}
			if err := validateIdentityHTTPSURL("OIDC Issuer", input.Issuer, true); err != nil {
				return input, err
			}
		} else {
			if err := validateIdentityHTTPSURL("授权端点", input.AuthorizationEndpoint, true); err != nil {
				return input, err
			}
			if err := validateIdentityHTTPSURL("Token 端点", input.TokenEndpoint, true); err != nil {
				return input, err
			}
		}
		for _, candidate := range []struct {
			label string
			value string
		}{
			{"Issuer", input.Issuer},
			{"授权端点", input.AuthorizationEndpoint},
			{"Token 端点", input.TokenEndpoint},
			{"UserInfo 端点", input.UserInfoEndpoint},
			{"JWKS URI", input.JWKSURI},
			{"退出端点", input.LogoutEndpoint},
		} {
			if err := validateIdentityHTTPSURL(candidate.label, candidate.value, false); err != nil {
				return input, err
			}
		}
		if input.Scopes == "" {
			if input.Type == "oidc" {
				input.Scopes = "openid profile email"
			} else {
				input.Scopes = "profile email"
			}
		}
		if input.UsernameClaim == "" {
			input.UsernameClaim = "preferred_username"
		}
		if input.EmailClaim == "" {
			input.EmailClaim = "email"
		}
		if input.GroupsClaim == "" {
			input.GroupsClaim = "groups"
		}
	}
	return input, nil
}

func validateIdentityHTTPSURL(label, value string, required bool) error {
	if value == "" {
		if required {
			return fmt.Errorf("请填写%s", label)
		}
		return nil
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" {
		return fmt.Errorf("%s必须是无凭据、无片段的有效 HTTPS 地址", label)
	}
	return nil
}

func validateIdentityCallbackURL(value string) error {
	parsed, err := url.Parse(value)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" {
		return errors.New("平台回调地址必须是有效的 HTTP(S) 地址")
	}
	return nil
}

func platformCredentialKey() ([]byte, error) {
	material := strings.TrimSpace(os.Getenv("KUBEMANAGER_CREDENTIAL_KEY"))
	if material == "" {
		material = os.Getenv("KUBEMANAGER_ADMIN_PASSWORD")
	}
	if material == "" {
		return nil, errors.New("KUBEMANAGER_CREDENTIAL_KEY 或 KUBEMANAGER_ADMIN_PASSWORD 未配置")
	}
	digest := sha256.Sum256([]byte("kubemanager/platform-credential/v1\x00" + material))
	return digest[:], nil
}

func encryptPlatformCredential(plainText string) (string, error) {
	if plainText == "" {
		return "", nil
	}
	key, err := platformCredentialKey()
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err = io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}
	sealed := aead.Seal(nonce, nonce, []byte(plainText), []byte("platform-identity-provider"))
	return "v1:" + base64.RawURLEncoding.EncodeToString(sealed), nil
}

func decryptPlatformCredential(cipherText string) (string, error) {
	if cipherText == "" {
		return "", nil
	}
	if !strings.HasPrefix(cipherText, "v1:") {
		return "", errors.New("身份提供商凭据不是受支持的加密格式")
	}
	payload, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(cipherText, "v1:"))
	if err != nil {
		return "", errors.New("身份提供商凭据编码无效")
	}
	key, err := platformCredentialKey()
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(payload) < aead.NonceSize() {
		return "", errors.New("身份提供商凭据内容无效")
	}
	plainText, err := aead.Open(nil, payload[:aead.NonceSize()], payload[aead.NonceSize():], []byte("platform-identity-provider"))
	if err != nil {
		return "", errors.New("身份提供商凭据解密失败")
	}
	return string(plainText), nil
}

func scanIdentityProvider(row scanner) (platformIdentityProvider, string, error) {
	var item platformIdentityProvider
	var enabled, startTLS, insecureSkipTLS int
	var mapping sql.NullString
	var secret string
	var created, updated int64
	err := row.Scan(
		&item.ID, &item.Name, &item.Type, &enabled, &item.Endpoint, &item.Issuer, &item.ClientID, &secret,
		&item.BaseDN, &item.BindDN, &item.UsernameAttribute, &item.Scopes, &item.SSOMode,
		&item.RedirectURL, &item.AuthorizationEndpoint, &item.TokenEndpoint, &item.UserInfoEndpoint, &item.JWKSURI, &item.LogoutEndpoint,
		&item.UsernameClaim, &item.EmailClaim, &item.GroupsClaim, &item.EmailAttribute, &item.UserSearchFilter,
		&item.GroupBaseDN, &item.GroupSearchFilter, &item.GroupNameAttribute, &startTLS, &insecureSkipTLS, &created, &updated, &mapping,
	)
	if err != nil {
		return item, "", err
	}
	if mapping.Valid {
		if err := json.Unmarshal([]byte(mapping.String), &item.GroupMapping); err != nil {
			return item, "", err
		}
	}
	item.Enabled = enabled != 0
	item.StartTLS = startTLS != 0
	item.InsecureSkipTLS = insecureSkipTLS != 0
	item.SecretConfigured = secret != ""
	item.CreatedAt, item.UpdatedAt = millisTime(created), millisTime(updated)
	return item, secret, nil
}

const identityProviderColumns = `id,name,provider_type,enabled,endpoint,issuer,client_id,client_secret,base_dn,bind_dn,username_attribute,scopes,sso_mode,redirect_url,authorization_endpoint,token_endpoint,userinfo_endpoint,jwks_uri,logout_endpoint,username_claim,email_claim,groups_claim,email_attribute,user_search_filter,group_base_dn,group_search_filter,group_name_attribute,start_tls,insecure_skip_tls,created_at,updated_at,oidc_mapping`

func findIdentityProvider(ctx context.Context, id string) (platformIdentityProvider, string, error) {
	return scanIdentityProvider(platformDB.QueryRowContext(ctx, bindSQL(`SELECT `+identityProviderColumns+` FROM platform_identity_providers WHERE id=?`), id))
}

func platformIdentityProvidersAPI(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		rows, err := platformDB.QueryContext(r.Context(), `SELECT `+identityProviderColumns+` FROM platform_identity_providers ORDER BY name,id`)
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "身份提供商读取失败"})
			return
		}
		defer rows.Close()
		items := []platformIdentityProvider{}
		for rows.Next() {
			item, _, scanErr := scanIdentityProvider(rows)
			if scanErr != nil {
				respond(w, http.StatusInternalServerError, commandResult{Error: "身份提供商数据无效"})
				return
			}
			items = append(items, item)
		}
		respond(w, http.StatusOK, map[string]any{"items": items})
	case http.MethodPost, http.MethodPut:
		var input platformIdentityProviderInput
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&input); err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: "身份提供商参数无效"})
			return
		}
		normalized, err := normalizeIdentityProvider(input)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		mapping, _ := json.Marshal(normalized.GroupMapping)
		now := time.Now().UnixMilli()
		if r.Method == http.MethodPost {
			id := "idp-" + randomID()
			encryptedSecret, encryptionErr := encryptPlatformCredential(normalized.ClientSecret)
			if encryptionErr != nil {
				respond(w, http.StatusInternalServerError, commandResult{Error: "身份提供商凭据加密失败: " + encryptionErr.Error()})
				return
			}
			_, err = platformDB.ExecContext(r.Context(), bindSQL(`INSERT INTO platform_identity_providers (`+identityProviderColumns+`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
				id, normalized.Name, normalized.Type, boolInt(normalized.Enabled), normalized.Endpoint, normalized.Issuer, normalized.ClientID, encryptedSecret,
				normalized.BaseDN, normalized.BindDN, normalized.UsernameAttribute, normalized.Scopes, normalized.SSOMode,
				normalized.RedirectURL, normalized.AuthorizationEndpoint, normalized.TokenEndpoint, normalized.UserInfoEndpoint, normalized.JWKSURI, normalized.LogoutEndpoint,
				normalized.UsernameClaim, normalized.EmailClaim, normalized.GroupsClaim, normalized.EmailAttribute, normalized.UserSearchFilter,
				normalized.GroupBaseDN, normalized.GroupSearchFilter, normalized.GroupNameAttribute, boolInt(normalized.StartTLS), boolInt(normalized.InsecureSkipTLS), now, now, string(mapping),
			)
			if err == nil {
				respond(w, http.StatusCreated, map[string]any{"ok": true, "id": id})
				return
			}
		} else {
			id := strings.TrimSpace(r.URL.Query().Get("id"))
			_, existingSecret, findErr := findIdentityProvider(r.Context(), id)
			if findErr != nil {
				respond(w, http.StatusNotFound, commandResult{Error: "身份提供商不存在"})
				return
			}
			if normalized.ClientSecret == "" {
				normalized.ClientSecret = existingSecret
			} else {
				normalized.ClientSecret, err = encryptPlatformCredential(normalized.ClientSecret)
				if err != nil {
					respond(w, http.StatusInternalServerError, commandResult{Error: "身份提供商凭据加密失败: " + err.Error()})
					return
				}
			}
			_, err = platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_identity_providers SET name=?,provider_type=?,enabled=?,endpoint=?,issuer=?,client_id=?,client_secret=?,base_dn=?,bind_dn=?,username_attribute=?,scopes=?,sso_mode=?,redirect_url=?,authorization_endpoint=?,token_endpoint=?,userinfo_endpoint=?,jwks_uri=?,logout_endpoint=?,username_claim=?,email_claim=?,groups_claim=?,email_attribute=?,user_search_filter=?,group_base_dn=?,group_search_filter=?,group_name_attribute=?,start_tls=?,insecure_skip_tls=?,updated_at=?,oidc_mapping=? WHERE id=?`),
				normalized.Name, normalized.Type, boolInt(normalized.Enabled), normalized.Endpoint, normalized.Issuer, normalized.ClientID, normalized.ClientSecret,
				normalized.BaseDN, normalized.BindDN, normalized.UsernameAttribute, normalized.Scopes, normalized.SSOMode,
				normalized.RedirectURL, normalized.AuthorizationEndpoint, normalized.TokenEndpoint, normalized.UserInfoEndpoint, normalized.JWKSURI, normalized.LogoutEndpoint,
				normalized.UsernameClaim, normalized.EmailClaim, normalized.GroupsClaim, normalized.EmailAttribute, normalized.UserSearchFilter,
				normalized.GroupBaseDN, normalized.GroupSearchFilter, normalized.GroupNameAttribute, boolInt(normalized.StartTLS), boolInt(normalized.InsecureSkipTLS), now, string(mapping), id,
			)
			if err == nil {
				respond(w, http.StatusOK, map[string]any{"ok": true})
				return
			}
		}
		respond(w, http.StatusInternalServerError, commandResult{Error: "身份提供商保存失败"})
	case http.MethodDelete:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		result, err := platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_identity_providers WHERE id=?`), id)
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "身份提供商删除失败"})
			return
		}
		if affected, _ := result.RowsAffected(); affected == 0 {
			respond(w, http.StatusNotFound, commandResult{Error: "身份提供商不存在"})
			return
		}
		respond(w, http.StatusOK, map[string]any{"ok": true})
	default:
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
	}
}

func platformIdentityProviderTestAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	item, _, err := findIdentityProvider(r.Context(), id)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		respond(w, http.StatusInternalServerError, commandResult{Error: "身份提供商读取失败"})
		return
	}
	if errors.Is(err, sql.ErrNoRows) {
		respond(w, http.StatusNotFound, commandResult{Error: "身份提供商不存在"})
		return
	}
	if _, validationErr := normalizeIdentityProvider(platformIdentityProviderInput{
		Name: item.Name, Type: item.Type, Enabled: item.Enabled, Endpoint: item.Endpoint, Issuer: item.Issuer,
		ClientID: item.ClientID, RedirectURL: item.RedirectURL, AuthorizationEndpoint: item.AuthorizationEndpoint,
		TokenEndpoint: item.TokenEndpoint, UserInfoEndpoint: item.UserInfoEndpoint, JWKSURI: item.JWKSURI,
		LogoutEndpoint: item.LogoutEndpoint, Scopes: item.Scopes, UsernameClaim: item.UsernameClaim,
		EmailClaim: item.EmailClaim, GroupsClaim: item.GroupsClaim, BaseDN: item.BaseDN, BindDN: item.BindDN,
		UsernameAttribute: item.UsernameAttribute, EmailAttribute: item.EmailAttribute, UserSearchFilter: item.UserSearchFilter,
		GroupBaseDN: item.GroupBaseDN, GroupSearchFilter: item.GroupSearchFilter, GroupNameAttribute: item.GroupNameAttribute,
		StartTLS: item.StartTLS, InsecureSkipTLS: item.InsecureSkipTLS, SSOMode: item.SSOMode,
	}); validationErr != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "配置字段校验失败: " + validationErr.Error()})
		return
	}
	respond(w, http.StatusOK, map[string]any{
		"ok":        true,
		"supported": item.Type == "oidc",
		"status":    "configuration-validated",
		"provider":  item.Type,
		"message":   "配置字段校验通过，未验证远端登录",
	})
}
