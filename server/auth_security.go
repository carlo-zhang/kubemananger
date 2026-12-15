package main

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"database/sql"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

const platformIdentityColumns = `id,username,display_name,email,password_hash,platform_role,status,expires_at,protected,created_at,updated_at,must_change_password,failed_login_count,locked_until,totp_secret,totp_enabled,last_login_at,password_changed_at,role_id`

type platformSecuritySettings struct {
	MinPasswordLength  int    `json:"minPasswordLength"`
	SessionHours       int    `json:"sessionHours"`
	MaxSessionsPerUser int    `json:"maxSessionsPerUser"`
	MaxLoginFailures   int    `json:"maxLoginFailures"`
	LockoutMinutes     int    `json:"lockoutMinutes"`
	RequireUppercase   bool   `json:"requireUppercase"`
	RequireLowercase   bool   `json:"requireLowercase"`
	RequireNumber      bool   `json:"requireNumber"`
	RequireSpecial     bool   `json:"requireSpecial"`
	ForceTOTP          bool   `json:"forceTOTP"`
	UpdatedAt          string `json:"updatedAt,omitempty"`
}

func migrateAuthSecurity(ctx context.Context) error {
	columns := []string{
		`ALTER TABLE platform_users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE platform_users ADD COLUMN failed_login_count INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE platform_users ADD COLUMN locked_until BIGINT NULL`,
		`ALTER TABLE platform_users ADD COLUMN totp_secret VARCHAR(128) NOT NULL DEFAULT ''`,
		`ALTER TABLE platform_users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE platform_users ADD COLUMN last_login_at BIGINT NULL`,
		`ALTER TABLE platform_users ADD COLUMN password_changed_at BIGINT NULL`,
	}
	for _, statement := range columns {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil && !duplicateColumnError(err) {
			return fmt.Errorf("migrate platform user security: %w", err)
		}
	}
	if _, err := platformDB.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS platform_security_settings (
		id INTEGER PRIMARY KEY,
		min_password_length INTEGER NOT NULL DEFAULT 12,
		session_hours INTEGER NOT NULL DEFAULT 12,
		max_sessions_per_user INTEGER NOT NULL DEFAULT 5,
		max_login_failures INTEGER NOT NULL,
		lockout_minutes INTEGER NOT NULL,
		require_uppercase INTEGER NOT NULL DEFAULT 0,
		require_lowercase INTEGER NOT NULL DEFAULT 0,
		require_number INTEGER NOT NULL DEFAULT 0,
		require_special INTEGER NOT NULL DEFAULT 0,
		force_totp INTEGER NOT NULL DEFAULT 0,
		updated_at BIGINT NOT NULL
	)`); err != nil {
		return fmt.Errorf("migrate platform security settings: %w", err)
	}
	securityColumns := []string{
		`ALTER TABLE platform_security_settings ADD COLUMN min_password_length INTEGER NOT NULL DEFAULT 12`,
		`ALTER TABLE platform_security_settings ADD COLUMN session_hours INTEGER NOT NULL DEFAULT 12`,
		`ALTER TABLE platform_security_settings ADD COLUMN max_sessions_per_user INTEGER NOT NULL DEFAULT 5`,
		`ALTER TABLE platform_security_settings ADD COLUMN require_uppercase INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE platform_security_settings ADD COLUMN require_lowercase INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE platform_security_settings ADD COLUMN require_number INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE platform_security_settings ADD COLUMN require_special INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE platform_security_settings ADD COLUMN force_totp INTEGER NOT NULL DEFAULT 0`,
	}
	for _, statement := range securityColumns {
		if _, err := platformDB.ExecContext(ctx, statement); err != nil && !duplicateColumnError(err) {
			return fmt.Errorf("migrate platform security settings: %w", err)
		}
	}
	var count int
	if err := platformDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM platform_security_settings WHERE id=1`).Scan(&count); err != nil {
		return fmt.Errorf("read platform security settings: %w", err)
	}
	if count == 0 {
		settings := defaultPlatformSecuritySettings()
		if _, err := platformDB.ExecContext(ctx, bindSQL(`INSERT INTO platform_security_settings (id,min_password_length,session_hours,max_sessions_per_user,max_login_failures,lockout_minutes,require_uppercase,require_lowercase,require_number,require_special,force_totp,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`), 1, settings.MinPasswordLength, settings.SessionHours, settings.MaxSessionsPerUser, settings.MaxLoginFailures, settings.LockoutMinutes, boolInt(settings.RequireUppercase), boolInt(settings.RequireLowercase), boolInt(settings.RequireNumber), boolInt(settings.RequireSpecial), boolInt(settings.ForceTOTP), time.Now().UnixMilli()); err != nil {
			return fmt.Errorf("initialize platform security settings: %w", err)
		}
	}
	return nil
}

