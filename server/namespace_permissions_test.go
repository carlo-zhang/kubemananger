package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func scopedIdentity(role string, permissions ...namespacePermission) platformIdentity {
	return platformIdentity{ID: "user-1", Role: role, NamespacePermissions: permissions}
}

func requestAs(identity platformIdentity, method, target, cluster string) *http.Request {
	request := httptest.NewRequest(method, target, nil)
	if cluster != "" {
		request.Header.Set("X-Kubemanager-Cluster", cluster)
	}
	return request.WithContext(context.WithValue(request.Context(), authContextKey{}, identity))
}

func TestNamespacePermissionReadWriteAndClusterBoundaries(t *testing.T) {
	identity := scopedIdentity("editor",
		namespacePermission{ClusterID: "prod", Namespace: "team-a", Access: "editor"},
		namespacePermission{ClusterID: "prod", Namespace: "team-b", Access: "viewer"},
	)

	for _, test := range []struct {
		cluster, namespace string
		write              bool
		want               bool
	}{
		{cluster: "prod", namespace: "team-a", write: false, want: true},
		{cluster: "prod", namespace: "team-a", write: true, want: true},
		{cluster: "prod", namespace: "team-b", write: false, want: true},
		{cluster: "prod", namespace: "team-b", write: true, want: false},
		{cluster: "prod", namespace: "team-c", write: false, want: false},
		{cluster: "staging", namespace: "team-a", write: false, want: false},
	} {
		if got := namespacePermissionAllows(identity, test.cluster, test.namespace, test.write); got != test.want {
			t.Errorf("cluster=%s namespace=%s write=%t: got %t want %t", test.cluster, test.namespace, test.write, got, test.want)
		}
	}
	if !clusterPermissionAllows(identity, "prod") || clusterPermissionAllows(identity, "staging") {
		t.Fatal("cluster visibility did not follow namespace grants")
	}
}

func TestScopedAllNamespaceInventoryIsAllowedThenFiltered(t *testing.T) {
	identity := scopedIdentity("viewer", namespacePermission{ClusterID: "prod", Namespace: "team-a", Access: "viewer"})
	request := requestAs(identity, http.MethodGet, "/api/custom?resource=networkpolicies&namespace=all", "prod")
	response := httptest.NewRecorder()
	if !authorizeResourceRead(response, request, "networkpolicies", "all", true) {
		t.Fatalf("scoped all-namespace read was rejected: %d %s", response.Code, response.Body.String())
	}

	unscoped := requestAs(platformIdentity{Role: "viewer"}, http.MethodGet, "/api/custom?resource=networkpolicies&namespace=all", "prod")
	unscopedResponse := httptest.NewRecorder()
	if authorizeResourceRead(unscopedResponse, unscoped, "networkpolicies", "all", true) {
		t.Fatal("unscoped viewer was allowed an unfiltered all-namespace inventory")
	}
	if unscopedResponse.Code != http.StatusForbidden {
		t.Fatalf("unexpected unscoped response: %d %s", unscopedResponse.Code, unscopedResponse.Body.String())
	}
}

func TestScopedMutationHonorsViewerAndEditorGrants(t *testing.T) {
	identity := scopedIdentity("editor",
		namespacePermission{ClusterID: "prod", Namespace: "read-only", Access: "viewer"},
		namespacePermission{ClusterID: "prod", Namespace: "writeable", Access: "editor"},
	)
	for _, test := range []struct {
		namespace string
		allowed   bool
	}{
		{namespace: "read-only", allowed: false},
		{namespace: "writeable", allowed: true},
		{namespace: "not-granted", allowed: false},
	} {
		request := requestAs(identity, http.MethodDelete, "/api/resource?kind=deployment&namespace="+test.namespace+"&name=web", "prod")
		response := httptest.NewRecorder()
		got := authorizeResourceMutation(response, request, "deployment", test.namespace, true, true)
		if got != test.allowed {
			t.Errorf("namespace %s allowed=%t want %t (%d %s)", test.namespace, got, test.allowed, response.Code, response.Body.String())
		}
	}
}

func TestScopedManifestCannotCrossGrant(t *testing.T) {
	identity := scopedIdentity("editor", namespacePermission{ClusterID: "prod", Namespace: "team-a", Access: "editor"})
	manifest := `apiVersion: v1
kind: ConfigMap
metadata:
  name: settings
  namespace: team-b
`
	request := requestAs(identity, http.MethodPost, "/api/apply", "prod")
	response := httptest.NewRecorder()
	if authorizeManifestMutation(response, request, []byte(manifest)) {
		t.Fatal("manifest targeting an ungranted namespace was allowed")
	}
	if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), "team-b") {
		t.Fatalf("unexpected response: %d %s", response.Code, response.Body.String())
	}
}

