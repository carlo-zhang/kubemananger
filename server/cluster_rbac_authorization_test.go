package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func fakeClusterRBACReviews(t *testing.T, grants map[string]bool) {
	t.Helper()
	previousReview := runClusterRBACReview
	previousLookup := runClusterRBACLookup
	t.Cleanup(func() {
		runClusterRBACReview = previousReview
		runClusterRBACLookup = previousLookup
	})
	runClusterRBACReview = func(_ *http.Request, payload []byte) commandResult {
		var review rbacReviewDocument
		if json.Unmarshal(payload, &review) != nil || review.Kind != "SubjectAccessReview" || review.Spec.User != "kubemanager:alice" {
			t.Errorf("authorization did not review the platform user's Kubernetes principal: %s", payload)
			return commandResult{Error: "invalid review"}
		}
		attributes := review.Spec.ResourceAttributes
		if attributes.Group != clusterRBACAPIGroup {
			t.Errorf("unexpected API group: %q", attributes.Group)
		}
		key := attributes.Resource + ":" + attributes.Verb + ":" + attributes.Name
		review.Status.Allowed = grants[key]
		output, _ := json.Marshal(review)
		return commandResult{OK: true, Output: string(output)}
	}
	runClusterRBACLookup = func(_ *http.Request, _, _ string) commandResult {
		return commandResult{OK: true}
	}
}

func TestClusterRBACReadRequiresMatchingUserVerb(t *testing.T) {
	grants := map[string]bool{"clusterroles:list:": true}
	fakeClusterRBACReviews(t, grants)
	identity := platformIdentity{Role: "viewer", Username: "Alice"}
	list := requestAs(identity, http.MethodGet, "/api/rbac?resource=clusterroles", "in-cluster")
	if !authorizeResourceRead(httptest.NewRecorder(), list, "clusterroles", "", false) {
		t.Fatal("list grant was ignored")
	}
	get := requestAs(identity, http.MethodGet, "/api/resource?kind=clusterroles&name=editors", "in-cluster")
	response := httptest.NewRecorder()
	if authorizeResourceRead(response, get, "clusterroles", "", false) || response.Code != http.StatusForbidden {
		t.Fatalf("list grant incorrectly allowed get: %d %s", response.Code, response.Body.String())
	}
	grants["clusterroles:get:editors"] = true
	if !authorizeResourceRead(httptest.NewRecorder(), get, "clusterroles", "", false) {
		t.Fatal("named get grant was ignored")
	}
	binding := requestAs(identity, http.MethodGet, "/api/rbac?resource=clusterrolebindings", "in-cluster")
	response = httptest.NewRecorder()
	rbacResources(response, binding)
	if response.Code != http.StatusForbidden {
		t.Fatalf("direct RBAC list bypassed authorization: %d %s", response.Code, response.Body.String())
	}
}

func TestClusterRBACWritesRequireEscalateOrBind(t *testing.T) {
	grants := map[string]bool{
		"clusterroles:create:":        true,
		"clusterrolebindings:create:": true,
	}
	fakeClusterRBACReviews(t, grants)
	request := requestAs(platformIdentity{Role: "viewer", Username: "Alice"}, http.MethodPost, "/api/apply", "prod")
	if clusterRBACActionAllowed(request, "clusterroles", "create", "editors", "") {
		t.Fatal("create without escalate was allowed through the privileged ServiceAccount")
	}
	grants["clusterroles:escalate:editors"] = true
	if !clusterRBACActionAllowed(request, "clusterroles", "create", "editors", "") {
		t.Fatal("create plus escalate was rejected")
	}
	if clusterRBACActionAllowed(request, "clusterrolebindings", "create", "alice-editors", "editors") {
		t.Fatal("binding create without bind was allowed")
	}
	grants["clusterroles:bind:other-role"] = true
	if clusterRBACActionAllowed(request, "clusterrolebindings", "create", "alice-editors", "editors") {
		t.Fatal("bind permission for another role was accepted")
	}
	grants["clusterroles:bind:editors"] = true
	if !clusterRBACActionAllowed(request, "clusterrolebindings", "create", "alice-editors", "editors") {
		t.Fatal("binding create and named bind grant was rejected")
	}
	deleteRequest := requestAs(platformIdentity{Role: "viewer", Username: "Alice"}, http.MethodDelete, "/api/resource?kind=clusterroles&name=editors", "prod")
	response := httptest.NewRecorder()
	if authorizeResourceMutation(response, deleteRequest, "clusterroles", "", false, true) {
		t.Fatal("create/escalate grants incorrectly allowed delete")
	}
	grants["clusterroles:delete:editors"] = true
	if !authorizeResourceMutation(httptest.NewRecorder(), deleteRequest, "clusterroles", "", false, true) {
		t.Fatal("delete grant was ignored")
	}
}

func TestClusterRBACCreateIgnoresResourceNameGrant(t *testing.T) {
	grants := map[string]bool{
		"clusterroles:create:editors":   true,
		"clusterroles:escalate:editors": true,
	}
	fakeClusterRBACReviews(t, grants)
	request := requestAs(platformIdentity{Role: "viewer", Username: "Alice"}, http.MethodPost, "/api/apply", "prod")
	if clusterRBACActionAllowed(request, "clusterroles", "create", "editors", "") {
		t.Fatal("a named create SAR must not authorize a Kubernetes create request")
	}
	grants["clusterroles:create:"] = true
	if !clusterRBACActionAllowed(request, "clusterroles", "create", "editors", "") {
		t.Fatal("unrestricted create and named escalate should authorize creation")
	}
}

