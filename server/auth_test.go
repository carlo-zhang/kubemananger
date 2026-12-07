package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	mysql "github.com/go-sql-driver/mysql"
)

func TestBindSQLUsesPostgresPlaceholders(t *testing.T) {
	previous := platformDatabaseDriver
	previousDialect := platformDatabaseDialect
	defer func() { platformDatabaseDriver, platformDatabaseDialect = previous, previousDialect }()
	platformDatabaseDriver, platformDatabaseDialect = "postgresql", "postgres"
	if got := bindSQL("SELECT * FROM users WHERE id=? AND status=?"); got != "SELECT * FROM users WHERE id=$1 AND status=$2" {
		t.Fatalf("unexpected postgres query: %s", got)
	}
	platformDatabaseDriver, platformDatabaseDialect = "mariadb", "mysql"
	if got := bindSQL("SELECT * FROM users WHERE id=?"); got != "SELECT * FROM users WHERE id=?" {
		t.Fatalf("mysql placeholders changed: %s", got)
	}
}

func TestResolveDatabaseBackendCompatibility(t *testing.T) {
	tests := []struct {
		input, engine, sqlDriver, dialect string
	}{
		{"postgres", "postgresql", "postgres", "postgres"},
		{"postgresql", "postgresql", "postgres", "postgres"},
		{"  POSTGRESQL  ", "postgresql", "postgres", "postgres"},
		{"cockroach", "cockroachdb", "postgres", "postgres"},
		{"cockroachdb", "cockroachdb", "postgres", "postgres"},
		{"yugabyte", "yugabytedb", "postgres", "postgres"},
		{"yugabytedb", "yugabytedb", "postgres", "postgres"},
		{"mysql", "mysql", "mysql", "mysql"},
		{"mariadb", "mariadb", "mysql", "mysql"},
		{"tidb", "tidb", "mysql", "mysql"},
		{"sqlite", "sqlite", "sqlite", "sqlite"},
		{"sqlite3", "sqlite", "sqlite", "sqlite"},
	}
	for _, test := range tests {
		engine, sqlDriver, dialect, err := resolveDatabaseBackend(test.input)
		if err != nil {
			t.Fatalf("resolve %s: %v", test.input, err)
		}
		if engine != test.engine || sqlDriver != test.sqlDriver || dialect != test.dialect {
			t.Errorf("resolve %s = %s/%s/%s, want %s/%s/%s", test.input, engine, sqlDriver, dialect, test.engine, test.sqlDriver, test.dialect)
		}
	}
	if _, _, _, err := resolveDatabaseBackend("oracle"); err == nil {
		t.Fatal("unknown database driver was accepted")
	}
}

func TestEmbeddedSQLiteAuthStore(t *testing.T) {
	previousDB := platformDB
	previousDriver, previousDialect := platformDatabaseDriver, platformDatabaseDialect
	previousAccess, previousTLS := platformDatabaseAccess, platformDatabaseTLSMode
	t.Cleanup(func() {
		if platformDB != nil && platformDB != previousDB {
			_ = platformDB.Close()
		}
		platformDB = previousDB
		platformDatabaseDriver, platformDatabaseDialect = previousDriver, previousDialect
		platformDatabaseAccess, platformDatabaseTLSMode = previousAccess, previousTLS
	})
	t.Setenv("DATABASE_DRIVER", "sqlite")
	t.Setenv("DATABASE_DSN", "file:"+t.TempDir()+"/kubemanager.db?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)")
	t.Setenv("DATABASE_URL", "")
	t.Setenv("DATABASE_ACCESS_TYPE", "readwrite")
	t.Setenv("DATABASE_TLS_MODE", "auto")
	t.Setenv("KUBEMANAGER_ADMIN_USERNAME", "admin")
	t.Setenv("KUBEMANAGER_ADMIN_PASSWORD", "admin")
	t.Setenv("KUBEMANAGER_ALLOW_WEAK_PASSWORDS", "true")
	if err := initAuthStore(); err != nil {
		t.Fatalf("initialize embedded SQLite store: %v", err)
	}
	var username string
	if err := platformDB.QueryRow(`SELECT username FROM platform_users WHERE protected=1`).Scan(&username); err != nil {
		t.Fatalf("read bootstrap user: %v", err)
	}
	if username != "admin" || platformDatabaseDriver != "sqlite" || databaseStatus() != "connected" {
		t.Fatalf("unexpected embedded store state: user=%q driver=%q status=%q", username, platformDatabaseDriver, databaseStatus())
	}
	ctx := context.Background()
	if err := initNamespacePermissionStore(ctx); err != nil {
		t.Fatalf("migrate namespace permissions in SQLite: %v", err)
	}
	if err := initAuditStore(ctx); err != nil {
		t.Fatalf("migrate audit store in SQLite: %v", err)
	}
	if err := migrateHelmCatalog(ctx); err != nil {
		t.Fatalf("migrate Helm catalog in SQLite: %v", err)
	}
}

