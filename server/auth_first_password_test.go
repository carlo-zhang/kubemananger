package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestForcedPasswordChangeUsesAuthenticatedSession(t *testing.T) {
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
	t.Setenv("DATABASE_DSN", "file:"+t.TempDir()+"/password-change.db?_pragma=busy_timeout(10000)")
	t.Setenv("DATABASE_URL", "")
	t.Setenv("DATABASE_ACCESS_TYPE", "readwrite")
	t.Setenv("KUBEMANAGER_ADMIN_USERNAME", "admin")
	t.Setenv("KUBEMANAGER_ADMIN_PASSWORD", "admin")
	t.Setenv("KUBEMANAGER_ALLOW_WEAK_PASSWORDS", "true")
	if err := initAuthStore(); err != nil {
		t.Fatalf("initialize auth store: %v", err)
	}
	if err := initNamespacePermissionStore(context.Background()); err != nil {
		t.Fatalf("initialize namespace permissions: %v", err)
	}
	if _, err := platformDB.Exec(`UPDATE platform_users SET must_change_password=1 WHERE username='admin'`); err != nil {
		t.Fatalf("require password change: %v", err)
	}

	login := func(password string) *http.Cookie {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, "http://example.test/api/auth/login", strings.NewReader(`{"username":"admin","password":"`+password+`"}`))
		response := httptest.NewRecorder()
		authLogin(response, request)
		if response.Code != http.StatusOK {
			t.Fatalf("login status %d: %s", response.Code, response.Body.String())
		}
		for _, cookie := range response.Result().Cookies() {
			if cookie.Name == platformSessionCookie {
				return cookie
			}
		}
		t.Fatal("login did not create a session")
		return nil
	}
	requestWithSession := func(method, path, body string, cookie *http.Cookie) *http.Request {
		t.Helper()
		request := httptest.NewRequest(method, "http://example.test"+path, strings.NewReader(body))
		request.AddCookie(cookie)
		request.Header.Set("Origin", "http://example.test")
		return request
	}
	handler := authMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/platform-security":
			platformSecurityAPI(w, r)
		case "/api/auth/change-password":
			authChangePassword(w, r)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	cookie := login("admin")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, requestWithSession(http.MethodGet, "/api/platform-security", "", cookie))
	if response.Code != http.StatusOK {
		t.Fatalf("forced-change user could not read password rules: %d %s", response.Code, response.Body.String())
	}
	var policy platformSecuritySettings
	if err := json.Unmarshal(response.Body.Bytes(), &policy); err != nil || policy.MinPasswordLength < 8 {
		t.Fatalf("password rules were not returned: %+v, %v", policy, err)
	}
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, requestWithSession(http.MethodPut, "/api/platform-security", `{}`, cookie))
	if response.Code != http.StatusForbidden {
		t.Fatalf("forced-change user was allowed to update password rules: %d %s", response.Code, response.Body.String())
	}

	const newPassword = "NewPassword123!"
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, requestWithSession(http.MethodPost, "/api/auth/change-password", `{"newPassword":"`+newPassword+`"}`, cookie))
	if response.Code != http.StatusOK {
		t.Fatalf("forced change without old password failed: %d %s", response.Code, response.Body.String())
	}
	var mustChange int
	if err := platformDB.QueryRow(`SELECT must_change_password FROM platform_users WHERE username='admin'`).Scan(&mustChange); err != nil || mustChange != 0 {
		t.Fatalf("forced-change flag was not cleared: %d, %v", mustChange, err)
	}

	cookie = login(newPassword)
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, requestWithSession(http.MethodPost, "/api/auth/change-password", `{"newPassword":"YetAnotherPassword123!"}`, cookie))
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "当前密码错误") {
		t.Fatalf("ordinary change without old password was accepted: %d %s", response.Code, response.Body.String())
	}
}