func duplicateColumnError(err error) bool {
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "duplicate column") || strings.Contains(text, "already exists") || strings.Contains(text, "column") && strings.Contains(text, "exists")
}

func envInt(name string, fallback, minimum, maximum int) int {
	value, err := strconv.Atoi(strings.TrimSpace(os.Getenv(name)))
	if err != nil || value < minimum || value > maximum {
		return fallback
	}
	return value
}

func defaultPlatformSecuritySettings() platformSecuritySettings {
	return platformSecuritySettings{
		MinPasswordLength:  envInt("KUBEMANAGER_MIN_PASSWORD_LENGTH", 12, 8, 72),
		SessionHours:       envInt("KUBEMANAGER_SESSION_HOURS", 12, 1, 720),
		MaxSessionsPerUser: envInt("KUBEMANAGER_MAX_SESSIONS_PER_USER", 5, 1, 50),
		MaxLoginFailures:   envInt("KUBEMANAGER_MAX_LOGIN_FAILURES", 5, 3, 20),
		LockoutMinutes:     envInt("KUBEMANAGER_LOGIN_LOCKOUT_MINUTES", 15, 1, 1440),
	}
}

func getPlatformSecuritySettings(ctx context.Context) platformSecuritySettings {
	settings := defaultPlatformSecuritySettings()
	var updated int64
	var uppercase, lowercase, number, special, forceTOTP int
	if platformDB != nil {
		_ = platformDB.QueryRowContext(ctx, `SELECT min_password_length,session_hours,max_sessions_per_user,max_login_failures,lockout_minutes,require_uppercase,require_lowercase,require_number,require_special,force_totp,updated_at FROM platform_security_settings WHERE id=1`).Scan(&settings.MinPasswordLength, &settings.SessionHours, &settings.MaxSessionsPerUser, &settings.MaxLoginFailures, &settings.LockoutMinutes, &uppercase, &lowercase, &number, &special, &forceTOTP, &updated)
	}
	settings.RequireUppercase, settings.RequireLowercase = uppercase != 0, lowercase != 0
	settings.RequireNumber, settings.RequireSpecial, settings.ForceTOTP = number != 0, special != 0, forceTOTP != 0
	settings.UpdatedAt = millisTime(updated)
	return settings
}

