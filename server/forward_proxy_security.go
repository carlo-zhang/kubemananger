package main

import (
	"net/http"
	"net/http/httputil"
	"net/url"
)

// A forwarded application is untrusted content. It is currently exposed below
// the kubemanager origin, so it must not receive platform credentials or run in
// the platform's origin. The CSP sandbox deliberately omits allow-same-origin:
// browser code in the forwarded document therefore receives an opaque origin.
const portForwardSandboxPolicy = "sandbox allow-downloads allow-forms allow-modals allow-popups allow-scripts; default-src * data: blob:; script-src * 'unsafe-inline' 'unsafe-eval' blob:; style-src * 'unsafe-inline'; img-src * data: blob:; font-src * data:; connect-src * ws: wss:; frame-ancestors 'none'"

func newIsolatedPortForwardProxy(target *url.URL) *httputil.ReverseProxy {
	proxy := httputil.NewSingleHostReverseProxy(target)
	director := proxy.Director
	proxy.Director = func(request *http.Request) {
		director(request)
		stripPortForwardCredentials(request.Header)
	}
	proxy.ModifyResponse = isolatePortForwardResponse
	return proxy
}

func stripPortForwardCredentials(header http.Header) {
	for _, name := range []string{
		"Cookie",
		"Authorization",
		"Proxy-Authorization",
		"X-Kubemanager-Cluster",
		"X-Forwarded-User",
		"Forwarded",
		"X-Forwarded-Host",
	} {
		header.Del(name)
	}
}

func isolatePortForwardResponse(response *http.Response) error {
	// A target service must not create, replace or clear cookies on the
	// kubemanager origin. Clear-Site-Data is equally dangerous on a shared
	// origin because it can remove platform state.
	response.Header.Del("Set-Cookie")
	response.Header.Del("Clear-Site-Data")
	response.Header.Del("Content-Security-Policy")
	response.Header.Del("Content-Security-Policy-Report-Only")
	response.Header.Set("Content-Security-Policy", portForwardSandboxPolicy)
	response.Header.Set("Referrer-Policy", "no-referrer")
	response.Header.Set("X-Content-Type-Options", "nosniff")
	response.Header.Set("Cross-Origin-Opener-Policy", "same-origin")
	response.Header.Set("Cross-Origin-Resource-Policy", "same-origin")
	response.Header.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
	return nil
}
