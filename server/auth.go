package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	mysql "github.com/go-sql-driver/mysql"
	_ "github.com/lib/pq"
	"golang.org/x/crypto/bcrypt"
	_ "modernc.org/sqlite"
)

const (
	platformSessionCookie = "kubemanager_session"
	maxAuthBody           = 64 << 10
)

var (
	platformDB              *sql.DB
	platformDatabaseDriver  string
	platformDatabaseDialect string
	platformDatabaseAccess  string
	platformDatabaseTLSMode string
	platformDatabaseStatus  atomic.Value
	platformUsername        = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{1,31}$`)
	dummyPasswordHash, _    = bcrypt.GenerateFromPassword([]byte("kubemanager-dummy-password"), bcrypt.DefaultCost)
)

func init() { platformDatabaseStatus.Store("disconnected") }

func databaseStatus() string {
	value, _ := platformDatabaseStatus.Load().(string)
	return value
}

func setDatabaseStatus(value string) { platformDatabaseStatus.Store(value) }

type authContextKey struct{}

type platformIdentity struct {
	ID                   string                 `json:"id"`
	Username             string                 `json:"username"`
	Source               string                 `json:"source"`
	DisplayName          string                 `json:"displayName"`
	Email                string                 `json:"email,omitempty"`
	Role                 string                 `json:"role"`
	RoleID               string                 `json:"roleId"`
	RoleName             string                 `json:"roleName,omitempty"`
	PlatformModules      []string               `json:"platformModules,omitempty"`
	Status               string                 `json:"status"`
	ExpiresAt            string                 `json:"expiresAt,omitempty"`
	CreatedAt            string                 `json:"createdAt,omitempty"`
	UpdatedAt            string                 `json:"updatedAt,omitempty"`
	Protected            bool                   `json:"protected,omitempty"`
	MustChangePassword   bool                   `json:"mustChangePassword,omitempty"`
	FailedLoginCount     int                    `json:"failedLoginCount,omitempty"`
	LockedUntil          string                 `json:"lockedUntil,omitempty"`
	TOTPEnabled          bool                   `json:"totpEnabled,omitempty"`
	TOTPRequired         bool                   `json:"totpRequired,omitempty"`
	LastLoginAt          string                 `json:"lastLoginAt,omitempty"`
	PasswordChangedAt    string                 `json:"passwordChangedAt,omitempty"`
	PasswordHash         string                 `json:"-"`
	TOTPSecret           string                 `json:"-"`
	NamespacePermissions []namespacePermission  `json:"namespacePermissions,omitempty"`
	Groups               []platformGroupSummary `json:"groups,omitempty"`
}

type platformUserInput struct {
	Username           string `json:"username"`
	DisplayName        string `json:"displayName"`
	Email              string `json:"email"`
	Password           string `json:"password"`
	Role               string `json:"role"`
	RoleID             string `json:"roleId"`
	Status             string `json:"status"`
	ExpiresAt          string `json:"expiresAt"`
	MustChangePassword bool   `json:"mustChangePassword"`
}

func initAuthStore() error {
	driver := strings.ToLower(strings.TrimSpace(os.Getenv("DATABASE_DRIVER")))
	dsn := strings.TrimSpace(os.Getenv("DATABASE_DSN"))
	if dsn == "" {
		dsn = strings.TrimSpace(os.Getenv("DATABASE_URL"))
	}
	if driver == "" {
		if dsn == "" {
			driver = "sqlite"
		} else {
			driver = "postgres"
		}
	}
	engine, sqlDriver, dialect, err := resolveDatabaseBackend(driver)
	if err != nil {
		return err
	}
	accessType, err := resolveDatabaseAccessType(os.Getenv("DATABASE_ACCESS_TYPE"))
	if err != nil {
		return err
	}
	if dsn == "" {
		if dialect != "sqlite" {
			return errors.New("DATABASE_DSN or DATABASE_URL is required")
		}
		dataDirectory := strings.TrimSpace(os.Getenv("KUBEMANAGER_DATA_DIR"))
		if dataDirectory == "" {
			dataDirectory = "/data"
		}
		if err = os.MkdirAll(dataDirectory, 0o700); err != nil {
			return fmt.Errorf("prepare embedded database directory: %w", err)
		}
		dsn = "file:" + strings.TrimRight(dataDirectory, "/") + "/kubemanager.db?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)"
	}
	tlsMode := strings.ToLower(strings.TrimSpace(os.Getenv("DATABASE_TLS_MODE")))
	if tlsMode == "" {
		tlsMode = "auto"
	}
	dsn, err = applyDatabaseTLSMode(dialect, dsn, tlsMode)
	if err != nil {
		return err
	}
	db, err := sql.Open(sqlDriver, dsn)
	if err != nil {
		return fmt.Errorf("open %s database: %w", driver, err)
	}
	if dialect == "sqlite" {
		db.SetMaxOpenConns(1)
		db.SetMaxIdleConns(1)
	} else {
		db.SetMaxOpenConns(12)
		db.SetMaxIdleConns(4)
	}
	db.SetConnMaxLifetime(30 * time.Minute)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err = db.PingContext(ctx); err != nil {
		db.Close()
		return fmt.Errorf("connect %s database: %w", driver, err)
	}
	platformDB, platformDatabaseDriver, platformDatabaseDialect = db, engine, dialect
	platformDatabaseAccess, platformDatabaseTLSMode = accessType, tlsMode
	setDatabaseStatus("connected")
	if err = migrateAuthStore(ctx); err != nil {
		db.Close()
		platformDB = nil
		setDatabaseStatus("migration-failed")
		return err
	}
	if err = syncBootstrapAdmin(ctx); err != nil {
		db.Close()
		platformDB = nil
		setDatabaseStatus("bootstrap-failed")
		return err
	}
	return nil
}

func resolveDatabaseAccessType(value string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "", "readwrite", "read-write", "rw":
		return "readwrite", nil
	default:
		return "", errors.New("DATABASE_ACCESS_TYPE must be readwrite; the identity store requires migrations and session writes")
	}
}

func applyDatabaseTLSMode(dialect, dsn, mode string) (string, error) {
	mode = strings.ToLower(strings.TrimSpace(mode))
	if mode == "" {
		mode = "auto"
	}
	if mode == "auto" {
		return dsn, nil
	}
	if mode != "disabled" && mode != "required" && mode != "verify-ca" && mode != "verify-full" {
		return "", errors.New("DATABASE_TLS_MODE must be auto, disabled, required, verify-ca or verify-full")
	}
	switch dialect {
	case "postgres":
		parsed, err := url.Parse(dsn)
		if err != nil || (parsed.Scheme != "postgres" && parsed.Scheme != "postgresql") || parsed.Host == "" {
			return "", errors.New("an explicit DATABASE_TLS_MODE for PostgreSQL requires a postgres:// or postgresql:// DATABASE_DSN")
		}
		sslMode := mode
		if mode == "disabled" {
			sslMode = "disable"
		} else if mode == "required" {
			sslMode = "require"
		}
		query := parsed.Query()
		query.Set("sslmode", sslMode)
		parsed.RawQuery = query.Encode()
		return parsed.String(), nil
	case "mysql":
		config, err := mysql.ParseDSN(dsn)
		if err != nil {
			return "", errors.New("invalid MySQL DATABASE_DSN")
		}
		if mode == "disabled" {
			config.TLSConfig = "false"
		} else {
			// go-sql-driver/mysql's built-in true profile validates both the
			// certificate chain and server name. It is therefore at least as
			// strict as required/verify-ca and matches verify-full semantics.
			config.TLSConfig = "true"
		}
		return config.FormatDSN(), nil
	default:
		return "", fmt.Errorf("DATABASE_TLS_MODE is not supported for SQL dialect %q", dialect)
	}
}

// resolveDatabaseBackend keeps the identity store portable without duplicating
// the query layer. Compatible engines use their native wire protocol and are
// still reported by their own name in the platform status page.
func resolveDatabaseBackend(driver string) (engine, sqlDriver, dialect string, err error) {
	switch strings.ToLower(strings.TrimSpace(driver)) {
	case "postgres", "postgresql":
		return "postgresql", "postgres", "postgres", nil
	case "cockroach", "cockroachdb":
		return "cockroachdb", "postgres", "postgres", nil
	case "yugabyte", "yugabytedb":
		return "yugabytedb", "postgres", "postgres", nil
	case "mysql":
		return "mysql", "mysql", "mysql", nil
	case "mariadb":
		return "mariadb", "mysql", "mysql", nil
	case "tidb":
		return "tidb", "mysql", "mysql", nil
	case "sqlite", "sqlite3":
		return "sqlite", "sqlite", "sqlite", nil
	default:
		return "", "", "", fmt.Errorf("unsupported DATABASE_DRIVER %q (supported: sqlite, postgres, cockroachdb, yugabytedb, mysql, mariadb, tidb)", driver)
	}
}

func migrateAuthStore(ctx context.Context) error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS platform_users (
			id VARCHAR(64) PRIMARY KEY,
			username VARCHAR(32) NOT NULL UNIQUE,
			display_name VARCHAR(64) NOT NULL,
			email VARCHAR(128) NOT NULL DEFAULT '',
			password_hash VARCHAR(128) NOT NULL,
			platform_role VARCHAR(16) NOT NULL,
			status VARCHAR(16) NOT NULL,
			expires_at BIGINT NULL,
			protected INTEGER NOT NULL DEFAULT 0,
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS platform_sessions (
			token_hash VARCHAR(64) PRIMARY KEY,
			user_id VARCHAR(64) NOT NULL,
			expires_at BIGINT NOT NULL,
			created_at BIGINT NOT NULL
		)`,
	}
	for _, statement := range statements {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("migrate auth database: %w", err)
		}
	}
	if err := migrateAuthSecurity(ctx); err != nil {
		return err
	}
	if err := migratePlatformRoles(ctx); err != nil {
		return err
	}
	if err := migratePlatformSettings(ctx); err != nil {
		return err
	}
	if err := migratePlatformPlugins(ctx); err != nil {
		return err
	}
	if err := migrateOIDC(ctx); err != nil {
		return err
	}
	return migratePlatformRBACTemplates(ctx)
}