func TestDatabaseAccessType(t *testing.T) {
	for _, value := range []string{"", "readwrite", "read-write", "RW"} {
		if got, err := resolveDatabaseAccessType(value); err != nil || got != "readwrite" {
			t.Fatalf("access type %q = %q, %v", value, got, err)
		}
	}
	if _, err := resolveDatabaseAccessType("readonly"); err == nil {
		t.Fatal("readonly identity database was accepted")
	}
}

func TestApplyDatabaseTLSModePostgres(t *testing.T) {
	original := "postgres://user:password@db:5432/platform?application_name=kubemanager&sslmode=require"
	if got, err := applyDatabaseTLSMode("postgres", original, "auto"); err != nil || got != original {
		t.Fatalf("auto mode changed DSN: %q, %v", got, err)
	}
	for mode, want := range map[string]string{"disabled": "disable", "required": "require", "verify-ca": "verify-ca", "verify-full": "verify-full"} {
		got, err := applyDatabaseTLSMode("postgres", original, mode)
		if err != nil {
			t.Fatalf("mode %s: %v", mode, err)
		}
		parsed, err := url.Parse(got)
		if err != nil || parsed.Query().Get("sslmode") != want || parsed.Query().Get("application_name") != "kubemanager" {
			t.Fatalf("mode %s produced %q", mode, got)
		}
	}
	if _, err := applyDatabaseTLSMode("postgres", "host=db dbname=platform", "disabled"); err == nil {
		t.Fatal("explicit TLS mode accepted an ambiguous PostgreSQL keyword DSN")
	}
}

func TestApplyDatabaseTLSModeMySQLPreservesGhippoParameters(t *testing.T) {
	original := "ghippo:password@tcp(mysql.example:3306)/ghippo?charset=utf8mb4&multiStatements=true&parseTime=true"
	for mode, wantTLS := range map[string]string{"disabled": "false", "required": "true", "verify-ca": "true", "verify-full": "true"} {
		got, err := applyDatabaseTLSMode("mysql", original, mode)
		if err != nil {
			t.Fatalf("mode %s: %v", mode, err)
		}
		config, err := mysql.ParseDSN(got)
		if err != nil {
			t.Fatalf("parse formatted DSN: %v", err)
		}
		if config.TLSConfig != wantTLS || !config.MultiStatements || !config.ParseTime || config.Params["charset"] != "utf8mb4" {
			t.Fatalf("mode %s did not preserve options: %+v", mode, config)
		}
	}
	if got, err := applyDatabaseTLSMode("mysql", original, "auto"); err != nil || got != original {
		t.Fatalf("auto mode changed DSN: %q, %v", got, err)
	}
	if _, err := applyDatabaseTLSMode("mysql", original, "sometimes"); err == nil {
		t.Fatal("invalid TLS mode was accepted")
	}
}

func TestNormalizePlatformUserRolesAndExpiry(t *testing.T) {
	expires := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	user, hash, storedExpiry, err := normalizePlatformUser(platformUserInput{
		Username: "Deploy.Editor", DisplayName: "发布人员", Password: "a-secure-password", Role: "editor", Status: "active", ExpiresAt: expires,
	}, true)
	if err != nil {
		t.Fatalf("normalize user: %v", err)
	}
	if user.Username != "deploy.editor" || user.Role != "editor" || hash == "" || storedExpiry == nil {
		t.Fatalf("unexpected normalized user: %+v hash=%t expiry=%v", user, hash != "", storedExpiry)
	}
	if _, _, _, err = normalizePlatformUser(platformUserInput{Username: "viewer", DisplayName: "只读", Password: "short", Role: "viewer"}, true); err == nil {
		t.Fatal("expected short password to fail")
	}
	if _, _, _, err = normalizePlatformUser(platformUserInput{Username: "viewer", DisplayName: "只读", Password: "long-enough-password", Role: "owner"}, true); err == nil {
		t.Fatal("expected unknown role to fail")
	}
}

func TestExampleBootstrapCredentialsAreRejected(t *testing.T) {
	tests := []struct {
		value       string
		placeholder bool
	}{
		{value: "REPLACE_WITH_A_STRONG_PASSWORD", placeholder: true},
		{value: "change_this_admin", placeholder: true},
		{value: "real-admin-password-2026", placeholder: false},
	}
	for _, test := range tests {
		if got := containsExampleCredentialPlaceholder(test.value); got != test.placeholder {
			t.Errorf("%q: placeholder=%t want=%t", test.value, got, test.placeholder)
		}
	}
}

func TestBootstrapWeakPasswordRequiresExplicitFlag(t *testing.T) {
	t.Setenv("KUBEMANAGER_ALLOW_WEAK_PASSWORDS", "false")
	if bootstrapPasswordAllowed("admin") {
		t.Fatal("weak bootstrap password was accepted without opt-in")
	}
	t.Setenv("KUBEMANAGER_ALLOW_WEAK_PASSWORDS", "true")
	if !bootstrapPasswordAllowed("admin") {
		t.Fatal("local weak-password opt-in was ignored")
	}
	if err := validatePlatformPassword("admin"); err == nil {
		t.Fatal("weak-password opt-in leaked into ordinary platform password rules")
	}
}

