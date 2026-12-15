package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPlatformPluginLifecycle(t *testing.T) {
	if requiredRole(httptest.NewRequest(http.MethodGet, "/api/platform-plugins", nil)) != 1 || requiredRole(httptest.NewRequest(http.MethodPut, "/api/platform-plugins", nil)) != 3 {
		t.Fatal("plugin read and update roles are incorrect")
	}
	db, err := sql.Open("sqlite", "file:"+t.TempDir()+"/plugins.db?_pragma=busy_timeout(10000)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	previousDB, previousDialect := platformDB, platformDatabaseDialect
	platformDB, platformDatabaseDialect = db, "sqlite"
	t.Cleanup(func() { platformDB, platformDatabaseDialect = previousDB, previousDialect })
	if err := migratePlatformPlugins(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"helm", "cluster-console", "multi-cluster", "identity-providers"} {
		enabled, err := platformPluginEnabled(context.Background(), id)
		if err != nil || enabled {
			t.Fatalf("%s should be disabled by default: %v", id, err)
		}
	}
	initial := httptest.NewRecorder()
	platformPluginsAPI(initial, httptest.NewRequest(http.MethodGet, "/api/platform-plugins", nil))
	var defaults struct {
		Items []platformPlugin `json:"items"`
	}
	if initial.Code != http.StatusOK || json.Unmarshal(initial.Body.Bytes(), &defaults) != nil || len(defaults.Items) != 4 {
		t.Fatalf("plugin catalog did not default to disabled: %s", initial.Body.String())
	}
	for _, item := range defaults.Items {
		if item.Enabled {
			t.Fatalf("%s should default to disabled", item.ID)
		}
	}
	put := func(body string, want int) {
		t.Helper()
		response := httptest.NewRecorder()
		platformPluginsAPI(response, httptest.NewRequest(http.MethodPut, "/api/platform-plugins", strings.NewReader(body)))
		if response.Code != want {
			t.Fatalf("PUT %s returned %d: %s", body, response.Code, response.Body.String())
		}
	}
	put(`{"id":"unknown","enabled":false}`, http.StatusBadRequest)
	put(`{"id":"helm","enabled":false}`, http.StatusOK)
	enabled, err := platformPluginEnabled(context.Background(), "helm")
	if err != nil || enabled {
		t.Fatalf("Helm was not disabled: %v", err)
	}
	if pluginForPath("/api/helm/catalog/install") != "helm" || pluginForPath("/api/cluster-terminal") != "cluster-console" || pluginForPath("/api/platform-identity-providers/test") != "identity-providers" || pluginForPath("/api/resource") != "" {
		t.Fatal("plugin route mapping is incorrect")
	}
	for _, route := range []struct{ method, path, want string }{
		{http.MethodGet, "/api/helm-release?action=detail", "helm"},
		{http.MethodGet, "/api/helm-repos", "helm"},
		{http.MethodGet, "/api/clusters", ""},
		{http.MethodPost, "/api/clusters", "multi-cluster"},
		{http.MethodGet, "/api/clusters/test", "multi-cluster"},
		{http.MethodGet, "/api/platform-identity-providers", "identity-providers"},
	} {
		if got := pluginForRequest(httptest.NewRequest(route.method, route.path, nil)); got != route.want {
			t.Fatalf("%s %s: got plugin %q, want %q", route.method, route.path, got, route.want)
		}
	}
	response := httptest.NewRecorder()
	platformPluginsAPI(response, httptest.NewRequest(http.MethodGet, "/api/platform-plugins", nil))
	var listing struct {
		Items []platformPlugin `json:"items"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &listing) != nil || len(listing.Items) != 4 || listing.Items[0].Enabled {
		t.Fatalf("plugin listing did not reflect the saved state: %s", response.Body.String())
	}
	put(`{"id":"helm","enabled":true}`, http.StatusOK)
	enabled, err = platformPluginEnabled(context.Background(), "helm")
	if err != nil || !enabled {
		t.Fatalf("Helm was not re-enabled: %v", err)
	}
	if err := migratePlatformPlugins(context.Background()); err != nil {
		t.Fatal(err)
	}
	enabled, err = platformPluginEnabled(context.Background(), "helm")
	if err != nil || !enabled {
		t.Fatalf("saved state changed during migration: %v", err)
	}
}
