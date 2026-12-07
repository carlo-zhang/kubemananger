package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

func TestHelmCredentialEncryptionRoundTrip(t *testing.T) {
	t.Setenv("KUBEMANAGER_CREDENTIAL_KEY", "test-only-stable-key")
	encoded, err := encryptHelmCredential("repository-secret")
	if err != nil {
		t.Fatalf("encrypt credential: %v", err)
	}
	if encoded == "repository-secret" || !strings.HasPrefix(encoded, "v1:") {
		t.Fatalf("credential was not encrypted: %q", encoded)
	}
	decoded, err := decryptHelmCredential(encoded)
	if err != nil {
		t.Fatalf("decrypt credential: %v", err)
	}
	if decoded != "repository-secret" {
		t.Fatalf("unexpected decrypted value: %q", decoded)
	}
}

func TestHelmRepositoryResponseNeverIncludesCiphertext(t *testing.T) {
	repository := helmCatalogRepository{ID: "repo-1", Name: "stable", URL: "https://charts.example.test", Username: "reader", PasswordCiphertext: "v1:private", HasPassword: true}
	body, err := json.Marshal(repository)
	if err != nil {
		t.Fatal(err)
	}
	text := string(body)
	if strings.Contains(text, "private") || strings.Contains(text, "passwordCiphertext") {
		t.Fatalf("repository response leaked a credential: %s", text)
	}
	if !strings.Contains(text, `"hasPassword":true`) {
		t.Fatalf("repository response must expose only credential presence: %s", text)
	}
}

func TestDecodeHelmRepositoryInputValidatesURLAndInterval(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/api/helm/repositories", strings.NewReader(`{"name":"bitnami","url":"https://charts.bitnami.com/bitnami/","username":"reader","syncIntervalMinutes":30}`))
	input, err := decodeHelmRepositoryInput(request)
	if err != nil {
		t.Fatalf("decode repository: %v", err)
	}
	if input.URL != "https://charts.bitnami.com/bitnami" || input.SyncIntervalMinutes != 30 {
		t.Fatalf("unexpected normalized repository: %+v", input)
	}

	request = httptest.NewRequest(http.MethodPost, "/api/helm/repositories", strings.NewReader(`{"name":"private","url":"https://user:pass@example.test/charts","syncIntervalMinutes":60}`))
	if _, err = decodeHelmRepositoryInput(request); err == nil {
		t.Fatal("expected embedded URL credentials to be rejected")
	}
}

func TestHelmIndexParsesChartMetadataAndVersions(t *testing.T) {
	raw := `apiVersion: v1
entries:
  nginx:
    - version: 2.1.0
      appVersion: 1.27.1
      description: A web server
      icon: https://example.test/nginx.svg
      keywords: [web, proxy]
    - version: 2.0.0
      appVersion: 1.26.0
`
	var index helmIndex
	if err := yaml.Unmarshal([]byte(raw), &index); err != nil {
		t.Fatalf("parse index: %v", err)
	}
	versions := index.Entries["nginx"]
	if len(versions) != 2 || versions[0].Version != "2.1.0" || versions[0].AppVersion != "1.27.1" || len(versions[0].Keywords) != 2 {
		t.Fatalf("unexpected chart metadata: %+v", versions)
	}
}

func TestHelmRepositoryAPIRequiresPlatformDatabase(t *testing.T) {
	previous := platformDB
	platformDB = nil
	t.Cleanup(func() { platformDB = previous })
	request := httptest.NewRequest(http.MethodGet, "/api/helm/repositories", nil)
	response := httptest.NewRecorder()
	helmCatalogRepositoriesAPI(response, request)
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 without platform database, got %d: %s", response.Code, response.Body.String())
	}
}

func TestParseBoundedIntUsesSafeFallback(t *testing.T) {
	if got := parseBoundedInt("25", 10, 1, 100); got != 25 {
		t.Fatalf("expected 25, got %d", got)
	}
	if got := parseBoundedInt("1000", 10, 1, 100); got != 10 {
		t.Fatalf("expected fallback 10, got %d", got)
	}
}
