package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestYAMLEndpointsRejectOversizedDocuments(t *testing.T) {
	for _, test := range []struct {
		name    string
		handler http.HandlerFunc
	}{
		{name: "apply", handler: applyYAML},
		{name: "validate", handler: validateYAML},
	} {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, "/api/"+test.name, strings.NewReader(strings.Repeat("x", maxYAMLDocumentBytes+1)))
			response := httptest.NewRecorder()

			test.handler(response, request)

			if response.Code != http.StatusRequestEntityTooLarge {
				t.Fatalf("expected %d, got %d: %s", http.StatusRequestEntityTooLarge, response.Code, response.Body.String())
			}
			var result commandResult
			if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
				t.Fatalf("decode response: %v", err)
			}
			if result.Error != "YAML 不能超过 2 MiB" {
				t.Fatalf("unexpected error: %q", result.Error)
			}
		})
	}
}

func TestFormatManifestDocumentDefaultsToBlockYAML(t *testing.T) {
	input := []byte("apiVersion: v1\nkind: ConfigMap\nmetadata: {name: first}\ndata: {mode: production}\n---\napiVersion: v1\nkind: Secret\nmetadata: {name: second}\nstringData: {token: demo}\n")
	formatted, err := formatManifestDocument(input, "yaml")
	if err != nil {
		t.Fatalf("format YAML: %v", err)
	}
	for _, expected := range []string{"kind: ConfigMap", "metadata:\n  name: first", "\n---\n", "kind: Secret"} {
		if !strings.Contains(formatted, expected) {
			t.Fatalf("formatted YAML missing %q:\n%s", expected, formatted)
		}
	}
	if strings.HasPrefix(strings.TrimSpace(formatted), "{") || strings.Contains(formatted, "metadata: {") {
		t.Fatalf("confirmation must use block YAML, got:\n%s", formatted)
	}
}

func TestFormatManifestDocumentRoundTripsMultipleDocumentsThroughJSON(t *testing.T) {
	input := []byte("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: first\n---\napiVersion: v1\nkind: Secret\nmetadata:\n  name: second\n")
	jsonText, err := formatManifestDocument(input, "json")
	if err != nil {
		t.Fatalf("format JSON: %v", err)
	}
	var documents []map[string]any
	if err := json.Unmarshal([]byte(jsonText), &documents); err != nil {
		t.Fatalf("decode formatted JSON: %v\n%s", err, jsonText)
	}
	if len(documents) != 2 || documents[0]["kind"] != "ConfigMap" || documents[1]["kind"] != "Secret" {
		t.Fatalf("unexpected JSON documents: %#v", documents)
	}
	yamlText, err := formatManifestDocument([]byte(jsonText), "yaml")
	if err != nil {
		t.Fatalf("convert JSON list back to YAML: %v", err)
	}
	if strings.Count(yamlText, "\n---\n") != 1 {
		t.Fatalf("multi-document boundary was not preserved:\n%s", yamlText)
	}
	normalized, err := normalizeJSONDocumentList([]byte(jsonText))
	if err != nil {
		t.Fatalf("normalize JSON list: %v", err)
	}
	if strings.Count(string(normalized), "\n---\n") != 1 {
		t.Fatalf("JSON apply payload was not split into documents:\n%s", normalized)
	}
}

func TestClusterIDFromRequestUsesQueryFallback(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/api/metrics-snapshot?cluster=edge-a", nil)
	if got := clusterIDFromRequest(request); got != "edge-a" {
		t.Fatalf("expected query cluster, got %q", got)
	}
	request.Header.Set("X-Kubemanager-Cluster", "header-cluster")
	if got := clusterIDFromRequest(request); got != "header-cluster" {
		t.Fatalf("expected header cluster to win, got %q", got)
	}
}

