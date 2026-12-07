package main

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestNormalizePlatformModules(t *testing.T) {
	got, err := normalizePlatformModules([]string{"events", "overview", "events"})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"events", "overview"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("modules=%v want %v", got, want)
	}
	if _, err = normalizePlatformModules([]string{"overview", "unknown"}); err == nil {
		t.Fatal("unknown module was accepted")
	}
	if _, err = normalizePlatformModules(nil); err == nil {
		t.Fatal("empty module set was accepted")
	}
}

func TestBuiltInRoleModuleDefaults(t *testing.T) {
	admin := defaultRoleModules("admin")
	editor := defaultRoleModules("editor")
	if !containsString(admin, "platform") {
		t.Fatal("admin role is missing platform module")
	}
	if containsString(editor, "platform") {
		t.Fatal("editor role unexpectedly includes platform management")
	}
}

func TestPlatformRoleAndGroupEndpointsAreAdminOnly(t *testing.T) {
	for _, path := range []string{"/api/platform-roles", "/api/platform-role-modules", "/api/platform-groups"} {
		request := httptest.NewRequest(http.MethodGet, path, nil)
		if got := requiredRole(request); got != 3 {
			t.Fatalf("%s role=%d want 3", path, got)
		}
	}
}

func containsString(items []string, value string) bool {
	for _, item := range items {
		if item == value {
			return true
		}
	}
	return false
}
