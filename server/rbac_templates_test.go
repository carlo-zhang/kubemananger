package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

func TestNormalizePlatformRBACTemplateSupportsKubernetesRuleFields(t *testing.T) {
	input := platformRBACTemplate{
		DisplayName: "研发只读",
		Scope:       "ClusterRole",
		Rules: []platformRBACRule{
			{Verbs: []string{"watch", "get", "list", "get"}, APIGroups: []string{"", "apps"}, Resources: []string{"pods", "pods/log", "deployments"}, ResourceNames: []string{"frontend"}},
			{Verbs: []string{"get"}, NonResourceURLs: []string{"/healthz", "/apis/*"}},
		},
	}
	normalized, err := normalizePlatformRBACTemplate(input)
	if err != nil {
		t.Fatal(err)
	}
	if normalized.DisplayName != "研发只读" || normalized.Scope != "ClusterRole" || len(normalized.Rules) != 2 {
		t.Fatalf("unexpected normalized template: %+v", normalized)
	}
	if strings.Join(normalized.Rules[0].Verbs, ",") != "get,list,watch" {
		t.Fatalf("verbs were not normalized: %#v", normalized.Rules[0].Verbs)
	}
	if len(normalized.Rules[1].APIGroups) != 0 || len(normalized.Rules[1].Resources) != 0 {
		t.Fatalf("non-resource rule retained resource fields: %+v", normalized.Rules[1])
	}
}

func TestNormalizePlatformRBACTemplateRejectsUnsafeRules(t *testing.T) {
	base := platformRBACTemplate{DisplayName: "命名空间运维", Scope: "Role", Rules: []platformRBACRule{{Verbs: []string{"get"}, APIGroups: []string{""}, Resources: []string{"pods"}}}}
	if _, err := normalizePlatformRBACTemplate(base); err != nil {
		t.Fatalf("valid role template rejected: %v", err)
	}
	base.Rules[0].NonResourceURLs = []string{"/healthz"}
	if _, err := normalizePlatformRBACTemplate(base); err == nil || !strings.Contains(err.Error(), "ClusterRole") {
		t.Fatalf("Role non-resource URL was accepted: %v", err)
	}
	base.Rules[0].NonResourceURLs = nil
	base.Rules[0].Verbs = []string{"sudo"}
	if _, err := normalizePlatformRBACTemplate(base); err == nil || !strings.Contains(err.Error(), "verbs") {
		t.Fatalf("unknown verb was accepted: %v", err)
	}
}

func TestBuildPlatformRBACDocumentsMarksManagedObjects(t *testing.T) {
	template := platformRBACTemplate{ID: "template123", DisplayName: "研发命名空间只读", Scope: "Role", Rules: []platformRBACRule{{Verbs: []string{"get", "list"}, APIGroups: []string{""}, Resources: []string{"pods"}}}}
	binding := platformRBACBinding{ID: "binding456", Username: "alice", UserDisplayName: "张三", Namespace: "team-a", RoleName: "kubemanager-role-template123", BindingName: "kubemanager-binding-binding456", Principal: "kubemanager:alice"}
	raw, err := buildPlatformRBACDocuments(template, binding)
	if err != nil {
		t.Fatal(err)
	}
	decoder := yaml.NewDecoder(strings.NewReader(string(raw)))
	var role, roleBinding map[string]any
	if err = decoder.Decode(&role); err != nil {
		t.Fatal(err)
	}
	if err = decoder.Decode(&roleBinding); err != nil {
		t.Fatal(err)
	}
	if role["kind"] != "Role" || roleBinding["kind"] != "RoleBinding" {
		t.Fatalf("unexpected kinds: role=%v binding=%v\n%s", role["kind"], roleBinding["kind"], raw)
	}
	text := string(raw)
	for _, expected := range []string{
		"app.kubernetes.io/managed-by: kubemanager", "kubemanager.io/template-id: template123",
		"kubemanager.io/binding-id: binding456", "kubemanager.io/display-name: 研发命名空间只读",
		"kubemanager.io/platform-user: alice", "name: kubemanager:alice", "namespace: team-a",
	} {
		if !strings.Contains(text, expected) {
			t.Fatalf("generated YAML is missing %q:\n%s", expected, text)
		}
	}
	if !managedPlatformRBACMetadata(raw) {
		t.Fatal("managed role metadata was not recognized")
	}
}

func TestPlatformRBACTemplateEndpointsAreAdminOnly(t *testing.T) {
	for _, path := range []string{"/api/platform-rbac-templates", "/api/platform-rbac-bindings"} {
		for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
			if got := requiredRole(httptest.NewRequest(method, path, nil)); got != 3 {
				t.Fatalf("%s %s role=%d want 3", method, path, got)
			}
		}
	}
}

func TestCanonicalManagedRBACKindCoversKubectlResourceSpellings(t *testing.T) {
	for input, want := range map[string]string{
		"Role": "role", "roles": "role", "roles.rbac.authorization.k8s.io": "role",
		"ClusterRoleBinding": "clusterrolebinding", "clusterrolebindings.rbac.authorization.k8s.io": "clusterrolebinding",
	} {
		if got := canonicalManagedRBACKind(input); got != want {
			t.Errorf("canonicalManagedRBACKind(%q)=%q want %q", input, got, want)
		}
	}
}

