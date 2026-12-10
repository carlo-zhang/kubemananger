package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSafeAuditDetailsRedactsSensitiveQueryValues(t *testing.T) {
	request := httptest.NewRequest(http.MethodDelete, "http://kubemanager.local/api/resource?namespace=team-a&kind=secret&name=app&token=do-not-log&database-dsn=do-not-log", nil)
	details := safeAuditDetails(request)
	if strings.Contains(details, "do-not-log") || strings.Contains(details, "token") || strings.Contains(details, "dsn") {
		t.Fatalf("sensitive query escaped audit redaction: %q", details)
	}
	if !strings.Contains(details, "namespace=team-a") || !strings.Contains(details, "name=app") {
		t.Fatalf("safe resource metadata missing: %q", details)
	}
}

func TestAuditSourceIPDoesNotTrustForwardedHeaderByDefault(t *testing.T) {
	t.Setenv("KUBEMANAGER_TRUST_PROXY", "false")
	request := httptest.NewRequest(http.MethodPost, "http://kubemanager.local/api/apply", nil)
	request.RemoteAddr = "10.1.2.3:4567"
	request.Header.Set("X-Forwarded-For", "203.0.113.8")
	if got := auditSourceIP(request); got != "10.1.2.3" {
		t.Fatalf("untrusted forwarding header used: %q", got)
	}
	t.Setenv("KUBEMANAGER_TRUST_PROXY", "true")
	if got := auditSourceIP(request); got != "203.0.113.8" {
		t.Fatalf("trusted forwarding header ignored: %q", got)
	}
}

func TestAuditQueryValidationAndBounds(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/api/audit?scope=back&page=2&pageSize=100&q=shell&ip=10.0&resource=deployment&operation=workload", nil)
	query, err := parseAuditQuery(request)
	if err != nil || query.Scope != "back" || query.Page != 2 || query.PageSize != 100 || query.Search != "shell" || query.SourceIP != "10.0" || query.Resource != "deployment" || query.Operation != "workload" {
		t.Fatalf("unexpected query: %+v err=%v", query, err)
	}
	request = httptest.NewRequest(http.MethodGet, "/api/audit?scope=deleted", nil)
	if _, err = parseAuditQuery(request); err == nil {
		t.Fatal("invalid audit scope accepted")
	}
}

func TestAuditRoutesRequireAdministrator(t *testing.T) {
	for _, target := range []string{"/api/audit", "/api/audit/export", "/api/audit/clear", "/api/audit/settings"} {
		request := httptest.NewRequest(http.MethodGet, target, nil)
		if got := requiredRole(request); got != 3 {
			t.Errorf("%s required role %d, want 3", target, got)
		}
	}
}

