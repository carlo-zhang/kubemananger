package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestResourceAuthorizationPolicy(t *testing.T) {
	tests := []struct {
		name       string
		method     string
		resource   string
		namespace  string
		namespaced bool
		scopeKnown bool
		all        bool
		want       int
	}{
		{name: "viewer deployment", method: http.MethodGet, resource: "deployments", namespace: "default", namespaced: true, want: 1},
		{name: "singular secret", method: http.MethodGet, resource: "secret", namespace: "default", namespaced: true, want: 2},
		{name: "plural secret", method: http.MethodGet, resource: "secrets", namespace: "default", namespaced: true, want: 2},
		{name: "secret GVR", method: http.MethodGet, resource: "v1/secrets", namespace: "default", namespaced: true, want: 2},
		{name: "secret resource version", method: http.MethodGet, resource: "secrets.v1", namespace: "default", namespaced: true, want: 2},
		{name: "all namespace secrets", method: http.MethodGet, resource: "secrets", namespace: "all", namespaced: true, all: true, want: 3},
		{name: "protected namespace read", method: http.MethodGet, resource: "pods", namespace: "kube-system", namespaced: true, want: 3},
		{name: "ordinary delete", method: http.MethodDelete, resource: "deployment", namespace: "default", namespaced: true, scopeKnown: true, want: 2},
		{name: "protected namespace delete", method: http.MethodDelete, resource: "deployment", namespace: "kubemanager-system", namespaced: true, scopeKnown: true, want: 3},
		{name: "RBAC delete", method: http.MethodDelete, resource: "roles.rbac.authorization.k8s.io", namespace: "default", namespaced: true, scopeKnown: true, want: 3},
		{name: "cluster scoped delete", method: http.MethodDelete, resource: "priorityclasses", namespaced: false, scopeKnown: true, want: 3},
		{name: "unknown scope delete", method: http.MethodDelete, resource: "widgets.example.io", namespace: "default", namespaced: true, scopeKnown: false, want: 3},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var got int
			if test.method == http.MethodGet {
				got = resourceReadMinimumRole(test.resource, test.namespace, test.all)
			} else {
				got = resourceMutationMinimumRole(test.resource, test.namespace, test.namespaced, test.scopeKnown)
			}
			if got != test.want {
				t.Fatalf("minimum role=%d, want %d", got, test.want)
			}
		})
	}
}

func TestEditorManifestAuthorization(t *testing.T) {
	tests := []struct {
		name    string
		role    string
		yaml    string
		allowed bool
	}{
		{name: "admin remains unrestricted", role: "admin", yaml: `apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: {name: platform-admin}
rules: []`, allowed: true},
		{name: "deployment defaults to default namespace", role: "editor", yaml: `apiVersion: apps/v1
kind: Deployment
metadata: {name: web}
spec: {selector: {matchLabels: {app: web}}, template: {metadata: {labels: {app: web}}, spec: {containers: [{name: web, image: nginx}]}}}`, allowed: true},
		{name: "ordinary namespaced custom resource", role: "editor", yaml: `apiVersion: example.io/v1
kind: Widget
metadata: {name: blue, namespace: team-a}
spec: {size: small}`, allowed: true},
		{name: "ordinary secret", role: "editor", yaml: `apiVersion: v1
kind: Secret
metadata: {name: app-token, namespace: team-a}
stringData: {token: test}`, allowed: true},
		{name: "viewer denied", role: "viewer", yaml: `apiVersion: v1
kind: ConfigMap
metadata: {name: sample, namespace: default}`, allowed: false},
		{name: "protected namespace", role: "editor", yaml: `apiVersion: apps/v1
kind: Deployment
metadata: {name: agent, namespace: kube-system}`, allowed: false},
		{name: "RBAC", role: "editor", yaml: `apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: {name: escalator, namespace: default}
rules: []`, allowed: false},
		{name: "namespace", role: "editor", yaml: `apiVersion: v1
kind: Namespace
metadata: {name: extra}`, allowed: false},
		{name: "node", role: "editor", yaml: `apiVersion: v1
kind: Node
metadata: {name: fake}`, allowed: false},
		{name: "persistent volume", role: "editor", yaml: `apiVersion: v1
kind: PersistentVolume
metadata: {name: data}`, allowed: false},
		{name: "storage class", role: "editor", yaml: `apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata: {name: fast}
provisioner: example.io/storage`, allowed: false},
		{name: "CRD", role: "editor", yaml: `apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: {name: widgets.example.io}`, allowed: false},
		{name: "admission webhook", role: "editor", yaml: `apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingWebhookConfiguration
metadata: {name: guard}`, allowed: false},
		{name: "unknown scope without namespace", role: "editor", yaml: `apiVersion: example.io/v1
kind: Widget
metadata: {name: blue}`, allowed: false},
		{name: "list wrapper", role: "editor", yaml: `apiVersion: v1
kind: List
metadata: {name: resources}
items: []`, allowed: false},
		{name: "platform managed secret", role: "editor", yaml: `apiVersion: v1
kind: Secret
metadata:
  name: remote-cluster
  namespace: default
  labels: {kubemanager.io/managed-cluster: "true"}`, allowed: false},
		{name: "multi document catches privileged second resource", role: "editor", yaml: `apiVersion: v1
kind: ConfigMap
metadata: {name: settings, namespace: default}
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata: {name: editor-admin}
roleRef: {apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: cluster-admin}
subjects: []`, allowed: false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := authorizeManifestForRole(test.role, []byte(test.yaml))
			if test.allowed && err != nil {
				t.Fatalf("unexpected rejection: %v", err)
			}
			if !test.allowed && err == nil {
				t.Fatal("expected manifest to be rejected")
			}
		})
	}
}

