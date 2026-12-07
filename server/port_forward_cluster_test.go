package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"
)

type roundTripperFunc func(*http.Request) (*http.Response, error)

func (fn roundTripperFunc) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func withPortForwardSessions(t *testing.T, sessions ...*portForwardSession) {
	t.Helper()
	portForwards.Lock()
	previous := portForwards.Items
	portForwards.Items = make(map[string]*portForwardSession, len(sessions))
	for _, session := range sessions {
		portForwards.Items[session.ID] = session
	}
	portForwards.Unlock()
	t.Cleanup(func() {
		portForwards.Lock()
		portForwards.Items = previous
		portForwards.Unlock()
	})
}

func forwardSession(id, owner, cluster, namespace string) *portForwardSession {
	done := make(chan struct{})
	close(done)
	return &portForwardSession{
		ID: id, OwnerID: owner, Cluster: cluster, Namespace: namespace,
		Service: "web", ServicePort: 80, LocalPort: 18080,
		Cmd: &exec.Cmd{}, Output: newBoundedBuffer(128), Done: done,
	}
}

func TestPortForwardSessionsRemainVisibleAcrossClusterSwitch(t *testing.T) {
	withPortForwardSessions(t,
		forwardSession("prod-session", "owner", "prod", "team-a"),
		forwardSession("staging-session", "owner", "staging", "team-b"),
		forwardSession("foreign-session", "other", "prod", "team-a"),
		forwardSession("ungranted-session", "owner", "private", "team-c"),
	)
	identity := scopedIdentity("editor",
		namespacePermission{ClusterID: "prod", Namespace: "team-a", Access: "editor"},
		namespacePermission{ClusterID: "staging", Namespace: "team-b", Access: "editor"},
	)
	identity.ID = "owner"
	request := requestAs(identity, http.MethodGet, "/api/port-forward", "staging")
	response := httptest.NewRecorder()
	portForwardAPI(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("GET returned %d: %s", response.Code, response.Body.String())
	}
	var result struct {
		Items []struct {
			ID      string `json:"id"`
			Cluster string `json:"cluster"`
		} `json:"items"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	got := make(map[string]string, len(result.Items))
	for _, item := range result.Items {
		got[item.ID] = item.Cluster
	}
	if len(got) != 2 || got["prod-session"] != "prod" || got["staging-session"] != "staging" {
		t.Fatalf("unexpected visible sessions after switch: %+v", got)
	}
}

func TestPortForwardStopUsesSessionClusterAfterSwitch(t *testing.T) {
	withPortForwardSessions(t, forwardSession("prod-session", "owner", "prod", "team-a"))
	identity := scopedIdentity("editor",
		namespacePermission{ClusterID: "prod", Namespace: "team-a", Access: "editor"},
		namespacePermission{ClusterID: "staging", Namespace: "team-b", Access: "viewer"},
	)
	identity.ID = "owner"
	request := requestAs(identity, http.MethodDelete, "/api/port-forward?id=prod-session", "staging")
	response := httptest.NewRecorder()
	portForwardAPI(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("stopping old cluster session returned %d: %s", response.Code, response.Body.String())
	}

	identity.NamespacePermissions[0].Access = "viewer"
	request = requestAs(identity, http.MethodDelete, "/api/port-forward?id=prod-session", "staging")
	response = httptest.NewRecorder()
	portForwardAPI(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("read-only grant exposed or stopped session: %d %s", response.Code, response.Body.String())
	}
}

func TestPortForwardProxyUsesStoredClusterAfterSwitch(t *testing.T) {
	previousTransport := http.DefaultTransport
	http.DefaultTransport = roundTripperFunc(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("X-Kubemanager-Cluster") != "" {
			t.Error("proxy forwarded selected cluster header to service")
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("backend ok"))}, nil
	})
	t.Cleanup(func() { http.DefaultTransport = previousTransport })
	session := forwardSession("prod-session", "owner", "prod", "team-a")
	withPortForwardSessions(t, session)
	identity := scopedIdentity("editor",
		namespacePermission{ClusterID: "prod", Namespace: "team-a", Access: "editor"},
		namespacePermission{ClusterID: "staging", Namespace: "team-b", Access: "editor"},
	)
	identity.ID = "owner"
	request := requestAs(identity, http.MethodGet, "/forward/prod-session/", "staging")
	response := httptest.NewRecorder()
	portForwardProxy(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), "backend ok") {
		t.Fatalf("old cluster proxy unavailable after switch: %d %s", response.Code, response.Body.String())
	}

	identity.NamespacePermissions = identity.NamespacePermissions[1:]
	request = requestAs(identity, http.MethodGet, "/forward/prod-session/", "staging")
	response = httptest.NewRecorder()
	portForwardProxy(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("proxy ignored revoked old cluster grant: %d %s", response.Code, response.Body.String())
	}

	identity.NamespacePermissions = []namespacePermission{{ClusterID: "prod", Namespace: "team-a", Access: "editor"}}
	identity.Role = "viewer"
	request = requestAs(identity, http.MethodGet, "/forward/prod-session/", "staging")
	response = httptest.NewRecorder()
	portForwardProxy(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("proxy ignored demoted platform role: %d %s", response.Code, response.Body.String())
	}
}
