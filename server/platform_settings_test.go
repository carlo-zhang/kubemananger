package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestIdentityProviderMigrationAddsProtocolFields(t *testing.T) {
	database, err := sql.Open("sqlite", "file:"+t.TempDir()+"/identity.db?_pragma=busy_timeout(10000)")
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	_, err = database.Exec(`CREATE TABLE platform_identity_providers (
		id VARCHAR(64) PRIMARY KEY,name VARCHAR(80) NOT NULL,provider_type VARCHAR(16) NOT NULL,enabled INTEGER NOT NULL,
		endpoint VARCHAR(2048) NOT NULL,issuer VARCHAR(2048) NOT NULL,client_id VARCHAR(256) NOT NULL,client_secret TEXT NOT NULL,
		base_dn VARCHAR(512) NOT NULL,bind_dn VARCHAR(512) NOT NULL,username_attribute VARCHAR(128) NOT NULL,scopes VARCHAR(512) NOT NULL,
		sso_mode VARCHAR(64) NOT NULL,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL
	)`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`INSERT INTO platform_identity_providers VALUES ('legacy','legacy','keycloak',0,'','https://id.example.com','client','','','','','openid','','1','1')`)
	if err != nil {
		t.Fatal(err)
	}
	previousDB, previousDialect := platformDB, platformDatabaseDialect
	platformDB, platformDatabaseDialect = database, "sqlite"
	t.Cleanup(func() { platformDB, platformDatabaseDialect = previousDB, previousDialect })
	if err = migratePlatformSettings(context.Background()); err != nil {
		t.Fatalf("migrate identity provider fields: %v", err)
	}
	rows, err := database.Query(`PRAGMA table_info(platform_identity_providers)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	columns := map[string]bool{}
	for rows.Next() {
		var index, notNull, primaryKey int
		var name, kind string
		var defaultValue any
		if err = rows.Scan(&index, &name, &kind, &notNull, &defaultValue, &primaryKey); err != nil {
			t.Fatal(err)
		}
		columns[name] = true
	}
	for _, name := range []string{"redirect_url", "authorization_endpoint", "token_endpoint", "userinfo_endpoint", "jwks_uri", "username_claim", "user_search_filter", "group_search_filter", "start_tls", "insecure_skip_tls"} {
		if !columns[name] {
			t.Fatalf("identity provider migration did not add %s", name)
		}
	}
	var providerType string
	if err = database.QueryRow(`SELECT provider_type FROM platform_identity_providers WHERE id='legacy'`).Scan(&providerType); err != nil || providerType != "oidc" {
		t.Fatalf("legacy provider was not migrated to OIDC: %q %v", providerType, err)
	}
	var gpuRulesJSON string
	if err = database.QueryRow(`SELECT gpu_label_rules FROM platform_branding_settings WHERE id=1`).Scan(&gpuRulesJSON); err != nil {
		t.Fatalf("GPU label rules column was not initialized: %v", err)
	}
	var gpuRules []gpuLabelRule
	if json.Unmarshal([]byte(gpuRulesJSON), &gpuRules) != nil || len(gpuRules) != 1 || gpuRules[0] != defaultGPULabelRules[0] {
		t.Fatalf("default GPU label rules were not migrated: %q", gpuRulesJSON)
	}
	if _, err = database.Exec(`UPDATE platform_branding_settings SET login_css=?,console_css=? WHERE id=1`, ".login-only { color: red; }", ".console-only { color: blue; }"); err != nil {
		t.Fatalf("new appearance columns were not migrated: %v", err)
	}
	branding := getPlatformBrandingSettings(context.Background())
	if branding.LoginCSS != ".login-only { color: red; }" || branding.ConsoleCSS != ".console-only { color: blue; }" {
		t.Fatalf("scoped CSS was not read back: %+v", branding)
	}
	branding.LoginCSS = ".login-only { color: green; }"
	branding.CustomCSS = ".legacy { display: block; }"
	payload, err := json.Marshal(branding)
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	platformBrandingAPI(response, httptest.NewRequest(http.MethodPut, "/api/platform-branding", strings.NewReader(string(payload))))
	if response.Code != http.StatusOK {
		t.Fatalf("scoped CSS save failed: %d %s", response.Code, response.Body.String())
	}
	if got := getPlatformBrandingSettings(context.Background()); got.LoginCSS != branding.LoginCSS || got.ConsoleCSS != branding.ConsoleCSS || got.CustomCSS != branding.CustomCSS {
		t.Fatalf("scoped CSS save did not round trip: %+v", got)
	}
}

func TestNormalizePlatformBranding(t *testing.T) {
	settings, err := normalizePlatformBranding(platformBrandingSettings{
		PlatformName: " Kube Manager ", PrimaryColor: "#22aaff",
		Logo: "data:image/png;base64,aGVsbG8=", LoginLogo: "data:image/svg+xml;base64,PHN2Zy8+", RegistrationInfo: " 沪ICP备示例号 ",
		GitHubLabel: " Platform Source ", GitHubURL: "https://github.com/example/platform", GitHubIcon: "data:image/svg+xml;base64,PHN2Zy8+",
		GPULabelKey: "gpu-mode", GPULabelValues: "nvidia-gpu:NVIDIA GPU",
		LoginCSS: "  .login { color: red; }  ", ConsoleCSS: "  .console { color: blue; }  ",
	})
	if err != nil {
		t.Fatalf("normalize branding: %v", err)
	}
	if settings.PlatformName != "Kube Manager" || settings.RegistrationInfo != "沪ICP备示例号" || settings.GitHubLabel != "Platform Source" {
		t.Fatalf("unexpected normalized branding: %+v", settings)
	}
	if settings.LoginCSS != ".login { color: red; }" || settings.ConsoleCSS != ".console { color: blue; }" {
		t.Fatalf("scoped CSS was not normalized: %+v", settings)
	}
	if _, err = normalizePlatformBranding(platformBrandingSettings{PlatformName: "valid", PrimaryColor: "#22aaff", LoginCSS: strings.Repeat("a", 65537)}); err == nil {
		t.Fatal("oversized login CSS was accepted")
	}
	if _, err = normalizePlatformBranding(platformBrandingSettings{PlatformName: "x", PrimaryColor: "blue"}); err == nil {
		t.Fatal("invalid branding was accepted")
	}
	if err = validateImageReference("javascript:alert(1)"); err == nil {
		t.Fatal("unsafe image reference was accepted")
	}
	if err = validateWebReference("javascript:alert(1)"); err == nil {
		t.Fatal("unsafe project URL was accepted")
	}
	if err = validateWebReference("https://user:password@example.com/private"); err == nil {
		t.Fatal("project URL containing credentials was accepted")
	}
	if _, err = normalizePlatformBranding(platformBrandingSettings{PlatformName: "valid", PrimaryColor: "#22aaff", GPULabelKey: "bad key"}); err == nil {
		t.Fatal("invalid GPU label key was accepted")
	}
}

func TestNormalizePlatformBrandingSupportsMultipleGPULabelRules(t *testing.T) {
	settings, err := normalizePlatformBranding(platformBrandingSettings{
		PlatformName: "kubemanager", PrimaryColor: "#22aaff", GitHubLabel: "kubemanager", GitHubURL: "https://github.com/carlo-zhang/kubemananger",
		GPULabelRules: []gpuLabelRule{
			{Type: "NVIDIA H100", LabelKey: "accelerator.example.com/family", LabelValue: "h100", ResourceKey: "nvidia.com/gpu"},
			{Type: "AMD MI300", LabelKey: "gpu.vendor", LabelValue: "amd", ResourceKey: "amd.com/gpu"},
		},
	})
	if err != nil {
		t.Fatalf("normalize multi-key GPU rules: %v", err)
	}
	if len(settings.GPULabelRules) != 2 || settings.GPULabelKey != "accelerator.example.com/family" || !strings.Contains(settings.GPULabelValues, "h100:NVIDIA H100") {
		t.Fatalf("GPU compatibility fields were not derived: %+v", settings)
	}
	settings.GPULabelRules = append(settings.GPULabelRules, settings.GPULabelRules[0])
	if _, err = normalizePlatformBranding(settings); err == nil {
		t.Fatal("duplicate GPU rule was accepted")
	}
}

func TestLegacyGPULabelRulesAcceptsEscapedNewlines(t *testing.T) {
	rules := legacyGPULabelRules("gpu-mode", `nvidia-gpu:NVIDIA GPU\namd-gpu:AMD GPU`)
	if len(rules) != 2 || rules[0].Type != "NVIDIA GPU" || rules[1].Type != "AMD GPU" {
		t.Fatalf("escaped legacy GPU mappings were not split: %+v", rules)
	}
	if !gpuLabelRulesNeedRepair([]gpuLabelRule{{Type: `NVIDIA GPU\namd-gpu:AMD GPU`, LabelKey: "gpu-mode", LabelValue: "nvidia-gpu"}}) {
		t.Fatal("malformed migrated GPU rule was not detected")
	}
}

func TestNormalizeIdentityProvider(t *testing.T) {
	ldap, err := normalizeIdentityProvider(platformIdentityProviderInput{Name: "Corp LDAP", Type: "LDAP", Endpoint: "ldaps://ldap.example.com:636", BaseDN: "dc=example,dc=com"})
	if err != nil || ldap.UsernameAttribute != "uid" || ldap.EmailAttribute != "mail" || ldap.UserSearchFilter != "(uid={0})" {
		t.Fatalf("normalize LDAP: %+v %v", ldap, err)
	}
	oidc, err := normalizeIdentityProvider(platformIdentityProviderInput{Name: "SSO", Type: "oidc", Issuer: "https://id.example.com", ClientID: "kubemanager", RedirectURL: "https://console.example.com/api/auth/identity/callback"})
	if err != nil || oidc.Type != "oidc" || oidc.Scopes != "openid profile email" || oidc.UsernameClaim != "preferred_username" {
		t.Fatalf("normalize OIDC: %+v %v", oidc, err)
	}
	if _, err = normalizeIdentityProvider(platformIdentityProviderInput{Name: "bad", Type: "oidc", Issuer: "http://id.example.com", ClientID: "client", RedirectURL: "https://console.example.com/api/auth/identity/callback"}); err == nil {
		t.Fatal("insecure identity issuer was accepted")
	}
	if _, err = normalizeIdentityProvider(platformIdentityProviderInput{Name: "legacy", Type: "keycloak"}); err == nil {
		t.Fatal("removed keycloak provider type was accepted")
	}
	if _, err = normalizeIdentityProvider(platformIdentityProviderInput{Name: "bad ldap", Type: "ldap", Endpoint: "ldaps://ldap.example.com:636", BaseDN: "dc=example,dc=com", StartTLS: true}); err == nil {
		t.Fatal("StartTLS with ldaps was accepted")
	}
	oauth, err := normalizeIdentityProvider(platformIdentityProviderInput{Name: "OAuth", Type: "oauth2", ClientID: "client", RedirectURL: "http://localhost:8080/api/auth/identity/callback", AuthorizationEndpoint: "https://id.example.com/authorize", TokenEndpoint: "https://id.example.com/token"})
	if err != nil || oauth.Scopes != "profile email" {
		t.Fatalf("normalize OAuth2: %+v %v", oauth, err)
	}
}

func TestIdentityProviderResponseDoesNotExposeSecret(t *testing.T) {
	encoded, err := json.Marshal(platformIdentityProvider{ID: "idp-1", Name: "OIDC", Type: "oidc", SecretConfigured: true})
	if err != nil {
		t.Fatal(err)
	}
	text := string(encoded)
	if strings.Contains(strings.ToLower(text), "clientsecret") || !strings.Contains(text, `"secretConfigured":true`) {
		t.Fatalf("unexpected identity provider response: %s", text)
	}
}

func TestIdentityProviderCredentialUsesAuthenticatedEncryption(t *testing.T) {
	t.Setenv("KUBEMANAGER_CREDENTIAL_KEY", "stable-test-key")
	first, err := encryptPlatformCredential("very-secret-value")
	if err != nil {
		t.Fatalf("encrypt credential: %v", err)
	}
	second, err := encryptPlatformCredential("very-secret-value")
	if err != nil {
		t.Fatalf("encrypt credential again: %v", err)
	}
	if first == "very-secret-value" || !strings.HasPrefix(first, "v1:") || first == second {
		t.Fatalf("credential encryption is not nonce-based: %q / %q", first, second)
	}
	plainText, err := decryptPlatformCredential(first)
	if err != nil || plainText != "very-secret-value" {
		t.Fatalf("decrypt credential: %q %v", plainText, err)
	}
	t.Setenv("KUBEMANAGER_CREDENTIAL_KEY", "wrong-key")
	if _, err = decryptPlatformCredential(first); err == nil {
		t.Fatal("credential decrypted with the wrong key")
	}
}

func TestBrandingInventoryIsPublicButWritesRequireAdmin(t *testing.T) {
	called := false
	handler := authMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		w.WriteHeader(http.StatusNoContent)
	}))
	request := httptest.NewRequest(http.MethodGet, "/api/platform-branding", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if !called || response.Code != http.StatusNoContent {
		t.Fatalf("public branding GET blocked: called=%t status=%d", called, response.Code)
	}
	if requiredRole(httptest.NewRequest(http.MethodPut, "/api/platform-branding", nil)) != 3 {
		t.Fatal("branding writes are not admin-only")
	}
	if requiredRole(httptest.NewRequest(http.MethodGet, "/api/platform-identity-providers", nil)) != 3 {
		t.Fatal("identity provider inventory is not admin-only")
	}
}

func TestExtendedSecurityDefaults(t *testing.T) {
	t.Setenv("KUBEMANAGER_MIN_PASSWORD_LENGTH", "16")
	t.Setenv("KUBEMANAGER_SESSION_HOURS", "24")
	t.Setenv("KUBEMANAGER_MAX_SESSIONS_PER_USER", "3")
	settings := defaultPlatformSecuritySettings()
	if settings.MinPasswordLength != 16 || settings.SessionHours != 24 || settings.MaxSessionsPerUser != 3 {
		t.Fatalf("extended security defaults were ignored: %+v", settings)
	}
}

func TestPlatformSettingsFrontendContract(t *testing.T) {
	index, err := os.ReadFile("../dist/index.html")
	if err != nil {
		t.Fatal(err)
	}
	script, err := os.ReadFile("../dist/platform-settings-v63.js")
	if err != nil {
		t.Fatal(err)
	}
	login, err := os.ReadFile("../dist/platform-users-v58.js")
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{"platform-settings-v63.js", `data-admin="clusters-admin"`, `data-admin="security"`, `data-admin="identity"`, `data-admin="branding"`} {
		if !strings.Contains(string(index), expected) {
			t.Fatalf("platform settings navigation is missing %q", expected)
		}
	}
	if !strings.Contains(string(script), "当前版本尚未启用这些协议的真实登录连接器") {
		t.Fatal("identity provider UI does not disclose the connector boundary")
	}
	for _, expected := range []string{"idpRedirectURL", "idpAuthorizationEndpoint", "idpTokenEndpoint", "idpUserSearchFilter", "idpGroupSearchFilter", "idpInsecureSkipTLS"} {
		if !strings.Contains(string(script), expected) {
			t.Fatalf("identity provider configuration is missing %q", expected)
		}
	}
	if strings.Contains(string(script), `<option value="keycloak">`) || strings.Contains(string(script), `<option value="cas">`) {
		t.Fatal("legacy keycloak or CAS provider type is still shown")
	}
	for _, expected := range []string{"brandingShowName", "brandingShowLogo", "brandingGitHubLabel", "brandingGitHubURL", "brandingGitHubIcon", "brandingShowGitHub"} {
		if !strings.Contains(string(script), expected) {
			t.Fatalf("branding customization is missing %q", expected)
		}
	}
	if !strings.Contains(string(login), `class="password-eye"`) || strings.Contains(string(login), `id="platformLoginPasswordToggle" type="button">显示`) {
		t.Fatal("login password visibility control is not an in-field eye button")
	}
}