func syncBootstrapAdmin(ctx context.Context) error {
	username := strings.ToLower(strings.TrimSpace(os.Getenv("KUBEMANAGER_ADMIN_USERNAME")))
	password := os.Getenv("KUBEMANAGER_ADMIN_PASSWORD")
	if username == "" || password == "" {
		return errors.New("KUBEMANAGER_ADMIN_USERNAME and KUBEMANAGER_ADMIN_PASSWORD are required")
	}
	if containsExampleCredentialPlaceholder(username) || containsExampleCredentialPlaceholder(password) {
		return errors.New("bootstrap admin credentials still contain an example placeholder (REPLACE_WITH or CHANGE_THIS); set real credentials before starting")
	}
	if !platformUsername.MatchString(username) {
		return errors.New("bootstrap admin username must contain 2-32 letters, numbers, dot, underscore or dash")
	}
	if !bootstrapPasswordAllowed(password) {
		return errors.New("bootstrap admin password must contain at least 12 characters")
	}
	if len([]byte(password)) > 72 {
		return errors.New("bootstrap admin password cannot exceed 72 UTF-8 bytes")
	}
	var id, existingHash string
	err := platformDB.QueryRowContext(ctx, bindSQL(`SELECT id, password_hash FROM platform_users WHERE protected=1 LIMIT 1`)).Scan(&id, &existingHash)
	now := time.Now().UnixMilli()
	if errors.Is(err, sql.ErrNoRows) {
		hash, hashErr := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
		if hashErr != nil {
			return hashErr
		}
		id = randomID()
		_, err = platformDB.ExecContext(ctx, bindSQL(`INSERT INTO platform_users (id,username,display_name,email,password_hash,platform_role,role_id,status,expires_at,protected,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`), id, username, "平台管理员", "", string(hash), "admin", "admin", "active", nil, 1, now, now)
		return err
	}
	if err != nil {
		return fmt.Errorf("read bootstrap admin: %w", err)
	}
	passwordChanged := bcrypt.CompareHashAndPassword([]byte(existingHash), []byte(password)) != nil
	if passwordChanged {
		hash, hashErr := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
		if hashErr != nil {
			return hashErr
		}
		existingHash = string(hash)
	}
	_, err = platformDB.ExecContext(ctx, bindSQL(`UPDATE platform_users SET username=?,display_name=?,password_hash=?,platform_role='admin',role_id='admin',status='active',expires_at=NULL,must_change_password=0,failed_login_count=0,locked_until=NULL,updated_at=? WHERE id=?`), username, "平台管理员", existingHash, now, id)
	if err == nil && passwordChanged {
		_, err = platformDB.ExecContext(ctx, bindSQL(`DELETE FROM platform_sessions WHERE user_id=?`), id)
	}
	return err
}

