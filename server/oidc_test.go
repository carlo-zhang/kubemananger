package main

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"golang.org/x/oauth2"
)

func TestOIDCLogin(t *testing.T) {
	db, err := sql.Open("sqlite", "file:"+t.TempDir()+"/oidc.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	old, dialect, client := platformDB, platformDatabaseDialect, oidcHTTP
	defer func() { platformDB, platformDatabaseDialect, oidcHTTP = old, dialect, client }()
	platformDB, platformDatabaseDialect = db, "sqlite"
	ctx := context.Background()
	if err = migrateAuthStore(ctx); err != nil {
		t.Fatal(err)
	}
	if err = initNamespacePermissionStore(ctx); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO platform_plugins VALUES ('identity-providers',1,1)`,
		`INSERT INTO platform_groups VALUES ('g','team','','editor',1,1)`,
		`INSERT INTO platform_group_permissions VALUES ('perm','g','in-cluster','dev','editor',1,1)`,
	} {
		if _, err = db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: key}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var issuer string
	var params url.Values
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			fmt.Fprintf(w, `{"issuer":"%[1]s","authorization_endpoint":"%[1]s/login","token_endpoint":"%[1]s/token","jwks_uri":"%[1]s/keys","id_token_signing_alg_values_supported":["RS256"]}`, issuer)
		case "/keys":
			json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, Use: "sig"}}})
		case "/token":
			if oauth2.S256ChallengeFromVerifier(r.FormValue("code_verifier")) != params.Get("code_challenge") {
				t.Error("invalid PKCE")
			}
			group := "ops"
			if r.FormValue("code") == "unknown" {
				group = "other"
			}
			payload, _ := json.Marshal(map[string]any{"iss": issuer, "sub": "alice", "aud": "km", "exp": time.Now().Unix() + 300, "nonce": params.Get("nonce"), "groups": []string{group}})
			signed, _ := signer.Sign(payload)
			raw, _ := signed.CompactSerialize()
			json.NewEncoder(w).Encode(map[string]string{"access_token": "test", "id_token": raw, "token_type": "Bearer"})
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	issuer = upstream.URL
	oidcHTTP = upstream.Client()
	w := httptest.NewRecorder()
	platformIdentityProvidersAPI(w, httptest.NewRequest("POST", "/api/platform-identity-providers", strings.NewReader(fmt.Sprintf(`{"name":"company","type":"oidc","issuer":"%s","clientId":"km","redirectUrl":"https://km.test/auth/oidc/company/callback","enabled":true,"groupMapping":{"ops":"g"}}`, issuer))))
	var saved struct{ ID string }
	if json.Unmarshal(w.Body.Bytes(), &saved) != nil || saved.ID == "" {
		t.Fatal(w.Body.String())
	}
	var session *http.Cookie
	for _, code := range []string{"bad-state", "unknown", "valid"} {
		w = httptest.NewRecorder()
		oidcLogin(w, httptest.NewRequest("GET", "/auth/oidc/start?id="+saved.ID, nil))
		location, err := w.Result().Location()
		if err != nil || location.Path != "/login" {
			t.Fatalf("start %v %v", location, err)
		}
		params = location.Query()
		state := params.Get("state")
		if code == "bad-state" {
			state = "invalid"
		}
		r := httptest.NewRequest("GET", "/auth/oidc/company/callback?code="+code+"&state="+state, nil)
		r.AddCookie(w.Result().Cookies()[0])
		w = httptest.NewRecorder()
		if err = oidcFlow(w, r); code != "valid" {
			if err == nil {
				t.Fatal("invalid login accepted")
			}
			continue
		} else if err != nil {
			t.Fatal(err)
		}
		for _, c := range w.Result().Cookies() {
			if c.Name == platformSessionCookie {
				session = c
			}
		}
	}
	if session == nil {
		t.Fatal("missing session")
	}
	r := httptest.NewRequest("GET", "/api/auth/me", nil)
	if session.MaxAge <= 0 || session.MaxAge > 300 {
		t.Fatalf("session exceeds ID token lifetime: %d", session.MaxAge)
	}
	r.AddCookie(session)
	user, err := authenticateRequest(r)
	if err != nil || user.Source != "oidc" || user.Role != "editor" || len(user.NamespacePermissions) != 1 || user.NamespacePermissions[0].Namespace != "dev" {
		t.Fatalf("mapping: %v %s %s", err, user.Source, user.Role)
	}
	if _, err = db.Exec("UPDATE platform_plugins SET enabled=0"); err != nil {
		t.Fatal(err)
	}
	if _, err = authenticateRequest(r); err == nil {
		t.Fatal("disabled session accepted")
	}
}