func TestRBACTemplateUIExposesBindingBoundaryAndManagedProtection(t *testing.T) {
	javascript, err := os.ReadFile("../dist/rbac-templates-v68.js")
	if err != nil {
		t.Fatal(err)
	}
	text := string(javascript)
	for _, expected := range []string{
		"/api/platform-rbac-templates", "/api/platform-rbac-bindings", "平台 API 当前仍使用平台 ServiceAccount",
		"kubemanager 托管", "到用户管理解绑", "verbs、apiGroups、resources、resourceNames 与 nonResourceURLs",
	} {
		if !strings.Contains(text, expected) {
			t.Fatalf("RBAC template UI is missing %q", expected)
		}
	}
	index, err := os.ReadFile("../dist/index.html")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(index), "rbac-templates-v68.js") || !strings.Contains(string(index), "rbac-templates-v68.css") {
		t.Fatal("RBAC template assets are not loaded by index.html")
	}
}

func TestPlatformRBACTemplateBindingLifecycle(t *testing.T) {
	previousDB := platformDB
	previousDriver, previousDialect := platformDatabaseDriver, platformDatabaseDialect
	previousAccess, previousTLS := platformDatabaseAccess, platformDatabaseTLSMode
	previousRunner := runPlatformRBACCommand
	t.Cleanup(func() {
		if platformDB != nil && platformDB != previousDB {
			_ = platformDB.Close()
		}
		platformDB = previousDB
		platformDatabaseDriver, platformDatabaseDialect = previousDriver, previousDialect
		platformDatabaseAccess, platformDatabaseTLSMode = previousAccess, previousTLS
		runPlatformRBACCommand = previousRunner
	})
	t.Setenv("DATABASE_DRIVER", "sqlite")
	t.Setenv("DATABASE_DSN", "file:"+t.TempDir()+"/rbac.db?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)")
	t.Setenv("DATABASE_URL", "")
	t.Setenv("DATABASE_ACCESS_TYPE", "readwrite")
	t.Setenv("DATABASE_TLS_MODE", "auto")
	t.Setenv("KUBEMANAGER_ADMIN_USERNAME", "admin")
	t.Setenv("KUBEMANAGER_ADMIN_PASSWORD", "admin")
	t.Setenv("KUBEMANAGER_ALLOW_WEAK_PASSWORDS", "true")
	if err := initAuthStore(); err != nil {
		t.Fatalf("initialize test store: %v", err)
	}
	if err := initNamespacePermissionStore(context.Background()); err != nil {
		t.Fatalf("initialize namespace permission store: %v", err)
	}

	var adminID string
	if err := platformDB.QueryRow(`SELECT id FROM platform_users WHERE username='admin'`).Scan(&adminID); err != nil {
		t.Fatal(err)
	}
	identity := platformIdentity{ID: adminID, Username: "admin", Role: "admin"}
	request := httptest.NewRequest(http.MethodPost, "/api/platform-rbac-templates", strings.NewReader(`{"displayName":"集群查看者","scope":"ClusterRole","rules":[{"verbs":["get","list","watch"],"apiGroups":[""],"resources":["nodes","namespaces"]}]}`))
	request = request.WithContext(context.WithValue(request.Context(), authContextKey{}, identity))
	response := httptest.NewRecorder()
	platformRBACTemplatesAPI(response, request)
	if response.Code != http.StatusCreated {
		t.Fatalf("create template: %d %s", response.Code, response.Body.String())
	}
	var created struct {
		Template platformRBACTemplate `json:"template"`
	}
	if err := json.NewDecoder(response.Body).Decode(&created); err != nil || created.Template.ID == "" {
		t.Fatalf("decode created template: %+v %v", created, err)
	}

	commands := [][]string{}
	manifests := [][]byte{}
	runPlatformRBACCommand = func(_ context.Context, clusterID string, args []string, stdin []byte) commandResult {
		if clusterID != "in-cluster" {
			t.Fatalf("unexpected cluster: %s", clusterID)
		}
		commands = append(commands, append([]string(nil), args...))
		manifests = append(manifests, append([]byte(nil), stdin...))
		return commandResult{OK: true, Output: "ok"}
	}
	bindingBody := `{"templateId":"` + created.Template.ID + `","userId":"` + adminID + `","clusterId":"in-cluster","namespace":""}`
	request = httptest.NewRequest(http.MethodPost, "/api/platform-rbac-bindings", strings.NewReader(bindingBody))
	request = request.WithContext(context.WithValue(request.Context(), authContextKey{}, identity))
	response = httptest.NewRecorder()
	platformRBACBindingsAPI(response, request)
	if response.Code != http.StatusCreated {
		t.Fatalf("create binding: %d %s", response.Code, response.Body.String())
	}
	var bound struct {
		Binding platformRBACBinding `json:"binding"`
	}
	if err := json.NewDecoder(response.Body).Decode(&bound); err != nil || bound.Binding.ID == "" {
		t.Fatalf("decode binding: %+v %v", bound, err)
	}
	if len(commands) != 1 || !strings.Contains(strings.Join(commands[0], " "), "--field-manager=kubemanager-rbac") || !strings.Contains(string(manifests[0]), "kind: ClusterRoleBinding") {
		t.Fatalf("unexpected apply: commands=%v manifest=%s", commands, manifests[0])
	}

	request = httptest.NewRequest(http.MethodDelete, "/api/platform-rbac-bindings?id="+bound.Binding.ID, nil)
	request = request.WithContext(context.WithValue(request.Context(), authContextKey{}, identity))
	response = httptest.NewRecorder()
	platformRBACBindingsAPI(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("delete binding: %d %s", response.Code, response.Body.String())
	}
	var remaining int
	if err := platformDB.QueryRow(`SELECT COUNT(*) FROM platform_rbac_bindings`).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("binding row was retained: count=%d err=%v", remaining, err)
	}
	if len(commands) != 4 { // apply, binding delete, idempotent binding delete, role delete
		t.Fatalf("unexpected cleanup calls: %v", commands)
	}
}
