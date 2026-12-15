package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

func migrateOIDC(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS oidc_members (user_id VARCHAR(64) NOT NULL,group_id VARCHAR(64) NOT NULL,provider_id VARCHAR(64) NOT NULL,provider_version BIGINT NOT NULL, PRIMARY KEY(user_id,group_id))`,
		`CREATE TABLE IF NOT EXISTS oidc_challenges (digest VARCHAR(64) PRIMARY KEY,user_id VARCHAR(64) NOT NULL,expires_at BIGINT NOT NULL)`,
	} {
		if _, err := platformDB.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

func oidcDigest(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }

func oidcAllowed(ctx context.Context, u platformIdentity) bool {
	if u.Role != "admin" && len(u.NamespacePermissions) == 0 {
		return false
	}
	enabled, err := platformPluginEnabled(ctx, "identity-providers")
	if err != nil || !enabled {
		return false
	}
	var count int
	err = platformDB.QueryRowContext(ctx, bindSQL(`SELECT COUNT(*) FROM oidc_members m JOIN platform_identity_providers p ON p.id=m.provider_id JOIN platform_groups g ON g.id=m.group_id WHERE m.user_id=? AND p.enabled=1 AND p.provider_type='oidc' AND p.updated_at=m.provider_version`), u.ID).Scan(&count)
	return err == nil && count > 0
}

func oidcLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	enabled, err := platformPluginEnabled(r.Context(), "identity-providers")
	if err != nil || !enabled {
		http.NotFound(w, r)
		return
	}
	if r.URL.Path == "/auth/oidc/providers" && r.Method == "GET" {
		rows, err := platformDB.QueryContext(r.Context(), `SELECT id,name FROM platform_identity_providers WHERE enabled=1 AND provider_type='oidc' AND oidc_mapping IS NOT NULL AND oidc_mapping NOT IN ('null','{}') ORDER BY name`)
		if err != nil {
			http.Error(w, "读取失败", 503)
			return
		}
		defer rows.Close()
		items := []map[string]string{}
		for rows.Next() {
			var id, name string
			if rows.Scan(&id, &name) != nil {
				http.Error(w, "读取失败", 503)
				return
			}
			items = append(items, map[string]string{"id": id, "name": name})
		}
		respond(w, 200, items)
		return
	}
	if r.URL.Path == "/auth/oidc/totp" && r.Method == "POST" {
		oidcSecondFactor(w, r)
		return
	}
	if r.Method != "GET" {
		http.NotFound(w, r)
		return
	}
	if err := oidcFlow(w, r); err != nil {
		http.Redirect(w, r, "/?oidc=failed", 303)
	}
}

var oidcHTTP = &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
var errOIDC = errors.New("OIDC login denied")

func oidcFlow(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := context.WithTimeout(oidc.ClientContext(r.Context(), oidcHTTP), 20*time.Second)
	defer cancel()
	start := r.URL.Path == "/auth/oidc/start"
	id := r.URL.Query().Get("id")
	verifier := oauth2.GenerateVerifier()
	if !start {
		cookie, err := r.Cookie("km_oidc_flow")
		if err != nil {
			return errOIDC
		}
		var ok bool
		id, verifier, ok = strings.Cut(cookie.Value, ".")
		if !ok || len(verifier) != 43 {
			return errOIDC
		}
	}
	p, cipher, err := findIdentityProvider(ctx, id)
	if err != nil || !p.Enabled || p.Type != "oidc" || len(p.GroupMapping) == 0 {
		return errOIDC
	}
	if !validOIDCCallback(p.RedirectURL) {
		return errOIDC
	}
	callback, _ := url.Parse(p.RedirectURL)
	flow := &http.Cookie{Name: "km_oidc_flow", Value: id + "." + verifier, Path: "/auth/oidc/", HttpOnly: true, Secure: callback.Scheme == "https", SameSite: http.SameSiteLaxMode, MaxAge: 300}
	state := oidcDigest("state:" + id + ":" + p.UpdatedAt + ":" + verifier)
	nonce := oidcDigest("nonce:" + verifier)
	if !start {
		if callback.Path != r.URL.Path || r.URL.Query().Get("state") != state || r.URL.Query().Get("code") == "" {
			return errOIDC
		}
		flow.MaxAge = -1
		http.SetCookie(w, flow)
	}
	provider, err := oidc.NewProvider(ctx, p.Issuer)
	if err != nil {
		return err
	}
	ep := provider.Endpoint()
	var metadata struct {
		JWKS string `json:"jwks_uri"`
	}
	if provider.Claims(&metadata) != nil {
		return errOIDC
	}
	for _, endpoint := range []string{ep.AuthURL, ep.TokenURL, metadata.JWKS} {
		if validateIdentityHTTPSURL("OIDC", endpoint, true) != nil {
			return errOIDC
		}
	}
	secret, err := decryptPlatformCredential(cipher)
	if err != nil {
		return err
	}
	cfg := oauth2.Config{ClientID: p.ClientID, ClientSecret: secret, Endpoint: ep, RedirectURL: p.RedirectURL, Scopes: []string{"openid"}}
	for _, scope := range strings.Fields(p.Scopes) {
		if scope != "openid" {
			cfg.Scopes = append(cfg.Scopes, scope)
		}
	}
	if start {
		http.SetCookie(w, flow)
		http.Redirect(w, r, cfg.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)), 302)
		return nil
	}
	token, err := cfg.Exchange(ctx, r.URL.Query().Get("code"), oauth2.VerifierOption(verifier))
	if err != nil {
		return err
	}
	raw, _ := token.Extra("id_token").(string)
	verified, err := provider.VerifierContext(ctx, &oidc.Config{ClientID: p.ClientID}).Verify(ctx, raw)
	if err != nil || verified.Nonce != nonce || verified.Subject == "" {
		return errOIDC
	}
	var claims map[string]json.RawMessage
	if verified.Claims(&claims) != nil {
		return errOIDC
	}
	u, err := oidcUser(ctx, p, verified.Subject, claims)
	if err != nil || !identityActive(u) || !oidcAllowed(ctx, u) {
		return errOIDC
	}
	if u.TOTPEnabled {
		// Include expiry in the hashed one-time ticket so it cannot be extended by the browser.
		ticket := oauth2.GenerateVerifier() + "." + strconv.FormatInt(verified.Expiry.Unix(), 10)
		platformDB.ExecContext(ctx, bindSQL(`DELETE FROM oidc_challenges WHERE expires_at<=?`), time.Now().UnixMilli())
		_, err = platformDB.ExecContext(ctx, bindSQL(`INSERT INTO oidc_challenges(digest,user_id,expires_at) VALUES(?,?,?)`), oidcDigest(ticket), u.ID, time.Now().Add(2*time.Minute).UnixMilli())
		if err != nil {
			return err
		}
		flow.Name = "km_oidc_totp"
		flow.MaxAge = 120
		flow.Value = ticket
		http.SetCookie(w, flow)
		http.Redirect(w, r, "/?oidc=totp", 303)
		return nil
	}
	issuePlatformSession(w, r, u, verified.Expiry)
	return nil
}

func oidcSecondFactor(w http.ResponseWriter, r *http.Request) {
	fail := func() { http.Redirect(w, r, "/?oidc=failed", 303) }
	cookie, err := r.Cookie("km_oidc_totp")
	if err != nil || !sameOriginRequest(r) {
		fail()
		return
	}
	ctx := r.Context()
	_, rawExpiry, _ := strings.Cut(cookie.Value, ".")
	unix, err := strconv.ParseInt(rawExpiry, 10, 64)
	expiry := time.Unix(unix, 0)
	if err != nil || !expiry.After(time.Now()) {
		fail()
		return
	}
	digest := oidcDigest(cookie.Value)
	var id string
	if platformDB.QueryRowContext(ctx, bindSQL(`SELECT user_id FROM oidc_challenges WHERE digest=? AND expires_at>?`), digest, time.Now().UnixMilli()).Scan(&id) != nil {
		fail()
		return
	}
	result, err := platformDB.ExecContext(ctx, bindSQL(`DELETE FROM oidc_challenges WHERE digest=?`), digest)
	if err != nil {
		fail()
		return
	}
	n, err := result.RowsAffected()
	if err != nil || n != 1 {
		fail()
		return
	}
	u, err := findPlatformIdentityByID(ctx, id)
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	if err != nil || !identityActive(u) || !oidcAllowed(ctx, u) || !u.TOTPEnabled || !validTOTPCode(u.TOTPSecret, r.PostFormValue("code"), time.Now()) {
		fail()
		return
	}
	issuePlatformSession(w, r, u, expiry)
}

// External group membership is replaced on login, independently of local grants.
func oidcUser(ctx context.Context, p platformIdentityProvider, sub string, claims map[string]json.RawMessage) (platformIdentity, error) {
	var empty platformIdentity
	var groups []string
	if p.GroupsClaim == "" {
		p.GroupsClaim = "groups"
	}
	if json.Unmarshal(claims[p.GroupsClaim], &groups) != nil {
		groups = nil
	}
	mapped := map[string]bool{}
	for _, g := range groups {
		if target := p.GroupMapping[g]; g != "" && target != "" {
			mapped[target] = true
		}
	}
	key := oidcDigest(p.ID + "\x00" + p.Issuer + "\x00" + sub)
	id := "oidc-" + key[:48]
	name := "oidc-" + key[:20]
	var display, email string
	if p.UsernameClaim == "" {
		p.UsernameClaim = "preferred_username"
	}
	if p.EmailClaim == "" {
		p.EmailClaim = "email"
	}
	json.Unmarshal(claims[p.UsernameClaim], &display)
	json.Unmarshal(claims[p.EmailClaim], &email)
	if display == "" || len([]rune(display)) > 64 {
		display = name
	}
	if len(email) > 128 {
		email = ""
	}
	tx, err := platformDB.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	var version int64
	if err = tx.QueryRowContext(ctx, bindSQL(`SELECT updated_at FROM platform_identity_providers WHERE id=? AND enabled=1`), p.ID).Scan(&version); err != nil || millisTime(version) != p.UpdatedAt {
		return empty, errOIDC
	}
	var count int
	if err = tx.QueryRowContext(ctx, bindSQL(`SELECT COUNT(*) FROM platform_users WHERE id=?`), id).Scan(&count); err != nil {
		return empty, err
	}
	// An old session must not inherit newly granted roles before MFA completes.
	rows, err := tx.QueryContext(ctx, bindSQL(`SELECT group_id,provider_version FROM oidc_members WHERE user_id=?`), id)
	if err != nil {
		return empty, err
	}
	same := len(mapped) > 0
	seen := 0
	for rows.Next() {
		var group string
		var previous int64
		if err = rows.Scan(&group, &previous); err != nil {
			rows.Close()
			return empty, err
		}
		seen++
		same = same && mapped[group] && previous == version
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return empty, err
	}
	if !same || seen != len(mapped) {
		for _, q := range []string{`DELETE FROM platform_sessions WHERE user_id=?`, `DELETE FROM oidc_challenges WHERE user_id=?`} {
			if _, err = tx.ExecContext(ctx, bindSQL(q), id); err != nil {
				return empty, err
			}
		}
	}
	if len(mapped) == 0 {
		if _, err = tx.ExecContext(ctx, bindSQL(`DELETE FROM oidc_members WHERE user_id=?`), id); err != nil {
			return empty, err
		}
		if err = tx.Commit(); err != nil {
			return empty, err
		}
		return empty, errOIDC
	}
	now := time.Now().UnixMilli()
	if count == 0 {
		_, err = tx.ExecContext(ctx, bindSQL(`INSERT INTO platform_users(id,username,display_name,email,password_hash,platform_role,role_id,status,protected,created_at,updated_at,must_change_password) VALUES(?,?,?,?,'','viewer','viewer','active',0,?,?,0)`), id, name, display, email, now, now)
		if err != nil {
			return empty, err
		}
	}
	if _, err = tx.ExecContext(ctx, bindSQL(`DELETE FROM oidc_members WHERE user_id=?`), id); err != nil {
		return empty, err
	}
	for group := range mapped {
		if _, err = tx.ExecContext(ctx, bindSQL(`INSERT INTO oidc_members(user_id,group_id,provider_id,provider_version) SELECT ?,id,?,? FROM platform_groups WHERE id=?`), id, p.ID, version, group); err != nil {
			return empty, err
		}
	}
	if err = tx.Commit(); err != nil {
		return empty, err
	}
	return findPlatformIdentityByID(ctx, id)
}

func validOIDCCallback(value string) bool {
	u, err := url.Parse(value)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1")) {
		return false
	}
	return strings.HasPrefix(u.Path, "/auth/oidc/") && strings.HasSuffix(u.Path, "/callback")
}