func TestCompactSummaryResourceRemovesCRDSchema(t *testing.T) {
	raw := json.RawMessage(`{
		"apiVersion":"apiextensions.k8s.io/v1",
		"kind":"CustomResourceDefinition",
		"metadata":{
			"name":"widgets.example.com",
			"uid":"example-uid",
			"creationTimestamp":"2026-12-05T00:00:00Z",
			"labels":{"app":"demo"},
			"managedFields":[{"manager":"kubectl"}]
		},
		"spec":{
			"group":"example.com",
			"scope":"Namespaced",
			"names":{"plural":"widgets","singular":"widget","kind":"Widget","shortNames":["wd"]},
			"versions":[{
				"name":"v1","served":true,"storage":true,
				"schema":{"openAPIV3Schema":{"type":"object","properties":{"spec":{"type":"object"}}}},
				"additionalPrinterColumns":[{"name":"Ready","jsonPath":".status.ready"}]
			}]
		},
		"status":{"storedVersions":["v1"]}
	}`)

	compact, err := compactSummaryResource(raw, "CustomResourceDefinition")
	if err != nil {
		t.Fatalf("compact CRD: %v", err)
	}
	text := string(compact)
	for _, omitted := range []string{"openAPIV3Schema", "managedFields", "additionalPrinterColumns", "storedVersions"} {
		if strings.Contains(text, omitted) {
			t.Fatalf("compact CRD still contains %q: %s", omitted, text)
		}
	}
	for _, retained := range []string{"widgets.example.com", "example.com", "Namespaced", "Widget", "widgets", `"name":"v1"`, `"served":true`, `"storage":true`, `"app":"demo"`} {
		if !strings.Contains(text, retained) {
			t.Fatalf("compact CRD lost %q: %s", retained, text)
		}
	}
	if len(compact) >= len(raw) {
		t.Fatalf("expected compact object to shrink: before=%d after=%d", len(raw), len(compact))
	}
}

func TestCompactSummaryResourceLeavesOtherKindsUntouched(t *testing.T) {
	raw := json.RawMessage(`{"apiVersion":"v1","kind":"Pod","metadata":{"name":"demo"},"spec":{"containers":[]}}`)
	compact, err := compactSummaryResource(raw, "Pod")
	if err != nil {
		t.Fatalf("compact Pod: %v", err)
	}
	if string(compact) != string(raw) {
		t.Fatalf("non-CRD resource changed: %s", compact)
	}
}