func platformSecurityAPI(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		respond(w, http.StatusOK, getPlatformSecuritySettings(r.Context()))
	case http.MethodPut:
		var input platformSecuritySettings
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&input) != nil || input.MinPasswordLength < 8 || input.MinPasswordLength > 72 || input.SessionHours < 1 || input.SessionHours > 720 || input.MaxSessionsPerUser < 1 || input.MaxSessionsPerUser > 50 || input.MaxLoginFailures < 3 || input.MaxLoginFailures > 20 || input.LockoutMinutes < 1 || input.LockoutMinutes > 1440 {
			respond(w, http.StatusBadRequest, commandResult{Error: "密码长度需为 8-72，会话时长需为 1-720 小时，单用户会话数需为 1-50，失败次数需为 3-20，锁定时间需为 1-1440 分钟"})
			return
		}
		now := time.Now().UnixMilli()
		result, err := platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_security_settings SET min_password_length=?,session_hours=?,max_sessions_per_user=?,max_login_failures=?,lockout_minutes=?,require_uppercase=?,require_lowercase=?,require_number=?,require_special=?,force_totp=?,updated_at=? WHERE id=1`), input.MinPasswordLength, input.SessionHours, input.MaxSessionsPerUser, input.MaxLoginFailures, input.LockoutMinutes, boolInt(input.RequireUppercase), boolInt(input.RequireLowercase), boolInt(input.RequireNumber), boolInt(input.RequireSpecial), boolInt(input.ForceTOTP), now)
		if err == nil {
			if affected, _ := result.RowsAffected(); affected == 0 {
				_, err = platformDB.ExecContext(r.Context(), bindSQL(`INSERT INTO platform_security_settings (id,min_password_length,session_hours,max_sessions_per_user,max_login_failures,lockout_minutes,require_uppercase,require_lowercase,require_number,require_special,force_totp,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`), 1, input.MinPasswordLength, input.SessionHours, input.MaxSessionsPerUser, input.MaxLoginFailures, input.LockoutMinutes, boolInt(input.RequireUppercase), boolInt(input.RequireLowercase), boolInt(input.RequireNumber), boolInt(input.RequireSpecial), boolInt(input.ForceTOTP), now)
			}
		}
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "安全配置保存失败"})
			return
		}
		respond(w, http.StatusOK, map[string]any{"ok": true})
	default:
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
	}
}

func userLocked(user platformIdentity) bool {
	if user.LockedUntil == "" {
		return false
	}
	lockedUntil, err := time.Parse(time.RFC3339, user.LockedUntil)
	return err == nil && lockedUntil.After(time.Now())
}

func recordPlatformLoginFailure(ctx context.Context, user platformIdentity) {
	settings := getPlatformSecuritySettings(ctx)
	_, _ = platformDB.ExecContext(ctx, bindSQL(`UPDATE platform_users SET failed_login_count=failed_login_count+1,updated_at=? WHERE id=?`), time.Now().UnixMilli(), user.ID)
	var count int
	_ = platformDB.QueryRowContext(ctx, bindSQL(`SELECT failed_login_count FROM platform_users WHERE id=?`), user.ID).Scan(&count)
	if count >= settings.MaxLoginFailures {
		lockedUntil := time.Now().Add(time.Duration(settings.LockoutMinutes) * time.Minute).UnixMilli()
		_, _ = platformDB.ExecContext(ctx, bindSQL(`UPDATE platform_users SET locked_until=?,updated_at=? WHERE id=?`), lockedUntil, time.Now().UnixMilli(), user.ID)
		_, _ = platformDB.ExecContext(ctx, bindSQL(`DELETE FROM platform_sessions WHERE user_id=?`), user.ID)
	}
}

func recordPlatformLoginSuccess(ctx context.Context, userID string) {
	_, _ = platformDB.ExecContext(ctx, bindSQL(`UPDATE platform_users SET failed_login_count=0,locked_until=NULL,last_login_at=?,updated_at=? WHERE id=?`), time.Now().UnixMilli(), time.Now().UnixMilli(), userID)
}

func resetExpiredPlatformLock(ctx context.Context, user *platformIdentity) {
	if user.LockedUntil == "" || userLocked(*user) {
		return
	}
	user.LockedUntil = ""
	user.FailedLoginCount = 0
	_, _ = platformDB.ExecContext(ctx, bindSQL(`UPDATE platform_users SET failed_login_count=0,locked_until=NULL,updated_at=? WHERE id=?`), time.Now().UnixMilli(), user.ID)
}

func validatePlatformPassword(password string) error {
	settings := getPlatformSecuritySettings(context.Background())
	minimum := settings.MinPasswordLength
	if len([]rune(password)) < minimum {
		return fmt.Errorf("密码至少需要 %d 个字符", minimum)
	}
	if len([]byte(password)) > 72 {
		return errors.New("密码不能超过 72 个 UTF-8 字节")
	}
	if settings.RequireUppercase && !strings.ContainsAny(password, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
		return errors.New("密码必须包含大写字母")
	}
	if settings.RequireLowercase && !strings.ContainsAny(password, "abcdefghijklmnopqrstuvwxyz") {
		return errors.New("密码必须包含小写字母")
	}
	if settings.RequireNumber && !strings.ContainsAny(password, "0123456789") {
		return errors.New("密码必须包含数字")
	}
	if settings.RequireSpecial && !strings.ContainsAny(password, "!@#$%^&*()_+-=[]{}|;:,.<>?/~`") {
		return errors.New("密码必须包含特殊字符")
	}
	return nil
}

