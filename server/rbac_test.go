package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDedicatedRBACResources(t *testing.T) {
	for _, resource := range []string{"serviceaccounts", "roles", "clusterroles", "rolebindings", "clusterrolebindings"} {
		if _, ok := rbacResourceDefinitions[resource]; !ok {
			t.Errorf("missing dedicated RBAC resource %q", resource)
		}
	}
}

func TestFixedRBACResourceScopes(t *testing.T) {
	tests := map[string]bool{
		"serviceaccounts":                              true,
		"roles.rbac.authorization.k8s.io":              true,
		"rolebinding":                                  true,
		"clusterroles.rbac.authorization.k8s.io":       false,
		"clusterrolebinding.rbac.authorization.k8s.io": false,
	}
	for resource, want := range tests {
		got, ok := fixedResourceScope(resource)
		if !ok || got != want {
			t.Errorf("scope(%q) = %v, %v; want %v, true", resource, got, ok, want)
		}
	}
}

func TestRBACResourceCommandUsesCorrectScope(t *testing.T) {
	namespaced, err := rbacResourceCommand("roles", "team-a", "reader")
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(namespaced, " "); got != "get roles.rbac.authorization.k8s.io reader -n team-a -o json" {
		t.Fatalf("unexpected namespaced command: %s", got)
	}
	cluster, err := rbacResourceCommand("clusterrolebindings", "all", "admins")
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(cluster, " "); got != "get clusterrolebindings.rbac.authorization.k8s.io admins -o json" {
		t.Fatalf("unexpected cluster command: %s", got)
	}
}

func TestRBACResourceCommandRejectsScopeMismatch(t *testing.T) {
	if _, err := rbacResourceCommand("roles", "all", "reader"); err == nil {
		t.Fatal("expected namespaced single-resource query to require namespace")
	}
	if _, err := rbacResourceCommand("clusterroles", "default", "reader"); err == nil {
		t.Fatal("expected cluster resource to reject namespace")
	}
	if _, err := rbacResourceCommand("secrets", "default", "token"); err == nil {
		t.Fatal("expected non-RBAC resource to be rejected")
	}
}