func bootstrapPasswordAllowed(password string) bool {
	return len([]byte(password)) >= 12 || strings.EqualFold(strings.TrimSpace(os.Getenv("KUBEMANAGER_ALLOW_WEAK_PASSWORDS")), "true")
}

func containsExampleCredentialPlaceholder(value string) bool {
	upper := strings.ToUpper(value)
	return strings.Contains(upper, "REPLACE_WITH") || strings.Contains(upper, "CHANGE_THIS")
}

func bindSQL(query string) string {
	if platformDatabaseDialect != "postgres" && platformDatabaseDriver != "postgres" {
		return query
	}
	var builder strings.Builder
	index := 1
	for _, character := range query {
		if character == '?' {
			builder.WriteString(fmt.Sprintf("$%d", index))
			index++
		} else {
			builder.WriteRune(character)
		}
	}
	return builder.String()
}

func registerAuth(mux *http.ServeMux) {
	mux.HandleFunc("/auth/oidc/", oidcLogin)
	mux.HandleFunc("/api/auth/login", authLogin)
	mux.HandleFunc("/api/auth/logout", authLogout)
	mux.HandleFunc("/api/auth/me", authMe)
	mux.HandleFunc("/api/auth/change-password", authChangePassword)
	mux.HandleFunc("/api/auth/totp/setup", authTOTPSetup)
	mux.HandleFunc("/api/auth/totp/confirm", authTOTPConfirm)
	mux.HandleFunc("/api/auth/totp/disable", authTOTPDisable)
	mux.HandleFunc("/api/platform-users", platformUsers)
	mux.HandleFunc("/api/platform-users/reset-password", platformUserSecurityAction)
	mux.HandleFunc("/api/platform-users/unlock", platformUserSecurityAction)
	mux.HandleFunc("/api/platform-users/reset-totp", platformUserSecurityAction)
	mux.HandleFunc("/api/platform-security", platformSecurityAPI)
	registerPlatformSettings(mux)
	registerPlatformRoles(mux)
	registerPlatformRBACTemplates(mux)
}

func authLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
		return
	}
	var input struct {
		Username string `json:"username"`
		Password string `json:"password"`
		TOTP     string `json:"totp"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody))
	if decoder.Decode(&input) != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "登录参数无效"})
		return
	}
	username := strings.ToLower(strings.TrimSpace(input.Username))
	// Opportunistic cleanup keeps the session table bounded without a
	// background goroutine or database-specific scheduler.
	platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_sessions WHERE expires_at<=?`), time.Now().UnixMilli())
	user, err := findPlatformIdentityByUsername(r.Context(), username)
	if err != nil {
		bcrypt.CompareHashAndPassword(dummyPasswordHash, []byte(input.Password))
		respond(w, http.StatusUnauthorized, commandResult{Error: "用户名或密码错误，或账号不可用"})
		return
	}
	resetExpiredPlatformLock(r.Context(), &user)
	passwordValid := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(input.Password)) == nil
	if user.Source != "local" || !passwordValid || !identityActive(user) {
		// Keep the original lock deadline stable. Extending it on every
		// unauthenticated attempt would let an attacker keep another user
		// locked indefinitely.
		if shouldRecordPlatformLoginFailure(user, passwordValid) {
			recordPlatformLoginFailure(r.Context(), user)
		}
		respond(w, http.StatusUnauthorized, commandResult{Error: "用户名或密码错误，或账号不可用"})
		return
	}
	if user.TOTPEnabled {
		if strings.TrimSpace(input.TOTP) == "" {
			respond(w, http.StatusUnauthorized, map[string]any{"ok": false, "requiresTOTP": true, "error": "请输入 Google Authenticator 动态验证码"})
			return
		}
		if !validTOTPCode(user.TOTPSecret, input.TOTP, time.Now()) {
			recordPlatformLoginFailure(r.Context(), user)
			respond(w, http.StatusUnauthorized, map[string]any{"ok": false, "requiresTOTP": true, "error": "用户名、密码或动态验证码错误"})
			return
		}
	}
	issuePlatformSession(w, r, user, time.Time{})
}
func issuePlatformSession(w http.ResponseWriter, r *http.Request, user platformIdentity, externalExpiry time.Time) {
	var err error
	recordPlatformLoginSuccess(r.Context(), user.ID)
	user.FailedLoginCount, user.LockedUntil = 0, ""
	user.LastLoginAt = time.Now().UTC().Format(time.RFC3339)
	tokenBytes := make([]byte, 32)
	if _, err = rand.Read(tokenBytes); err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: "会话创建失败"})
		return
	}
	token := base64.RawURLEncoding.EncodeToString(tokenBytes)
	hash := sha256.Sum256([]byte(token))
	security := getPlatformSecuritySettings(r.Context())
	user.TOTPRequired = security.ForceTOTP && !user.TOTPEnabled
	now, expires := time.Now(), time.Now().Add(time.Duration(security.SessionHours)*time.Hour)
	if !externalExpiry.IsZero() && externalExpiry.Before(expires) {
		expires = externalExpiry
		if !expires.After(now) {
			http.Redirect(w, r, "/?oidc=failed", 303)
			return
		}
	}
	if user.ExpiresAt != "" {
		if userExpiry, parseErr := time.Parse(time.RFC3339, user.ExpiresAt); parseErr == nil && userExpiry.Before(expires) {
			expires = userExpiry
		}
	}
	_, err = platformDB.ExecContext(r.Context(), bindSQL(`INSERT INTO platform_sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)`), hex.EncodeToString(hash[:]), user.ID, expires.UnixMilli(), now.UnixMilli())
	if err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: "会话保存失败"})
		return
	}
	enforcePlatformSessionLimit(r.Context(), user.ID, security.MaxSessionsPerUser)
	http.SetCookie(w, sessionCookie(r, token, expires))
	if !externalExpiry.IsZero() {
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}
	user.PasswordHash = ""
	respond(w, http.StatusOK, map[string]any{"ok": true, "user": user})
}

// enforcePlatformSessionLimit revokes only the oldest sessions after a new
// login. The current token is therefore retained while the policy takes
// effect immediately for existing users.
func enforcePlatformSessionLimit(ctx context.Context, userID string, maximum int) {
	if platformDB == nil || maximum < 1 {
		return
	}
	rows, err := platformDB.QueryContext(ctx, bindSQL(`SELECT token_hash FROM platform_sessions WHERE user_id=? ORDER BY created_at DESC`), userID)
	if err != nil {
		return
	}
	defer rows.Close()
	index := 0
	stale := make([]string, 0)
	for rows.Next() {
		var tokenHash string
		if rows.Scan(&tokenHash) != nil {
			return
		}
		if index >= maximum {
			stale = append(stale, tokenHash)
		}
		index++
	}
	for _, tokenHash := range stale {
		_, _ = platformDB.ExecContext(ctx, bindSQL(`DELETE FROM platform_sessions WHERE token_hash=?`), tokenHash)
	}
}

func shouldRecordPlatformLoginFailure(user platformIdentity, passwordValid bool) bool {
	return !userLocked(user) && (passwordValid || user.Status == "active")
}

func authLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
		return
	}
	if cookie, err := r.Cookie(platformSessionCookie); err == nil {
		hash := sha256.Sum256([]byte(cookie.Value))
		if platformDB != nil {
			platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_sessions WHERE token_hash=?`), hex.EncodeToString(hash[:]))
		}
	}
	expired := sessionCookie(r, "", time.Unix(1, 0))
	expired.MaxAge = -1
	http.SetCookie(w, expired)
	respond(w, http.StatusOK, map[string]any{"ok": true})
}

func authMe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
		return
	}
	user, err := authenticateRequest(r)
	if err != nil {
		respond(w, http.StatusUnauthorized, map[string]any{"authenticated": false, "error": "未登录"})
		return
	}
	user.PasswordHash = ""
	user.TOTPRequired = getPlatformSecuritySettings(r.Context()).ForceTOTP && !user.TOTPEnabled
	respond(w, http.StatusOK, map[string]any{"authenticated": true, "user": user})
}

func sessionCookie(r *http.Request, value string, expires time.Time) *http.Cookie {
	secure := r.TLS != nil || strings.EqualFold(os.Getenv("KUBEMANAGER_COOKIE_SECURE"), "true")
	return &http.Cookie{Name: platformSessionCookie, Value: value, Path: "/", HttpOnly: true, Secure: secure, SameSite: http.SameSiteStrictMode, Expires: expires, MaxAge: int(time.Until(expires).Seconds())}
}

func authMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		isProtected := strings.HasPrefix(path, "/api/") || strings.HasPrefix(path, "/forward/")
		if path == "/healthz" || path == "/api/auth/login" || path == "/api/auth/logout" || path == "/api/auth/me" || path == "/api/platform-branding" && r.Method == http.MethodGet || !isProtected {
			next.ServeHTTP(w, r)
			return
		}
		user, err := authenticateRequest(r)
		if err != nil {
			respond(w, http.StatusUnauthorized, commandResult{Error: "登录已过期，请重新登录"})
			return
		}
		if unsafeRequest(r) && !sameOriginRequest(r) {
			respond(w, http.StatusForbidden, commandResult{Error: "请求来源校验失败"})
			return
		}
		passwordChange := path == "/api/auth/change-password"
		securityPolicyRead := path == "/api/platform-security" && r.Method == http.MethodGet
		// Forward session URLs do not carry the selected cluster header. Their
		// handler authorizes against the cluster and owner stored in the session.
		if path != "/api/clusters" && !passwordChange && !securityPolicyRead && !strings.HasPrefix(path, "/forward/") && !clusterPermissionAllows(user, clusterIDFromRequest(r)) {
			respond(w, http.StatusForbidden, commandResult{Error: "当前用户未获得目标集群权限"})
			return
		}
		if requiredRole(r) > roleLevel(user.Role) {
			respond(w, http.StatusForbidden, commandResult{Error: "当前平台角色没有此操作权限"})
			return
		}
		if user.MustChangePassword && !passwordChange && !securityPolicyRead {
			respond(w, http.StatusForbidden, map[string]any{"ok": false, "mustChangePassword": true, "error": "首次登录必须先修改密码"})
			return
		}
		if getPlatformSecuritySettings(r.Context()).ForceTOTP && !user.TOTPEnabled && !passwordChange && !securityPolicyRead && path != "/api/auth/totp/setup" && path != "/api/auth/totp/confirm" {
			respond(w, http.StatusForbidden, map[string]any{"ok": false, "requiresTOTPSetup": true, "error": "管理员要求启用二次认证"})
			return
		}
		if pluginID := pluginForRequest(r); pluginID != "" {
			enabled, err := platformPluginEnabled(r.Context(), pluginID)
			if err != nil {
				respond(w, http.StatusServiceUnavailable, commandResult{Error: "无法读取插件状态"})
				return
			}
			if !enabled {
				respond(w, http.StatusServiceUnavailable, commandResult{Error: "此插件已停用"})
				return
			}
		}
		if needsRemoteCluster(r) && pluginForRequest(r) != "multi-cluster" {
			enabled, err := platformPluginEnabled(r.Context(), "multi-cluster")
			if err != nil || !enabled {
				respond(w, http.StatusServiceUnavailable, commandResult{Error: "多集群管理插件已停用"})
				return
			}
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), authContextKey{}, user)))
	})
}

func requiredRole(r *http.Request) int {
	path := r.URL.Path
	if strings.HasPrefix(path, "/api/auth/") {
		return 1
	}
	if path == "/api/platform-security" {
		if r.Method == http.MethodGet {
			return 1
		}
		return 3
	}
	if path == "/api/platform-branding" {
		if r.Method == http.MethodGet {
			return 1
		}
		return 3
	}
	if path == "/api/platform-plugins" {
		if r.Method == http.MethodGet {
			return 1
		}
		return 3
	}
	if strings.HasPrefix(path, "/api/platform-identity-providers") {
		return 3
	}
	if path == "/api/platform-user-permissions" {
		return 3
	}
	if path == "/api/platform-rbac-templates" || path == "/api/platform-rbac-bindings" {
		return 3
	}
	if path == "/api/platform-roles" || path == "/api/platform-role-modules" || path == "/api/platform-groups" {
		return 3
	}
	if path == "/api/platform-role-templates" {
		return 1
	}
	if strings.HasPrefix(path, "/api/audit") {
		return 3
	}
	if strings.HasPrefix(path, "/api/platform-users") {
		return 3
	}
	if strings.HasPrefix(path, "/api/clusters") {
		if !unsafeRequest(r) {
			return 1
		}
		return 3
	}
	if strings.HasPrefix(path, "/api/rbac") {
		if !unsafeRequest(r) || path == "/api/rbac/check" {
			return 1
		}
		return 3
	}
	if path == "/api/manifest-format" || path == "/api/validate" {
		return 1
	}
	if path == "/api/apply" {
		// Manifest authorization checks every document after the body is read.
		// A viewer may be granted a specific cluster RBAC verb independently of
		// their general platform role.
		return 1
	}
	if path == "/api/node" {
		return 3
	}
	if path == "/api/cluster-terminal" {
		return 3
	}
	if strings.HasPrefix(path, "/api/helm") && unsafeRequest(r) {
		return 3
	}
	namespace := r.URL.Query().Get("namespace")
	if isProtectedNamespace(namespace) {
		return 3
	}
	if path == "/api/terminal" || path == "/api/exec" || path == "/api/file" || path == "/api/files" {
		return 2
	}
	if path == "/api/resource" || path == "/api/yaml" {
		kind := r.URL.Query().Get("kind")
		if unsafeRequest(r) && clusterRBACResource(kind) != "" {
			return 1
		}
		if unsafeRequest(r) && isAdminOnlyResource(kind) {
			return 3
		}
		if isSecretResource(kind) {
			return resourceReadMinimumRole(kind, namespace, false)
		}
	}
	if path == "/api/custom" && isSecretResource(r.URL.Query().Get("resource")) {
		return resourceReadMinimumRole(r.URL.Query().Get("resource"), namespace, namespace == "all")
	}
	if !unsafeRequest(r) {
		return 1
	}
	return 2
}

func roleLevel(role string) int {
	switch role {
	case "admin":
		return 3
	case "editor":
		return 2
	case "viewer":
		return 1
	default:
		return 0
	}
}

func unsafeRequest(r *http.Request) bool {
	return r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions
}

func sameOriginRequest(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	parsed, err := url.Parse(origin)
	return err == nil && strings.EqualFold(parsed.Host, r.Host)
}

// invalidatePlatformUserSessions drops every active session for a user except
// the one attached to the current request. Keeping the current session avoids
// logging out the administrator who is editing their own account, while other
// sessions (and any changed role/password) still take effect immediately.
func invalidatePlatformUserSessions(r *http.Request, userID string) {
	currentHash := ""
	if cookie, err := r.Cookie(platformSessionCookie); err == nil && cookie.Value != "" {
		sum := sha256.Sum256([]byte(cookie.Value))
		currentHash = hex.EncodeToString(sum[:])
	}
	if currentHash == "" {
		platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_sessions WHERE user_id=?`), userID)
		return
	}
	platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_sessions WHERE user_id=? AND token_hash<>?`), userID, currentHash)
}

func authenticateRequest(r *http.Request) (platformIdentity, error) {
	if platformDB == nil {
		return platformIdentity{}, errors.New("auth store unavailable")
	}
	cookie, err := r.Cookie(platformSessionCookie)
	if err != nil || cookie.Value == "" {
		return platformIdentity{}, errors.New("session missing")
	}
	hash := sha256.Sum256([]byte(cookie.Value))
	now := time.Now().UnixMilli()
	query := `SELECT u.` + strings.ReplaceAll(platformIdentityColumns, ",", ",u.") + `
		FROM platform_sessions s JOIN platform_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`
	row := platformDB.QueryRowContext(r.Context(), bindSQL(query), hex.EncodeToString(hash[:]), now)
	user, err := scanPlatformIdentity(row)
	if err != nil || !identityActive(user) {
		return platformIdentity{}, errors.New("session invalid")
	}
	if err = attachNamespacePermissions(r.Context(), &user); err != nil {
		return platformIdentity{}, errors.New("permission store unavailable")
	}
	if user.Source == "oidc" && !oidcAllowed(r.Context(), user) {
		return platformIdentity{}, errors.New("external login inactive")
	}
	return user, nil
}

func identityActive(user platformIdentity) bool {
	if user.Status != "active" {
		return false
	}
	if userLocked(user) {
		return false
	}
	if user.ExpiresAt == "" {
		return true
	}
	expires, err := time.Parse(time.RFC3339, user.ExpiresAt)
	return err == nil && expires.After(time.Now())
}

type scanner interface{ Scan(...any) error }

func scanPlatformIdentity(row scanner) (platformIdentity, error) {
	var user platformIdentity
	var expires, lockedUntil, lastLoginAt, passwordChangedAt sql.NullInt64
	var protected, mustChange, totpEnabled int
	var created, updated int64
	err := row.Scan(&user.ID, &user.Username, &user.DisplayName, &user.Email, &user.PasswordHash, &user.Role, &user.Status, &expires, &protected, &created, &updated, &mustChange, &user.FailedLoginCount, &lockedUntil, &user.TOTPSecret, &totpEnabled, &lastLoginAt, &passwordChangedAt, &user.RoleID)
	if err != nil {
		return user, err
	}
	user.Protected = protected != 0
	user.Source = "local"
	if strings.HasPrefix(user.ID, "oidc-") {
		user.Source = "oidc"
	}
	user.MustChangePassword = mustChange != 0
	user.TOTPEnabled = totpEnabled != 0
	user.CreatedAt, user.UpdatedAt = millisTime(created), millisTime(updated)
	if expires.Valid {
		user.ExpiresAt = millisTime(expires.Int64)
	}
	user.LockedUntil = nullableMillis(lockedUntil)
	user.LastLoginAt = nullableMillis(lastLoginAt)
	user.PasswordChangedAt = nullableMillis(passwordChangedAt)
	return user, nil
}

func findPlatformIdentityByUsername(ctx context.Context, username string) (platformIdentity, error) {
	row := platformDB.QueryRowContext(ctx, bindSQL(`SELECT `+platformIdentityColumns+` FROM platform_users WHERE username=?`), username)
	user, err := scanPlatformIdentity(row)
	if err == nil {
		err = attachNamespacePermissions(ctx, &user)
	}
	return user, err
}

func platformUsers(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		rows, err := platformDB.QueryContext(r.Context(), `SELECT `+platformIdentityColumns+` FROM platform_users ORDER BY protected DESC,username`)
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "用户列表读取失败"})
			return
		}
		defer rows.Close()
		items := []platformIdentity{}
		for rows.Next() {
			item, scanErr := scanPlatformIdentity(rows)
			if scanErr != nil {
				respond(w, 500, commandResult{Error: "用户数据解析失败"})
				return
			}
			if scanErr = attachNamespacePermissions(r.Context(), &item); scanErr != nil {
				respond(w, 500, commandResult{Error: "用户授权读取失败"})
				return
			}
			item.PasswordHash = ""
			items = append(items, item)
		}
		respond(w, http.StatusOK, map[string]any{"items": items})
	case http.MethodPost:
		input, err := decodePlatformUserInput(w, r)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		role, err := resolvePlatformUserRole(r.Context(), input)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		input.Role, input.RoleID = role.BaseRole, role.ID
		user, hash, expires, err := normalizePlatformUser(input, true)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		now := time.Now().UnixMilli()
		user.ID = randomID()
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`INSERT INTO platform_users (id,username,display_name,email,password_hash,platform_role,role_id,status,expires_at,protected,created_at,updated_at,must_change_password,password_changed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`), user.ID, user.Username, user.DisplayName, user.Email, hash, user.Role, user.RoleID, user.Status, expires, 0, now, now, boolInt(input.MustChangePassword), now)
		if err != nil {
			respond(w, 409, commandResult{Error: "用户名已存在"})
			return
		}
		created, _ := findPlatformIdentityByUsername(r.Context(), user.Username)
		created.PasswordHash = ""
		respond(w, http.StatusCreated, map[string]any{"ok": true, "user": created})
	case http.MethodPut:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		current, err := findPlatformIdentityByID(r.Context(), id)
		if err != nil {
			respond(w, 404, commandResult{Error: "用户不存在"})
			return
		}
		if current.Protected {
			respond(w, 400, commandResult{Error: "默认管理员由环境变量管理，不能在页面修改"})
			return
		}
		input, err := decodePlatformUserInput(w, r)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		if current.Source == "oidc" {
			input.Password = ""
			input.MustChangePassword = false
		}
		input.Username = current.Username
		role, err := resolvePlatformUserRole(r.Context(), input)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		input.Role, input.RoleID = role.BaseRole, role.ID
		user, hash, expires, err := normalizePlatformUser(input, false)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		if hash == "" {
			hash = current.PasswordHash
		}
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_users SET display_name=?,email=?,password_hash=?,platform_role=?,role_id=?,status=?,expires_at=?,updated_at=? WHERE id=?`), user.DisplayName, user.Email, hash, user.Role, user.RoleID, user.Status, expires, time.Now().UnixMilli(), id)
		if err != nil {
			respond(w, 500, commandResult{Error: "用户更新失败"})
			return
		}
		// Role, password, status and expiry changes take effect immediately by
		// invalidating the target user's sessions. Keep the session making this
		// request, otherwise an admin editing their own account gets logged out
		// on the very next call (loadPlatformUsers -> 401 -> authrequired).
		invalidatePlatformUserSessions(r, id)
		respond(w, 200, map[string]any{"ok": true})
	case http.MethodDelete:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		current, err := findPlatformIdentityByID(r.Context(), id)
		if err != nil {
			respond(w, 404, commandResult{Error: "用户不存在"})
			return
		}
		if current.Protected {
			respond(w, 400, commandResult{Error: "默认管理员不能删除"})
			return
		}
		if err = removeAllPlatformRBACBindingsForUser(r.Context(), id); err != nil {
			respond(w, http.StatusBadGateway, commandResult{Error: "用户 Kubernetes 权限解绑失败，已取消删除：" + err.Error()})
			return
		}
		transaction, err := platformDB.BeginTx(r.Context(), nil)
		if err == nil {
			_, err = transaction.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_sessions WHERE user_id=?`), id)
		}
		if err == nil {
			_, err = transaction.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_namespace_permissions WHERE user_id=?`), id)
		}
		if err == nil {
			_, err = transaction.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_group_members WHERE user_id=?`), id)
		}
		if err == nil && current.Source == "oidc" {
			for _, q := range []string{`DELETE FROM oidc_members WHERE user_id=?`, `DELETE FROM oidc_challenges WHERE user_id=?`} {
				if _, err = transaction.ExecContext(r.Context(), bindSQL(q), id); err != nil {
					break
				}
			}
		}
		if err == nil {
			_, err = transaction.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_users WHERE id=?`), id)
		}
		if err != nil {
			if transaction != nil {
				transaction.Rollback()
			}
			respond(w, 500, commandResult{Error: "用户删除失败"})
			return
		}
		transaction.Commit()
		respond(w, 200, map[string]any{"ok": true})
	default:
		respond(w, 405, commandResult{Error: "不支持的请求方法"})
	}
}