func TestClusterRBACManifestAuthorizationAndMixedDocuments(t *testing.T) {
	grants := map[string]bool{
		"clusterroles:create:":          true,
		"clusterroles:escalate:editors": true,
	}
	fakeClusterRBACReviews(t, grants)
	request := requestAs(platformIdentity{Role: "viewer", Username: "Alice"}, http.MethodPost, "/api/apply", "prod")
	manifest := []byte("apiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRole\nmetadata:\n  name: editors\nrules: []\n")
	if !authorizeManifestMutation(httptest.NewRecorder(), request, manifest) {
		t.Fatal("viewer with create and escalate grants could not create ClusterRole")
	}
	mixed := append(append([]byte{}, manifest...), []byte("---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ignored\n")...)
	response := httptest.NewRecorder()
	if authorizeManifestMutation(response, request, mixed) || response.Code != http.StatusForbidden {
		t.Fatalf("cluster RBAC grant authorized unrelated manifest: %d %s", response.Code, response.Body.String())
	}
	runClusterRBACLookup = func(_ *http.Request, _, _ string) commandResult {
		return commandResult{OK: true, Output: `{"metadata":{"name":"editors"}}`}
	}
	response = httptest.NewRecorder()
	if authorizeManifestMutation(response, request, manifest) || response.Code != http.StatusForbidden {
		t.Fatal("create grant incorrectly authorized patching an existing ClusterRole")
	}
	grants["clusterroles:patch:editors"] = true
	if !authorizeManifestMutation(httptest.NewRecorder(), request, manifest) {
		t.Fatal("patch plus escalate grant was rejected")
	}
}

func TestClusterRoleBindingManifestChecksReferencedRole(t *testing.T) {
	grants := map[string]bool{"clusterrolebindings:create:": true}
	fakeClusterRBACReviews(t, grants)
	request := requestAs(platformIdentity{Role: "viewer", Username: "Alice"}, http.MethodPost, "/api/validate", "prod")
	manifest := []byte("apiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRoleBinding\nmetadata:\n  name: alice-editors\nroleRef:\n  apiGroup: rbac.authorization.k8s.io\n  kind: ClusterRole\n  name: editors\nsubjects: []\n")
	response := httptest.NewRecorder()
	if authorizeManifestMutation(response, request, manifest) || response.Code != http.StatusForbidden {
		t.Fatal("ClusterRoleBinding manifest bypassed bind permission")
	}
	grants["clusterroles:bind:editors"] = true
	if !authorizeManifestMutation(httptest.NewRecorder(), request, manifest) {
		t.Fatal("named bind grant was not accepted")
	}
	invalid := []byte(strings.Replace(string(manifest), "  name: editors\nsubjects", "  name: \nsubjects", 1))
	response = httptest.NewRecorder()
	if authorizeManifestMutation(response, request, invalid) || response.Code != http.StatusBadRequest {
		t.Fatal("missing roleRef.name was not rejected")
	}
}

func TestValidateAndApplyDenyUnboundClusterRoleBeforeKubectl(t *testing.T) {
	fakeClusterRBACReviews(t, map[string]bool{})
	manifest := "apiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRole\nmetadata:\n  name: editors\nrules: []\n"
	for _, endpoint := range []struct {
		path    string
		handler http.HandlerFunc
	}{
		{"/api/apply", applyYAML},
		{"/api/validate", validateYAML},
	} {
		request := requestAs(platformIdentity{Role: "viewer", Username: "Alice"}, http.MethodPost, endpoint.path, "prod")
		request.Body = io.NopCloser(strings.NewReader(manifest))
		response := httptest.NewRecorder()
		endpoint.handler(response, request)
		if response.Code != http.StatusForbidden {
			t.Errorf("%s reached privileged kubectl without RBAC grant: %d %s", endpoint.path, response.Code, response.Body.String())
		}
	}
}

func TestClusterRBACCapabilitiesFailClosed(t *testing.T) {
	fakeClusterRBACReviews(t, map[string]bool{"clusterroles:list:": true, "clusterroles:create:": true})
	request := requestAs(platformIdentity{Role: "viewer", Username: "Alice"}, http.MethodGet, "/api/rbac/capabilities", "prod")
	response := httptest.NewRecorder()
	clusterRBACCapabilities(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("capability request failed: %d %s", response.Code, response.Body.String())
	}
	var body struct {
		ClusterID string                     `json:"clusterId"`
		Resources map[string]map[string]bool `json:"resources"`
	}
	if json.Unmarshal(response.Body.Bytes(), &body) != nil || body.ClusterID != "prod" || !body.Resources["clusterroles"]["list"] || !body.Resources["clusterroles"]["create"] || body.Resources["clusterroles"]["escalate"] || body.Resources["clusterrolebindings"]["list"] {
		t.Fatalf("capabilities are not scoped or fail-closed: %s", response.Body.String())
	}
	runClusterRBACReview = func(_ *http.Request, _ []byte) commandResult { return commandResult{Error: "SAR unavailable"} }
	if clusterRBACActionAllowed(request, "clusterroles", "list", "", "") {
		t.Fatal("SAR failure granted cluster RBAC access")
	}
	admin := requestAs(platformIdentity{Role: "admin"}, http.MethodGet, "/api/rbac/capabilities", "prod")
	response = httptest.NewRecorder()
	clusterRBACCapabilities(response, admin)
	if json.Unmarshal(response.Body.Bytes(), &body) != nil || !body.Resources["clusterroles"]["create"] || !body.Resources["clusterrolebindings"]["delete"] {
		t.Fatalf("platform administrator lost cluster RBAC access: %s", response.Body.String())
	}
}