func TestCompactCRDInventoryBuildsListWithoutSchemas(t *testing.T) {
	input := strings.Join([]string{
		"widgets.example.com\t2026-12-05T00:00:00Z\texample.com\tNamespaced\twidgets\twidget\tWidget\tWidgetList\tv1:true:true,v1beta1:false:false,",
		"clusters.platform.example\t2026-12-05T00:01:00Z\tplatform.example\tCluster\tclusters\tcluster\tManagedCluster\tManagedClusterList\tv1:true:true,",
	}, "\n")

	items, err := compactCRDInventory([]byte(input))
	if err != nil {
		t.Fatalf("parse compact CRD inventory: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("expected 2 CRDs, got %d", len(items))
	}
	var first struct {
		Metadata struct {
			Name string `json:"name"`
		} `json:"metadata"`
		Spec struct {
			Group    string                        `json:"group"`
			Scope    string                        `json:"scope"`
			Names    struct{ Kind, Plural string } `json:"names"`
			Versions []struct {
				Name            string `json:"name"`
				Served, Storage bool
			} `json:"versions"`
		} `json:"spec"`
	}
	if err = json.Unmarshal(items[0], &first); err != nil {
		t.Fatalf("decode compact CRD: %v", err)
	}
	if first.Metadata.Name != "widgets.example.com" || first.Spec.Group != "example.com" || first.Spec.Scope != "Namespaced" || first.Spec.Names.Kind != "Widget" || first.Spec.Names.Plural != "widgets" {
		t.Fatalf("unexpected compact CRD: %+v", first)
	}
	if len(first.Spec.Versions) != 2 || !first.Spec.Versions[0].Served || !first.Spec.Versions[0].Storage || first.Spec.Versions[1].Served || first.Spec.Versions[1].Storage {
		t.Fatalf("unexpected versions: %+v", first.Spec.Versions)
	}
	if strings.Contains(string(items[0]), "schema") || strings.Contains(string(items[0]), "openAPIV3Schema") {
		t.Fatalf("compact inventory unexpectedly contains schema: %s", items[0])
	}
}

func TestCompactCRDInventoryRejectsMalformedRows(t *testing.T) {
	if _, err := compactCRDInventory([]byte("widgets.example.com\texample.com")); err == nil {
		t.Fatal("expected malformed compact inventory to fail")
	}
	invalidVersion := "widgets.example.com\t2026-12-05T00:00:00Z\texample.com\tNamespaced\twidgets\twidget\tWidget\tWidgetList\tv1:not-bool:true,"
	if _, err := compactCRDInventory([]byte(invalidVersion)); err == nil {
		t.Fatal("expected invalid version status to fail")
	}
}

func TestSummaryQueriesKeepHeavyInternalPayloadsOutOfGlobalInventory(t *testing.T) {
	joined := make([]string, 0, len(summaryResourceQueries))
	for _, query := range summaryResourceQueries {
		joined = append(joined, strings.Join(query.args, " "))
	}
	all := strings.Join(joined, "\n")
	if strings.Contains(all, "customresourcedefinitions") {
		t.Fatalf("CRDs must use the compact JSONPath inventory, queries were:\n%s", all)
	}
	if strings.Contains(all, "configmaps") || strings.Contains(all, "secrets") {
		t.Fatalf("ConfigMap and Secret payloads must not use JSON summary queries:\n%s", all)
	}
	for _, query := range summaryConfigQueries {
		args := strings.Join(query.args, " ")
		if strings.Contains(args, "-o json") || !strings.Contains(args, "--no-headers") {
			t.Fatalf("%s must use the API Server Table response, got: %s", query.name, args)
		}
		if !strings.Contains(args, "owner!=helm") {
			t.Fatalf("%s must exclude Helm release storage, got: %s", query.name, args)
		}
	}
	if !strings.Contains(summaryCRDJSONPath, `.spec.versions[*]`) || strings.Contains(summaryCRDJSONPath, "schema") {
		t.Fatalf("CRD inventory must retain versions without schemas: %s", summaryCRDJSONPath)
	}
}

func TestCompactConfigInventoryKeepsCountsWithoutValues(t *testing.T) {
	configMaps, err := compactConfigInventory([]byte("default app-config 3 20d\nkube-system cluster-info 1 20d\n"), "ConfigMap")
	if err != nil {
		t.Fatalf("compact ConfigMap inventory: %v", err)
	}
	secrets, err := compactConfigInventory([]byte("default registry-creds kubernetes.io/dockerconfigjson 1 2d\ndefault empty Opaque 0 1h\n"), "Secret")
	if err != nil {
		t.Fatalf("compact Secret inventory: %v", err)
	}
	if len(configMaps) != 2 || len(secrets) != 2 {
		t.Fatalf("unexpected item counts: configmaps=%d secrets=%d", len(configMaps), len(secrets))
	}
	type configMetadata struct {
		Namespace         string `json:"namespace"`
		Name              string `json:"name"`
		CreationTimestamp string `json:"creationTimestamp"`
		Age               string `json:"age"`
	}
	var configMap struct {
		Metadata  configMetadata    `json:"metadata"`
		DataCount int               `json:"dataCount"`
		Data      map[string]string `json:"data"`
	}
	if err = json.Unmarshal(configMaps[0], &configMap); err != nil {
		t.Fatalf("decode ConfigMap inventory: %v", err)
	}
	if configMap.Metadata.Namespace != "default" || configMap.Metadata.Name != "app-config" || configMap.DataCount != 3 || configMap.Data != nil {
		t.Fatalf("unexpected ConfigMap inventory: %+v", configMap)
	}
	if created, err := time.Parse(time.RFC3339, configMap.Metadata.CreationTimestamp); err != nil || time.Since(created) < 19*24*time.Hour {
		t.Fatalf("ConfigMap creationTimestamp missing or wrong: %q (%v)", configMap.Metadata.CreationTimestamp, err)
	}
	if configMap.Metadata.Age != "20d" {
		t.Fatalf("ConfigMap age not preserved: %q", configMap.Metadata.Age)
	}
	var secret struct {
		Metadata  configMetadata    `json:"metadata"`
		Type      string            `json:"type"`
		DataCount int               `json:"dataCount"`
		Data      map[string]string `json:"data"`
	}
	if err = json.Unmarshal(secrets[0], &secret); err != nil {
		t.Fatalf("decode Secret inventory: %v", err)
	}
	if secret.Metadata.Name != "registry-creds" || secret.Type != "kubernetes.io/dockerconfigjson" || secret.DataCount != 1 || secret.Data != nil {
		t.Fatalf("unexpected Secret inventory: %+v", secret)
	}
	if created, err := time.Parse(time.RFC3339, secret.Metadata.CreationTimestamp); err != nil || time.Since(created) < 47*time.Hour {
		t.Fatalf("Secret creationTimestamp missing or wrong: %q (%v)", secret.Metadata.CreationTimestamp, err)
	}
	var secretKeys map[string]json.RawMessage
	if err = json.Unmarshal(secrets[0], &secretKeys); err != nil {
		t.Fatalf("decode Secret keys: %v", err)
	}
	if _, present := secretKeys["data"]; present {
		t.Fatalf("Secret inventory leaked a data field: %s", secrets[0])
	}
}

func TestCompactConfigInventoryRejectsMalformedRows(t *testing.T) {
	if _, err := compactConfigInventory([]byte("default missing-count"), "ConfigMap"); err == nil {
		t.Fatal("expected malformed ConfigMap row to fail")
	}
	if _, err := compactConfigInventory([]byte("default secret Opaque invalid 1h"), "Secret"); err == nil {
		t.Fatal("expected invalid Secret data count to fail")
	}
	if _, err := compactConfigInventory(nil, "Pod"); err == nil {
		t.Fatal("expected unsupported kind to fail")
	}
}

func TestSummaryCommandErrorDetailFallsBackToProcessError(t *testing.T) {
	err := fmt.Errorf("signal: killed")
	if got := summaryCommandErrorDetail(err, ""); got != "signal: killed" {
		t.Fatalf("expected process error fallback, got %q", got)
	}
	if got := summaryCommandErrorDetail(err, " api server unavailable \n"); got != "api server unavailable" {
		t.Fatalf("expected stderr to win, got %q", got)
	}
}

func TestKubectlAgeToTimestamp(t *testing.T) {
	now := time.Date(2026, 12, 10, 16, 0, 0, 0, time.UTC)
	for _, test := range []struct {
		age  string
		want time.Time
	}{
		{"30s", now.Add(-30 * time.Second)},
		{"5m", now.Add(-5 * time.Minute)},
		{"1h", now.Add(-time.Hour)},
		{"20d", now.Add(-20 * 24 * time.Hour)},
		{"2d3h", now.Add(-(2*24 + 3) * time.Hour)},
		{"1y", now.Add(-365 * 24 * time.Hour)},
	} {
		got, ok := kubectlAgeToTimestamp(test.age, now)
		if !ok || got != test.want.Format(time.RFC3339) {
			t.Errorf("age %q => %q (%v), want %s", test.age, got, ok, test.want.Format(time.RFC3339))
		}
	}
	for _, invalid := range []string{"", "<unknown>", "<invalid>", "abc", "20dx"} {
		if _, ok := kubectlAgeToTimestamp(invalid, now); ok {
			t.Errorf("age %q should be rejected", invalid)
		}
	}
}

func TestStaticAssetCachingAndCompression(t *testing.T) {
	root := t.TempDir()
	previous := staticRoot
	staticRoot = root
	defer func() { staticRoot = previous }()

	index := "<!doctype html><html><body>" + strings.Repeat("kubemanager ", 200) + "</body></html>"
	script := strings.Repeat("window.kubemanager = true;\n", 200)
	image := strings.Repeat("binary", 300)
	for name, content := range map[string]string{
		"index.html":                 index,
		"audit-filter-inline-v84.js": script,
		"default-bg-v79.jpg":         image,
	} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o644); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}

	// Plain request: strong ETag, immutable caching for versioned assets.
	request := httptest.NewRequest(http.MethodGet, "/audit-filter-inline-v84.js", nil)
	recorder := httptest.NewRecorder()
	static(recorder, request)
	response := recorder.Result()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", response.StatusCode)
	}
	etag := response.Header.Get("ETag")
	if etag == "" || !strings.Contains(response.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("missing ETag or immutable cache header: %v", response.Header)
	}
	if response.Header.Get("Content-Encoding") != "" {
		t.Fatal("gzip must not be used without Accept-Encoding")
	}
	if recorder.Body.String() != script {
		t.Fatal("uncompressed body mismatch")
	}

	// Conditional request returns 304 with no body.
	request = httptest.NewRequest(http.MethodGet, "/audit-filter-inline-v84.js", nil)
	request.Header.Set("If-None-Match", "W/"+etag)
	recorder = httptest.NewRecorder()
	static(recorder, request)
	if recorder.Code != http.StatusNotModified || recorder.Body.Len() != 0 {
		t.Fatalf("expected empty 304, got %d with %d bytes", recorder.Code, recorder.Body.Len())
	}

	// gzip variant is served, cached and byte-identical after decompression.
	request = httptest.NewRequest(http.MethodGet, "/audit-filter-inline-v84.js", nil)
	request.Header.Set("Accept-Encoding", "gzip, deflate")
	recorder = httptest.NewRecorder()
	static(recorder, request)
	response = recorder.Result()
	if response.Header.Get("Content-Encoding") != "gzip" || response.Header.Get("Vary") != "Accept-Encoding" {
		t.Fatalf("missing gzip headers: %v", response.Header)
	}
	reader, err := gzip.NewReader(bytes.NewReader(recorder.Body.Bytes()))
	if err != nil {
		t.Fatalf("open gzip body: %v", err)
	}
	decoded, err := io.ReadAll(reader)
	if err != nil || string(decoded) != script {
		t.Fatalf("gzip body mismatch: %v", err)
	}
	_ = reader.Close()

	// gzip;q=0 must be honoured.
	request = httptest.NewRequest(http.MethodGet, "/audit-filter-inline-v84.js", nil)
	request.Header.Set("Accept-Encoding", "gzip;q=0")
	recorder = httptest.NewRecorder()
	static(recorder, request)
	if recorder.Header().Get("Content-Encoding") != "" || recorder.Body.String() != script {
		t.Fatal("gzip;q=0 was ignored")
	}

	// The HTML entry point must stay revalidatable.
	request = httptest.NewRequest(http.MethodGet, "/index.html", nil)
	recorder = httptest.NewRecorder()
	static(recorder, request)
	if !strings.Contains(recorder.Header().Get("Cache-Control"), "no-cache") {
		t.Fatalf("index.html must not be cached aggressively: %q", recorder.Header().Get("Cache-Control"))
	}

	// Unknown SPA paths fall back to index.html with the right headers.
	request = httptest.NewRequest(http.MethodGet, "/some/spa/route", nil)
	recorder = httptest.NewRecorder()
	static(recorder, request)
	if recorder.Code != http.StatusOK || recorder.Body.String() != index {
		t.Fatalf("SPA fallback failed: %d", recorder.Code)
	}
	if contentType := recorder.Header().Get("Content-Type"); !strings.HasPrefix(contentType, "text/html") {
		t.Fatalf("SPA fallback content type is %q", contentType)
	}

	// Binary assets are never gzipped but are still cached by version.
	request = httptest.NewRequest(http.MethodGet, "/default-bg-v79.jpg", nil)
	request.Header.Set("Accept-Encoding", "gzip")
	recorder = httptest.NewRecorder()
	static(recorder, request)
	if recorder.Header().Get("Content-Encoding") != "" || recorder.Body.String() != image {
		t.Fatal("binary asset should not be gzipped")
	}
	if !strings.Contains(recorder.Header().Get("Cache-Control"), "immutable") {
		t.Fatal("versioned background should be immutable")
	}

	// HEAD responses carry headers but no body.
	request = httptest.NewRequest(http.MethodHead, "/audit-filter-inline-v84.js", nil)
	recorder = httptest.NewRecorder()
	static(recorder, request)
	if recorder.Code != http.StatusOK || recorder.Body.Len() != 0 {
		t.Fatalf("expected empty HEAD 200, got %d with %d bytes", recorder.Code, recorder.Body.Len())
	}
}