func authChangePassword(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
		return
	}
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	if identity.Source == "oidc" {
		http.Error(w, "请在身份提供商修改密码", 403)
		return
	}
	var input struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "请求格式无效"})
		return
	}
	// A valid login session already proved ownership when the administrator
	// requires an initial password change. Ordinary changes still verify the
	// current password before accepting a new one.
	if !identity.MustChangePassword && bcrypt.CompareHashAndPassword([]byte(identity.PasswordHash), []byte(input.CurrentPassword)) != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "当前密码错误"})
		return
	}
	if err := validatePlatformPassword(input.NewPassword); err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	if bcrypt.CompareHashAndPassword([]byte(identity.PasswordHash), []byte(input.NewPassword)) == nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "新密码不能与当前密码相同"})
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(input.NewPassword), bcrypt.DefaultCost)
	if err == nil {
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_users SET password_hash=?,must_change_password=0,failed_login_count=0,locked_until=NULL,password_changed_at=?,updated_at=? WHERE id=?`), string(hash), time.Now().UnixMilli(), time.Now().UnixMilli(), identity.ID)
	}
	if err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: "密码更新失败"})
		return
	}
	_, _ = platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_sessions WHERE user_id=?`), identity.ID)
	expired := sessionCookie(r, "", time.Unix(1, 0))
	expired.MaxAge = -1
	http.SetCookie(w, expired)
	respond(w, http.StatusOK, map[string]any{"ok": true, "reauthenticate": true})
}

func generateTOTPSecret() (string, error) {
	value := make([]byte, 20)
	if _, err := rand.Read(value); err != nil {
		return "", err
	}
	return base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(value), nil
}

func totpCodeAt(secret string, value time.Time) (string, error) {
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.ToUpper(strings.TrimSpace(secret)))
	if err != nil || len(key) == 0 {
		return "", errors.New("invalid TOTP secret")
	}
	counter := uint64(value.Unix() / 30)
	message := make([]byte, 8)
	binary.BigEndian.PutUint64(message, counter)
	mac := hmac.New(sha1.New, key)
	_, _ = mac.Write(message)
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	binaryCode := (uint32(sum[offset])&0x7f)<<24 | uint32(sum[offset+1])<<16 | uint32(sum[offset+2])<<8 | uint32(sum[offset+3])
	return fmt.Sprintf("%06d", binaryCode%1000000), nil
}

func validTOTPCode(secret, code string, now time.Time) bool {
	code = strings.TrimSpace(code)
	if len(code) != 6 {
		return false
	}
	for offset := -1; offset <= 1; offset++ {
		expected, err := totpCodeAt(secret, now.Add(time.Duration(offset)*30*time.Second))
		if err == nil && hmac.Equal([]byte(expected), []byte(code)) {
			return true
		}
	}
	return false
}