func TestSensitiveRoutesRequireExpectedRoles(t *testing.T) {
	tests := []struct {
		method string
		target string
		want   int
	}{
		{http.MethodGet, "/api/resource?kind=secrets&namespace=default&name=x", 2},
		{http.MethodGet, "/api/yaml?kind=v1/secrets&namespace=default&name=x", 2},
		{http.MethodGet, "/api/custom?resource=secrets.v1&namespace=all", 3},
		{http.MethodGet, "/api/logs?namespace=kube-system&name=x", 3},
		{http.MethodGet, "/api/terminal?namespace=kubemanager-system", 3},
		{http.MethodPost, "/api/node", 3},
		{http.MethodPost, "/api/helm", 3},
		{http.MethodDelete, "/api/helm-repos?name=stable", 3},
		{http.MethodPost, "/api/helm-release", 3},
		{http.MethodGet, "/api/clusters", 1},
		{http.MethodGet, "/api/rbac?namespace=kube-system", 1},
		{http.MethodPost, "/api/validate", 1},
	}
	for _, test := range tests {
		request := httptest.NewRequest(test.method, test.target, nil)
		if got := requiredRole(request); got != test.want {
			t.Errorf("%s %s: role=%d want=%d", test.method, test.target, got, test.want)
		}
	}
}

func TestProtectedNamespaceDefenseInDepth(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/api/logs", nil)
	request = request.WithContext(context.WithValue(request.Context(), authContextKey{}, platformIdentity{Role: "editor"}))
	response := httptest.NewRecorder()
	if requireNamespaceAccess(response, request, "kube-system") {
		t.Fatal("editor was allowed into protected namespace")
	}
	if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), "没有此操作权限") {
		t.Fatalf("unexpected response: %d %s", response.Code, response.Body.String())
	}

	request = request.WithContext(context.WithValue(request.Context(), authContextKey{}, platformIdentity{Role: "admin"}))
	if !requireNamespaceAccess(httptest.NewRecorder(), request, "kube-system") {
		t.Fatal("admin was rejected from protected namespace")
	}
}

func TestTerminalWebSocketRequiresExplicitSameOrigin(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "http://kubemanager.local/api/terminal", nil)
	request.Host = "kubemanager.local"
	if webSocketSameOrigin(request) {
		t.Fatal("websocket without Origin was accepted")
	}
	request.Header.Set("Origin", "https://attacker.example")
	if webSocketSameOrigin(request) {
		t.Fatal("cross-origin websocket was accepted")
	}
	request.Header.Set("Origin", "http://kubemanager.local")
	if !webSocketSameOrigin(request) {
		t.Fatal("same-origin websocket was rejected")
	}
}