func TestNamespacedRBACInventoryFiltersUnauthorizedNamespaces(t *testing.T) {
	previous := runRBACResourceQuery
	t.Cleanup(func() { runRBACResourceQuery = previous })
	called := 0
	runRBACResourceQuery = func(_ *http.Request, args []string) commandResult {
		called++
		if got := strings.Join(args, " "); got != "get roles.rbac.authorization.k8s.io -A -o json" {
			t.Fatalf("unexpected RBAC query: %s", got)
		}
		return commandResult{OK: true, Output: `{"kind":"RoleList","items":[
			{"kind":"Role","metadata":{"name":"reader","namespace":"team-a"}},
			{"kind":"Role","metadata":{"name":"editor","namespace":"team-b"}},
			{"kind":"Role","metadata":{"name":"system-reader","namespace":"kube-system"}}
		]}`}
	}
	identity := scopedIdentity("viewer", namespacePermission{ClusterID: "prod", Namespace: "team-a", Access: "viewer"})
	response := httptest.NewRecorder()
	rbacResources(response, requestAs(identity, http.MethodGet, "/api/rbac?resource=roles&namespace=all", "prod"))
	if response.Code != http.StatusOK || called != 1 {
		t.Fatalf("unexpected response: status=%d calls=%d body=%s", response.Code, called, response.Body.String())
	}
	var list struct {
		Items []struct {
			Metadata struct {
				Name string `json:"name"`
			} `json:"metadata"`
		} `json:"items"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 1 || list.Items[0].Metadata.Name != "reader" {
		t.Fatalf("unauthorized Role objects remained in response: %s", response.Body.String())
	}
}

func TestNamespacedRBACReadRejectsUnlistedNamespaceBeforeQuery(t *testing.T) {
	previous := runRBACResourceQuery
	t.Cleanup(func() { runRBACResourceQuery = previous })
	called := 0
	runRBACResourceQuery = func(_ *http.Request, _ []string) commandResult {
		called++
		return commandResult{OK: true, Output: `{}`}
	}
	identity := scopedIdentity("viewer", namespacePermission{ClusterID: "prod", Namespace: "team-a", Access: "viewer"})
	for _, namespace := range []string{"team-b", "kube-system"} {
		response := httptest.NewRecorder()
		rbacResources(response, requestAs(identity, http.MethodGet, "/api/rbac?resource=rolebindings&namespace="+namespace, "prod"))
		if response.Code != http.StatusForbidden || called != 0 {
			t.Fatalf("namespace %s: status=%d calls=%d body=%s", namespace, response.Code, called, response.Body.String())
		}
	}

	response := httptest.NewRecorder()
	rbacResources(response, requestAs(identity, http.MethodGet, "/api/rbac?resource=rolebindings&namespace=team-a", "prod"))
	if response.Code != http.StatusOK || called != 1 {
		t.Fatalf("granted namespace was not readable: status=%d calls=%d", response.Code, called)
	}
}

func TestParseRBACDiscovery(t *testing.T) {
	fixture := `pods po v1 true Pod [create delete get list watch] all
deployments deploy apps/v1 true Deployment [create delete get list patch update watch] all
clusterroles rbac.authorization.k8s.io/v1 false ClusterRole create,delete,get,list,patch,update,watch
bindings v1 true Binding [create]
malformed row`
	items := parseRBACDiscovery(fixture)
	if len(items) != 4 {
		t.Fatalf("items = %d, want 4: %+v", len(items), items)
	}
	if items[0].Name != "pods" || items[0].APIGroup != "" || items[0].APIVersion != "v1" || items[0].Version != "v1" || !items[0].Namespaced || items[0].Kind != "Pod" {
		t.Fatalf("unexpected core resource: %+v", items[0])
	}
	if items[1].APIGroup != "apps" || items[1].Version != "v1" || len(items[1].Verbs) != 7 {
		t.Fatalf("unexpected grouped resource: %+v", items[1])
	}
	if items[2].Namespaced || items[2].APIGroup != "rbac.authorization.k8s.io" {
		t.Fatalf("unexpected cluster resource: %+v", items[2])
	}
	if len(items[3].Verbs) != 1 || items[3].Verbs[0] != "create" {
		t.Fatalf("unexpected resource without short name: %+v", items[3])
	}
}

func TestRBACDiscoveryUsesSelectedClusterCache(t *testing.T) {
	rbacDiscoveryCache.Lock()
	previous := rbacDiscoveryCache.items
	rbacDiscoveryCache.items = map[string]rbacDiscoveryCacheEntry{
		"edge-a": {data: []byte(`{"items":[{"name":"widgets","apiGroup":"example.com"}]}`), updatedAt: time.Now()},
	}
	rbacDiscoveryCache.Unlock()
	t.Cleanup(func() {
		rbacDiscoveryCache.Lock()
		rbacDiscoveryCache.items = previous
		rbacDiscoveryCache.Unlock()
	})

	request := httptest.NewRequest(http.MethodGet, "/api/rbac/discovery", nil)
	request.Header.Set("X-Kubemanager-Cluster", "edge-a")
	response := httptest.NewRecorder()
	rbacDiscovery(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d: %s", response.Code, http.StatusOK, response.Body.String())
	}
	if got := strings.TrimSpace(response.Body.String()); got != `{"items":[{"name":"widgets","apiGroup":"example.com"}]}` {
		t.Fatalf("unexpected cached discovery: %s", got)
	}
}

func TestBuildSelfSubjectAccessReview(t *testing.T) {
	input := rbacAccessReviewRequest{Verb: "Get", Resource: "Pods", Namespace: "default", Name: "demo"}
	if reason := validateRBACAccessReview(input); reason != "" {
		t.Fatal(reason)
	}
	document := buildRBACReview(input)
	if document.Kind != "SelfSubjectAccessReview" {
		t.Fatalf("kind = %q", document.Kind)
	}
	attributes := document.Spec.ResourceAttributes
	if attributes.Verb != "get" || attributes.Resource != "pods" || attributes.Namespace != "default" || attributes.Name != "demo" {
		t.Fatalf("unexpected attributes: %+v", attributes)
	}
}

func TestBuildSubjectAccessReview(t *testing.T) {
	input := rbacAccessReviewRequest{
		Verb: "create", Resource: "deployments", APIGroup: "apps", Namespace: "team-a",
		User: "alice@example.test", Groups: []string{"developers", "system:authenticated"},
	}
	if reason := validateRBACAccessReview(input); reason != "" {
		t.Fatal(reason)
	}
	document := buildRBACReview(input)
	if document.Kind != "SubjectAccessReview" || document.Spec.User != input.User || len(document.Spec.Groups) != 2 {
		t.Fatalf("unexpected subject review: %+v", document)
	}
	payload, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	if len(payload) == 0 {
		t.Fatal("expected JSON payload")
	}
}

func TestValidateRBACAccessReviewRejectsUnsafeInput(t *testing.T) {
	tests := []rbacAccessReviewRequest{
		{Verb: "get pods", Resource: "pods"},
		{Verb: "get", Resource: "pods;delete"},
		{Verb: "get", Resource: "pods", APIGroup: "apps/evil"},
		{Verb: "get", Resource: "pods", User: "alice\nadmin"},
		{Verb: "get", Resource: "pods", Groups: []string{""}},
	}
	for _, input := range tests {
		if reason := validateRBACAccessReview(input); reason == "" {
			t.Errorf("expected input to be rejected: %+v", input)
		}
	}
}

func TestRBACAccessReviewRejectsOversizedBody(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/api/rbac/check", strings.NewReader(strings.Repeat("x", maxRBACReviewBody+1)))
	response := httptest.NewRecorder()
	rbacAccessReview(response, request)
	if response.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, want %d: %s", response.Code, http.StatusRequestEntityTooLarge, response.Body.String())
	}
}

func TestRBACAccessReviewRejectsUnknownFields(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/api/rbac/check", strings.NewReader(`{"verb":"get","resource":"pods","unexpected":true}`))
	response := httptest.NewRecorder()
	rbacAccessReview(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d: %s", response.Code, http.StatusBadRequest, response.Body.String())
	}
}