func TestKubernetesListFilteringHidesOtherAndProtectedNamespaces(t *testing.T) {
	identity := scopedIdentity("viewer", namespacePermission{ClusterID: "prod", Namespace: "*", Access: "viewer"})
	raw := []byte(`{"apiVersion":"v1","kind":"PodList","items":[
{"kind":"Pod","metadata":{"name":"web","namespace":"team-a"}},
{"kind":"Pod","metadata":{"name":"dns","namespace":"kube-system"}},
{"kind":"Node","metadata":{"name":"worker-1"}}
]}`)
	filtered, err := filterKubernetesList(raw, identity, "prod")
	if err != nil {
		t.Fatal(err)
	}
	var list struct {
		Items []struct {
			Metadata struct {
				Name string `json:"name"`
			} `json:"metadata"`
		} `json:"items"`
	}
	if err = json.Unmarshal(filtered, &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 1 || list.Items[0].Metadata.Name != "web" {
		t.Fatalf("unexpected filtered list: %s", filtered)
	}
}

func TestWildcardMetricsFilterExcludesProtectedNamespaces(t *testing.T) {
	identity := scopedIdentity("viewer", namespacePermission{ClusterID: "prod", Namespace: "*", Access: "viewer"})
	output := "team-a web app 10m 20Mi\nkube-system dns coredns 5m 10Mi\n"
	got := filterPodMetricsOutput(output, identity, "prod")
	if !strings.Contains(got, "team-a web") || strings.Contains(got, "kube-system") {
		t.Fatalf("unexpected metrics output: %q", got)
	}
}

func TestManagedClusterFiltering(t *testing.T) {
	items := []managedClusterInfo{{ID: "in-cluster"}, {ID: "prod"}, {ID: "staging"}}
	identity := scopedIdentity("viewer", namespacePermission{ClusterID: "prod", Namespace: "team-a", Access: "viewer"})
	visible := filterManagedClustersForIdentity(items, identity)
	if len(visible) != 1 || visible[0].ID != "prod" {
		t.Fatalf("unexpected visible clusters: %+v", visible)
	}
	if got := filterManagedClustersForIdentity(items, platformIdentity{Role: "admin"}); len(got) != len(items) {
		t.Fatalf("admin cluster list was filtered: %+v", got)
	}
}

func TestPortForwardSessionUsesStoredClusterAndOwner(t *testing.T) {
	owner := scopedIdentity("editor", namespacePermission{ClusterID: "prod", Namespace: "team-a", Access: "editor"})
	owner.ID = "owner"
	session := &portForwardSession{OwnerID: "owner", Cluster: "prod", Namespace: "team-a"}
	if !portForwardSessionAllowed(owner, session) {
		t.Fatal("session owner with matching grant was rejected")
	}
	other := owner
	other.ID = "other"
	if portForwardSessionAllowed(other, session) {
		t.Fatal("another user was allowed to reuse the owner's port-forward session")
	}
	wrongCluster := owner
	wrongCluster.NamespacePermissions = []namespacePermission{{ClusterID: "staging", Namespace: "team-a", Access: "editor"}}
	if portForwardSessionAllowed(wrongCluster, session) {
		t.Fatal("session cluster was not checked against the user's grants")
	}
	if !portForwardSessionAllowed(platformIdentity{ID: "admin", Role: "admin"}, session) {
		t.Fatal("administrator was rejected from a managed session")
	}
}

func TestScopeAdministrationAndClusterShellAreAdminOnly(t *testing.T) {
	for _, test := range []struct {
		method, target string
		want           int
	}{
		{method: http.MethodGet, target: "/api/platform-role-templates", want: 1},
		{method: http.MethodGet, target: "/api/platform-user-permissions?userId=u1", want: 3},
		{method: http.MethodPut, target: "/api/platform-user-permissions?userId=u1", want: 3},
		{method: http.MethodGet, target: "/api/cluster-terminal", want: 3},
	} {
		request := httptest.NewRequest(test.method, test.target, nil)
		if got := requiredRole(request); got != test.want {
			t.Errorf("%s %s required role=%d want %d", test.method, test.target, got, test.want)
		}
	}
}

func TestClusterTerminalRejectsNonAdminAndMissingOrigin(t *testing.T) {
	viewerRequest := requestAs(platformIdentity{Role: "viewer"}, http.MethodGet, "http://kubemanager.local/api/cluster-terminal", "in-cluster")
	viewerResponse := httptest.NewRecorder()
	clusterTerminal(viewerResponse, viewerRequest)
	if viewerResponse.Code != http.StatusForbidden {
		t.Fatalf("viewer cluster shell response=%d %s", viewerResponse.Code, viewerResponse.Body.String())
	}

	adminRequest := requestAs(platformIdentity{Role: "admin"}, http.MethodGet, "http://kubemanager.local/api/cluster-terminal", "in-cluster")
	adminResponse := httptest.NewRecorder()
	clusterTerminal(adminResponse, adminRequest)
	if adminResponse.Code != http.StatusForbidden || !strings.Contains(adminResponse.Body.String(), "origin") {
		t.Fatalf("origin-less admin shell response=%d %s", adminResponse.Code, adminResponse.Body.String())
	}
}
