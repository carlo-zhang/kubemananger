package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestPortForwardProxyStripsCredentialsAndIsolatesResponse(t *testing.T) {
	backendURL, err := url.Parse("http://127.0.0.1:12345")
	if err != nil {
		t.Fatal(err)
	}
	proxy := newIsolatedPortForwardProxy(backendURL)
	request := httptest.NewRequest(http.MethodGet, "http://kubemanager.local/dashboard", nil)
	request.Header.Set("Cookie", "kubemanager_session=secret; app=value")
	request.Header.Set("Authorization", "Bearer platform-token")
	request.Header.Set("X-Kubemanager-Cluster", "prod")
	proxy.Director(request)
	if request.URL.Host != backendURL.Host || request.Header.Get("Cookie") != "" || request.Header.Get("Authorization") != "" || request.Header.Get("X-Kubemanager-Cluster") != "" {
		t.Fatalf("target request retained platform credentials: url=%s headers=%#v", request.URL, request.Header)
	}

	response := &http.Response{Header: make(http.Header)}
	response.Header.Add("Set-Cookie", "kubemanager_session=attacker; Path=/")
	response.Header.Set("Clear-Site-Data", `"cookies"`)
	response.Header.Set("Content-Security-Policy", "sandbox allow-same-origin")
	if err = proxy.ModifyResponse(response); err != nil {
		t.Fatal(err)
	}
	if cookies := response.Cookies(); len(cookies) != 0 {
		t.Fatalf("target Set-Cookie escaped proxy: %+v", cookies)
	}
	if response.Header.Get("Clear-Site-Data") != "" {
		t.Fatal("target Clear-Site-Data escaped proxy")
	}
	policy := response.Header.Get("Content-Security-Policy")
	if !strings.Contains(policy, "sandbox") || strings.Contains(policy, "allow-same-origin") {
		t.Fatalf("forwarded document was not isolated: %q", policy)
	}
	if response.Header.Get("X-Content-Type-Options") != "nosniff" || response.Header.Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing isolation headers: %#v", response.Header)
	}
}

func TestTerminalRejectsForeignWebSocketOrigin(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "http://kubemanager.local/api/terminal?namespace=default&pod=demo&container=app&shell=/bin/sh", nil)
	request.Host = "kubemanager.local"
	request.Header.Set("Origin", "http://forwarded.example")
	request.Header.Set("Upgrade", "websocket")
	request.Header.Set("Connection", "Upgrade")
	request.Header.Set("Sec-WebSocket-Version", "13")
	request.Header.Set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
	response := httptest.NewRecorder()

	terminal(response, request)

	if response.Code != http.StatusForbidden {
		t.Fatalf("foreign websocket origin was accepted: %d %s", response.Code, response.Body.String())
	}
}