func TestTOTPGenerationAndValidation(t *testing.T) {
	rfcCode, err := totpCodeAt("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", time.Unix(59, 0))
	if err != nil || rfcCode != "287082" {
		t.Fatalf("RFC 6238 vector mismatch: %q %v", rfcCode, err)
	}
	secret := "JBSWY3DPEHPK3PXP"
	now := time.Unix(1700000000, 0)
	code, err := totpCodeAt(secret, now)
	if err != nil || len(code) != 6 {
		t.Fatalf("generate TOTP: %q %v", code, err)
	}
	if !validTOTPCode(secret, code, now) {
		t.Fatal("current TOTP code was rejected")
	}
	if !validTOTPCode(secret, code, now.Add(30*time.Second)) {
		t.Fatal("allowed one-step clock skew was rejected")
	}
	if validTOTPCode(secret, "000000", now) && code != "000000" {
		t.Fatal("incorrect TOTP code was accepted")
	}
}

func TestPlatformSecurityDefaultsFromEnvironment(t *testing.T) {
	t.Setenv("KUBEMANAGER_MAX_LOGIN_FAILURES", "7")
	t.Setenv("KUBEMANAGER_LOGIN_LOCKOUT_MINUTES", "25")
	settings := defaultPlatformSecuritySettings()
	if settings.MaxLoginFailures != 7 || settings.LockoutMinutes != 25 {
		t.Fatalf("unexpected settings: %+v", settings)
	}
	t.Setenv("KUBEMANAGER_MAX_LOGIN_FAILURES", "1")
	if settings = defaultPlatformSecuritySettings(); settings.MaxLoginFailures != 5 {
		t.Fatalf("out-of-range setting did not use safe default: %+v", settings)
	}
}

func TestLockedAccountFailureDoesNotExtendLockout(t *testing.T) {
	locked := platformIdentity{Status: "active", LockedUntil: time.Now().Add(time.Hour).UTC().Format(time.RFC3339)}
	if shouldRecordPlatformLoginFailure(locked, false) {
		t.Fatal("locked account failure would extend the existing lock deadline")
	}
	active := platformIdentity{Status: "active"}
	if !shouldRecordPlatformLoginFailure(active, false) {
		t.Fatal("ordinary active account failure was not counted")
	}
}

func TestTOTPSetupCannotReplaceEnabledBinding(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/api/auth/totp/setup", nil)
	request = request.WithContext(context.WithValue(request.Context(), authContextKey{}, platformIdentity{ID: "u-1", TOTPEnabled: true}))
	response := httptest.NewRecorder()
	authTOTPSetup(response, request)
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "已启用") {
		t.Fatalf("enabled TOTP binding was replaceable: %d %s", response.Code, response.Body.String())
	}
}

func TestRoleRequirementsProtectWritesWithoutBlockingInventory(t *testing.T) {
	tests := []struct {
		method, target string
		want           int
	}{
		{http.MethodGet, "/api/clusters", 1},
		{http.MethodPost, "/api/clusters", 3},
		{http.MethodGet, "/api/rbac", 1},
		{http.MethodPost, "/api/rbac/check", 1},
		{http.MethodPost, "/api/rbac", 3},
		{http.MethodPost, "/api/manifest-format", 1},
		{http.MethodPost, "/api/validate", 1},
		{http.MethodGet, "/api/rbac/capabilities", 1},
		{http.MethodDelete, "/api/resource?kind=clusterroles&name=sample", 1},
		{http.MethodDelete, "/api/resource?kind=roles&name=sample&namespace=default", 3},
		{http.MethodGet, "/api/file", 2},
		{http.MethodGet, "/api/resource?kind=secret", 2},
		{http.MethodGet, "/api/summary", 1},
		{http.MethodPost, "/api/apply", 1},
		{http.MethodGet, "/api/platform-users", 3},
	}
	for _, test := range tests {
		request := httptest.NewRequest(test.method, test.target, nil)
		if got := requiredRole(request); got != test.want {
			t.Errorf("%s %s: required role %d, want %d", test.method, test.target, got, test.want)
		}
	}
}

func TestForwardProxyRequiresAuthentication(t *testing.T) {
	previous := platformDB
	platformDB = nil
	defer func() { platformDB = previous }()
	handler := authMiddleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/forward/example/", nil))
	if response.Code != http.StatusUnauthorized || !strings.Contains(response.Body.String(), "重新登录") {
		t.Fatalf("forward proxy was not protected: %d %s", response.Code, response.Body.String())
	}
}

func TestSameOriginValidation(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "http://kubemanager.local/api/apply", nil)
	request.Host = "kubemanager.local"
	request.Header.Set("Origin", "http://kubemanager.local")
	if !sameOriginRequest(request) {
		t.Fatal("same-origin request rejected")
	}
	request.Header.Set("Origin", "https://attacker.example")
	if sameOriginRequest(request) {
		t.Fatal("cross-origin request accepted")
	}
}