func authTOTPSetup(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
		return
	}
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	if identity.MustChangePassword {
		respond(w, http.StatusConflict, commandResult{Error: "请先修改初始密码"})
		return
	}
	if identity.TOTPEnabled {
		respond(w, http.StatusConflict, commandResult{Error: "二次认证已启用，请先使用当前密码和动态验证码关闭后再重新绑定"})
		return
	}
	secret, err := generateTOTPSecret()
	if err == nil {
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_users SET totp_secret=?,totp_enabled=0,updated_at=? WHERE id=?`), secret, time.Now().UnixMilli(), identity.ID)
	}
	if err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: "验证器配置创建失败"})
		return
	}
	issuer := "kubemanager"
	label := issuer + ":" + identity.Username
	uri := "otpauth://totp/" + url.PathEscape(label) + "?secret=" + url.QueryEscape(secret) + "&issuer=" + url.QueryEscape(issuer) + "&algorithm=SHA1&digits=6&period=30"
	respond(w, http.StatusOK, map[string]any{"ok": true, "secret": secret, "uri": uri})
}

func authTOTPConfirm(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
		return
	}
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	var input struct {
		Code string `json:"code"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody)).Decode(&input) != nil || identity.TOTPSecret == "" || !validTOTPCode(identity.TOTPSecret, input.Code, time.Now()) {
		respond(w, http.StatusBadRequest, commandResult{Error: "动态验证码无效"})
		return
	}
	if _, err := platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_users SET totp_enabled=1,updated_at=? WHERE id=?`), time.Now().UnixMilli(), identity.ID); err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: "二次认证启用失败"})
		return
	}
	respond(w, http.StatusOK, map[string]any{"ok": true})
}

func authTOTPDisable(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
		return
	}
	if getPlatformSecuritySettings(r.Context()).ForceTOTP {
		respond(w, http.StatusConflict, commandResult{Error: "平台安全策略要求启用二次认证"})
		return
	}
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	var input struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody)).Decode(&input) != nil || bcrypt.CompareHashAndPassword([]byte(identity.PasswordHash), []byte(input.Password)) != nil || !identity.TOTPEnabled || !validTOTPCode(identity.TOTPSecret, input.Code, time.Now()) {
		respond(w, http.StatusBadRequest, commandResult{Error: "密码或动态验证码错误"})
		return
	}
	if _, err := platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_users SET totp_enabled=0,totp_secret='',updated_at=? WHERE id=?`), time.Now().UnixMilli(), identity.ID); err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: "二次认证关闭失败"})
		return
	}
	respond(w, http.StatusOK, map[string]any{"ok": true})
}

func platformUserSecurityAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respond(w, http.StatusMethodNotAllowed, commandResult{Error: "不支持的请求方法"})
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	user, err := findPlatformIdentityByID(r.Context(), id)
	if err != nil {
		respond(w, http.StatusNotFound, commandResult{Error: "用户不存在"})
		return
	}
	if user.Protected {
		respond(w, http.StatusBadRequest, commandResult{Error: "默认管理员由环境变量管理，不能执行此操作"})
		return
	}
	switch r.URL.Path {
	case "/api/platform-users/reset-password":
		if user.Source == "oidc" {
			http.Error(w, "外部账号不支持重置本地密码", 403)
			return
		}
		var input struct {
			Password           string `json:"password"`
			MustChangePassword *bool  `json:"mustChangePassword"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody)).Decode(&input) != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: "重置参数无效"})
			return
		}
		if err := validatePlatformPassword(input.Password); err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		mustChange := true
		if input.MustChangePassword != nil {
			mustChange = *input.MustChangePassword
		}
		hash, hashErr := bcrypt.GenerateFromPassword([]byte(input.Password), bcrypt.DefaultCost)
		if hashErr == nil {
			_, hashErr = platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_users SET password_hash=?,must_change_password=?,failed_login_count=0,locked_until=NULL,password_changed_at=?,updated_at=? WHERE id=?`), string(hash), boolInt(mustChange), time.Now().UnixMilli(), time.Now().UnixMilli(), id)
		}
		if hashErr != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "密码重置失败"})
			return
		}
	case "/api/platform-users/unlock":
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_users SET failed_login_count=0,locked_until=NULL,updated_at=? WHERE id=?`), time.Now().UnixMilli(), id)
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "用户解锁失败"})
			return
		}
	case "/api/platform-users/reset-totp":
		_, err = platformDB.ExecContext(r.Context(), bindSQL(`UPDATE platform_users SET totp_enabled=0,totp_secret='',updated_at=? WHERE id=?`), time.Now().UnixMilli(), id)
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "二次认证重置失败"})
			return
		}
	default:
		respond(w, http.StatusNotFound, commandResult{Error: "操作不存在"})
		return
	}
	_, _ = platformDB.ExecContext(r.Context(), bindSQL(`DELETE FROM platform_sessions WHERE user_id=?`), id)
	respond(w, http.StatusOK, map[string]any{"ok": true})
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func nullableMillis(value sql.NullInt64) string {
	if !value.Valid {
		return ""
	}
	return millisTime(value.Int64)
}