func TestRunForRequestSeparated(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/api/helm", nil)
	stdout, stderr, err := runForRequestSeparated(request, 5*time.Second, "sh", []string{"-c", "printf '[]'; printf 'WARNING: kubeconfig' >&2"}, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if stdout != "[]" || stderr != "WARNING: kubeconfig" {
		t.Fatalf("stdout/stderr not separated: %q / %q", stdout, stderr)
	}
}

func TestRunForRequestSeparatedStdin(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/api/helm", nil)
	stdout, stderr, err := runForRequestSeparated(request, 5*time.Second, "sh", []string{"-c", "cat; printf 'warn' >&2"}, []byte("payload-from-stdin"))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if stdout != "payload-from-stdin" || stderr != "warn" {
		t.Fatalf("stdin/stdout/stderr mismatch: %q / %q", stdout, stderr)
	}
}

func TestHelmListPayload(t *testing.T) {
	cases := []struct {
		name        string
		stdout      string
		stderr      string
		runErr      error
		wantPayload string
		wantDetail  bool
	}{
		{"empty list", "[]\n", "", nil, "[]", false},
		{"release list", `[{"name":"demo","namespace":"default"}]`, "", nil, `[{"name":"demo","namespace":"default"}]`, false},
		{"stderr warning does not corrupt json", "[]\n", "WARNING: Kubernetes configuration file is group-readable.\n", nil, "[]", false},
		{"command failure surfaces helm error", "", "Error: Kubernetes cluster unreachable", fmt.Errorf("exit status 1"), "", true},
		{"warning merged into stdout is rejected", "WARNING: insecure\n[]", "", nil, "", true},
		{"non json output is rejected", "no releases found", "", nil, "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			payload, detail := helmListPayload(tc.stdout, tc.stderr, tc.runErr)
			if payload != tc.wantPayload {
				t.Fatalf("payload = %q, want %q", payload, tc.wantPayload)
			}
			if (detail != "") != tc.wantDetail {
				t.Fatalf("detail = %q, wantDetail %v", detail, tc.wantDetail)
			}
		})
	}
}