func TestCaptureAuditMetadataDoesNotStoreRequestBody(t *testing.T) {
	body := []byte(`{"namespace":"team-a","kind":"deployment","name":"web","action":"restart","password":"do-not-log"}`)
	request := httptest.NewRequest(http.MethodPost, "http://kubemanager.local/api/rollout", bytes.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	request = captureAuditRequestMetadata(request)
	namespace, kind, name := auditResourceFields(request)
	if namespace != "team-a" || kind != "deployment" || name != "web" {
		t.Fatalf("unexpected resource metadata: %q %q %q", namespace, kind, name)
	}
	details := safeAuditDetails(request)
	if details != "action=restart" || strings.Contains(details, "do-not-log") {
		t.Fatalf("unsafe or incomplete details: %q", details)
	}
	restored := make([]byte, len(body))
	if _, err := request.Body.Read(restored); err != nil || !bytes.Equal(restored, body) {
		t.Fatalf("handler body was not restored: %v %q", err, restored)
	}
}

func TestCaptureAuditYAMLMetadata(t *testing.T) {
	body := []byte("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\n  namespace: team-a\ndata:\n  password: do-not-log\n")
	request := httptest.NewRequest(http.MethodPost, "http://kubemanager.local/api/apply", bytes.NewReader(body))
	request.Header.Set("Content-Type", "text/yaml")
	request = captureAuditRequestMetadata(request)
	namespace, kind, name := auditResourceFields(request)
	if namespace != "team-a" || kind != "ConfigMap" || name != "app-config" {
		t.Fatalf("unexpected manifest metadata: %q %q %q", namespace, kind, name)
	}
	if details := safeAuditDetails(request); details != "documents=1" || strings.Contains(details, "do-not-log") {
		t.Fatalf("manifest data escaped into audit: %q", details)
	}
}

func TestAuditSettingsBounds(t *testing.T) {
	if !validAuditSettings(auditSettings{RetentionDays: 90, BackRetentionDays: 30, ShellCommandAudit: true}) {
		t.Fatal("normal audit settings rejected")
	}
	for _, settings := range []auditSettings{{RetentionDays: 0, BackRetentionDays: 30}, {RetentionDays: 90, BackRetentionDays: 3651}} {
		if validAuditSettings(settings) {
			t.Fatalf("invalid settings accepted: %+v", settings)
		}
	}
}

func TestAuditSkipsReadOnlyValidationNoise(t *testing.T) {
	for _, target := range []string{"/api/validate", "/api/manifest-format", "/api/complete", "/api/rbac/check"} {
		if shouldAuditRequest(httptest.NewRequest(http.MethodPost, target, nil)) {
			t.Fatalf("read-only helper %s should not create an audit record", target)
		}
	}
	if !shouldAuditRequest(httptest.NewRequest(http.MethodPost, "/api/apply", nil)) {
		t.Fatal("resource mutation was not audited")
	}
}

func TestAuditOperationDistinguishesPlatformUserActions(t *testing.T) {
	tests := []struct {
		method, target, want string
	}{
		{http.MethodPost, "/api/platform-users", "platform-user.create"},
		{http.MethodPut, "/api/platform-users?id=user-1", "platform-user.update"},
		{http.MethodDelete, "/api/platform-users?id=user-1", "platform-user.delete"},
		{http.MethodPost, "/api/platform-users/reset-password?id=user-1", "platform-user.password.reset"},
		{http.MethodPost, "/api/platform-users/reset-totp?id=user-1", "platform-user.totp.reset"},
		{http.MethodPost, "/api/platform-users/unlock?id=user-1", "platform-user.unlock"},
		{http.MethodPost, "/api/platform-groups", "platform-group.create"},
		{http.MethodPut, "/api/platform-groups?id=group-1", "platform-group.update"},
		{http.MethodDelete, "/api/platform-groups?id=group-1", "platform-group.delete"},
		{http.MethodPut, "/api/platform-user-permissions?userId=user-1", "platform-user.permission.update"},
		{http.MethodPost, "/api/platform-rbac-templates", "platform-rbac-template.manage"},
		{http.MethodPost, "/api/platform-rbac-bindings", "platform-rbac-binding.create"},
		{http.MethodDelete, "/api/platform-rbac-bindings?id=binding-1", "platform-rbac-binding.delete"},
	}
	for _, test := range tests {
		request := httptest.NewRequest(test.method, test.target, nil)
		if got := auditOperation(request); got != test.want {
			t.Errorf("%s %s operation=%q, want %q", test.method, test.target, got, test.want)
		}
	}
}

func TestAuditCSVFormulaInjectionIsNeutralized(t *testing.T) {
	for _, value := range []string{"=cmd()", "+1+1", "-2+3", "@SUM(A1:A2)"} {
		if got := csvAuditCell(value); !strings.HasPrefix(got, "'") {
			t.Errorf("CSV formula %q was not neutralized: %q", value, got)
		}
	}
	if got := csvAuditCell("normal"); got != "normal" {
		t.Fatalf("normal CSV value changed: %q", got)
	}
}