func findPlatformIdentityByID(ctx context.Context, id string) (platformIdentity, error) {
	row := platformDB.QueryRowContext(ctx, bindSQL(`SELECT `+platformIdentityColumns+` FROM platform_users WHERE id=?`), id)
	user, err := scanPlatformIdentity(row)
	if err == nil {
		err = attachNamespacePermissions(ctx, &user)
	}
	return user, err
}

func decodePlatformUserInput(w http.ResponseWriter, r *http.Request) (platformUserInput, error) {
	var input platformUserInput
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		return input, errors.New("用户参数无效")
	}
	return input, nil
}

func normalizePlatformUser(input platformUserInput, passwordRequired bool) (platformIdentity, string, any, error) {
	username := strings.ToLower(strings.TrimSpace(input.Username))
	display := strings.TrimSpace(input.DisplayName)
	email := strings.TrimSpace(input.Email)
	role := strings.TrimSpace(input.Role)
	status := strings.TrimSpace(input.Status)
	if !platformUsername.MatchString(username) {
		return platformIdentity{}, "", nil, errors.New("用户名需为 2-32 位字母、数字、点、下划线或短横线")
	}
	if display == "" || len([]rune(display)) > 64 {
		return platformIdentity{}, "", nil, errors.New("显示名称不能为空且不能超过 64 个字符")
	}
	if email != "" && (!strings.Contains(email, "@") || len(email) > 128 || strings.ContainsAny(email, "\r\n")) {
		return platformIdentity{}, "", nil, errors.New("邮箱格式无效")
	}
	if roleLevel(role) == 0 {
		return platformIdentity{}, "", nil, errors.New("角色必须是 admin、editor 或 viewer")
	}
	if status == "" {
		status = "active"
	}
	if status != "active" && status != "disabled" {
		return platformIdentity{}, "", nil, errors.New("状态必须是 active 或 disabled")
	}
	passwordBytes := len([]byte(input.Password))
	passwordCharacters := len([]rune(input.Password))
	minimumPasswordLength := getPlatformSecuritySettings(context.Background()).MinPasswordLength
	if passwordRequired && passwordCharacters < minimumPasswordLength {
		return platformIdentity{}, "", nil, fmt.Errorf("密码至少需要 %d 个字符", minimumPasswordLength)
	}
	if passwordBytes > 72 {
		return platformIdentity{}, "", nil, errors.New("密码不能超过 72 个 UTF-8 字节")
	}
	hash := ""
	if input.Password != "" {
		if passwordCharacters < minimumPasswordLength {
			return platformIdentity{}, "", nil, fmt.Errorf("密码至少需要 %d 个字符", minimumPasswordLength)
		}
		encoded, err := bcrypt.GenerateFromPassword([]byte(input.Password), bcrypt.DefaultCost)
		if err != nil {
			return platformIdentity{}, "", nil, err
		}
		hash = string(encoded)
	}
	var expires any
	expiresText := strings.TrimSpace(input.ExpiresAt)
	if expiresText != "" {
		value, err := time.Parse(time.RFC3339, expiresText)
		if err != nil || !value.After(time.Now()) {
			return platformIdentity{}, "", nil, errors.New("临时用户到期时间必须是未来的 RFC3339 时间")
		}
		expires = value.UnixMilli()
	}
	roleID := strings.ToLower(strings.TrimSpace(input.RoleID))
	if roleID == "" {
		roleID = role
	}
	return platformIdentity{Username: username, DisplayName: display, Email: email, Role: role, RoleID: roleID, Status: status, ExpiresAt: expiresText}, hash, expires, nil
}

func randomID() string {
	value := make([]byte, 16)
	if _, err := rand.Read(value); err != nil {
		return fmt.Sprintf("u-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(value)
}
func millisTime(value int64) string {
	if value <= 0 {
		return ""
	}
	return time.UnixMilli(value).UTC().Format(time.RFC3339)
}

func healthz(w http.ResponseWriter, r *http.Request) {
	if platformDB == nil {
		respond(w, 503, map[string]any{"ok": false, "database": databaseStatus()})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := platformDB.PingContext(ctx); err != nil {
		setDatabaseStatus("unavailable")
		respond(w, 503, map[string]any{"ok": false, "database": "unavailable"})
		return
	}
	setDatabaseStatus("connected")
	respond(w, 200, map[string]any{"ok": true, "database": "connected"})
}
