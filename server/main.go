package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

var safe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]*$`)
var safePath = regexp.MustCompile(`^/[a-zA-Z0-9][a-zA-Z0-9._/@+-]*$`)

// versionedStatic matches incremental assets such as "audit-filter-inline-v84.js".
// Their filenames change whenever the content changes, so they can be cached
// aggressively; index.html and unversioned files must stay revalidatable.
var versionedStatic = regexp.MustCompile(`-v[0-9]+\.[a-z0-9]+$`)
var staticGzipCache sync.Map // key: path + etag -> gzipped bytes
// staticRoot is a variable so tests can serve from a temporary directory.
var staticRoot = "/app/web"
var kubernetesMetadataName = regexp.MustCompile(`^[A-Za-z0-9](?:[-A-Za-z0-9_.]*[A-Za-z0-9])?$`)
var kubernetesDNSLabel = regexp.MustCompile(`^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$`)

// kubectlAgeSegment matches one unit of a kubectl AGE column such as "20d" or
// a compound value such as "2d3h". Units: s, m, h, d, y.
var kubectlAgeSegment = regexp.MustCompile(`([0-9]+)([smhdy])`)

const (
	maxPortForwardSessions = 16
	portForwardLogLimit    = 64 << 10
	maxWebSocketFrameSize  = 64 << 10
	maxYAMLDocumentBytes   = 2 << 20
)

var summaryCache struct {
	sync.Mutex
	entries map[string]summaryCacheEntry
}

type summaryCacheEntry struct {
	data      []byte
	updatedAt time.Time
}

var startedAt = time.Now()

// buildVersion is injected at image build time via -ldflags
// "-X main.buildVersion=<version>". The Docker build receives VERSION from the
// release workflow, so the version shown in the UI always matches the image tag.
var buildVersion = "dev"

func displayVersion() string {
	version := strings.TrimSpace(buildVersion)
	if version == "" {
		return "dev"
	}
	if strings.HasPrefix(version, "v") {
		return version
	}
	return "v" + version
}

var auditLog struct {
	sync.Mutex
	Items []auditEntry
}
var portForwards struct {
	sync.Mutex
	Items map[string]*portForwardSession
}

type portForwardSession struct {
	ID, OwnerID, Cluster, Namespace, Service string
	ServicePort, LocalPort                   int
	StartedAt                                time.Time
	Cmd                                      *exec.Cmd
	Output                                   *boundedBuffer
	Done                                     chan struct{}
}

func portForwardSessionAllowed(identity platformIdentity, session *portForwardSession) bool {
	if session == nil {
		return false
	}
	if roleLevel(identity.Role) < 2 {
		return false
	}
	if identity.Role != "admin" && session.OwnerID != identity.ID {
		return false
	}
	return clusterPermissionAllows(identity, session.Cluster) && namespaceVisibleToIdentity(identity, session.Cluster, session.Namespace) && namespacePermissionAllows(identity, session.Cluster, session.Namespace, true)
}

type boundedBuffer struct {
	sync.Mutex
	data  []byte
	limit int
}

func newBoundedBuffer(limit int) *boundedBuffer {
	return &boundedBuffer{data: make([]byte, 0, limit), limit: limit}
}

func (b *boundedBuffer) Write(p []byte) (int, error) {
	written := len(p)
	b.Lock()
	defer b.Unlock()
	if b.limit <= 0 {
		return written, nil
	}
	if len(p) >= b.limit {
		b.data = append(b.data[:0], p[len(p)-b.limit:]...)
		return written, nil
	}
	if excess := len(b.data) + len(p) - b.limit; excess > 0 {
		copy(b.data, b.data[excess:])
		b.data = b.data[:len(b.data)-excess]
	}
	b.data = append(b.data, p...)
	return written, nil
}

func (b *boundedBuffer) String() string {
	b.Lock()
	defer b.Unlock()
	return string(b.data)
}

type auditEntry struct {
	ID, Time                          string
	ActorID, Actor, Role              string
	SourceIP, Method, Path, Operation string
	Cluster, Namespace                string
	ResourceKind, ResourceName        string
	UserAgent, Details                string
	Status, DurationMS                int
	ArchivedAt                        string `json:",omitempty"`
}

type commandResult struct {
	OK     bool   `json:"ok"`
	Output string `json:"output"`
	Error  string `json:"error,omitempty"`
}

func main() {
	if err := writeKubeconfig(); err != nil {
		log.Fatalf("kubeconfig: %v", err)
	}
	if err := initAuthStore(); err != nil {
		log.Fatalf("authentication database: %v", err)
	}
	if err := initNamespacePermissionStore(context.Background()); err != nil {
		log.Fatalf("namespace permission database: %v", err)
	}
	if err := initAuditStore(context.Background()); err != nil {
		log.Printf("audit database unavailable, using temporary memory storage: %v", err)
	}
	if err := initHelmCatalog(context.Background()); err != nil {
		log.Fatalf("Helm catalog database: %v", err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", healthz)
	registerAuth(mux)
	registerNamespacePermissions(mux)
	mux.HandleFunc("/api/clusters", clusters)
	mux.HandleFunc("/api/clusters/validate", clusterKubeconfigValidation)
	mux.HandleFunc("/api/clusters/test", clusterConnectionTest)
	mux.HandleFunc("/api/system", systemInfo)
	mux.HandleFunc("/api/audit", auditEntries)
	mux.HandleFunc("/api/audit/export", auditExport)
	mux.HandleFunc("/api/audit/clear", auditClear)
	mux.HandleFunc("/api/audit/settings", auditSettingsAPI)
	mux.HandleFunc("/api/summary", summary)
	mux.HandleFunc("/api/apply", applyYAML)
	mux.HandleFunc("/api/validate", validateYAML)
	mux.HandleFunc("/api/manifest-format", formatManifest)
	mux.HandleFunc("/api/resource", resource)
	mux.HandleFunc("/api/rbac", rbacResources)
	mux.HandleFunc("/api/rbac/capabilities", clusterRBACCapabilities)
	mux.HandleFunc("/api/rbac/discovery", rbacDiscovery)
	mux.HandleFunc("/api/rbac/check", rbacAccessReview)
	mux.HandleFunc("/api/image", image)
	mux.HandleFunc("/api/scale", scale)
	mux.HandleFunc("/api/helm", helm)
	mux.HandleFunc("/api/helm-repos", helmRepositories)
	mux.HandleFunc("/api/yaml", getYAML)
	mux.HandleFunc("/api/logs", getLogs)
	mux.HandleFunc("/api/metrics", getMetrics)
	mux.HandleFunc("/api/node-metrics", getNodeMetrics)
	mux.HandleFunc("/api/events", getEvents)
	mux.HandleFunc("/api/describe", describeResource)
	mux.HandleFunc("/api/restart", restartWorkload)
	mux.HandleFunc("/api/rollout", rolloutWorkload)
	mux.HandleFunc("/api/rollout-history", rolloutHistory)
	mux.HandleFunc("/api/workload-state", workloadState)
	mux.HandleFunc("/api/custom", getCustomResources)
	mux.HandleFunc("/api/exec", execContainer)
	mux.HandleFunc("/api/node", nodeAction)
	mux.HandleFunc("/api/terminal", terminal)
	mux.HandleFunc("/api/cluster-terminal", clusterTerminal)
	mux.HandleFunc("/api/platform-plugins", platformPluginsAPI)
	mux.HandleFunc("/api/complete", completeContainer)
	mux.HandleFunc("/api/file", containerFile)
	mux.HandleFunc("/api/files", containerFiles)
	mux.HandleFunc("/api/port-forward", portForwardAPI)
	registerHelmLifecycle(mux)
	registerHelmCatalog(mux)
	registerMetricsSnapshot(mux)
	mux.HandleFunc("/forward/", portForwardProxy)
	mux.Handle("/", webHandler(staticRoot))
	s := &http.Server{Addr: ":8080", Handler: authMiddleware(requestLog(mux)), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 11 * time.Minute}
	log.Println("kubemanager listening on :8080")
	log.Fatal(s.ListenAndServe())
}

func systemInfo(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "method", 405)
		return
	}
	auditPolicy := currentAuditSettings()
	respond(w, 200, map[string]any{"name": "kubemanager", "version": displayVersion(), "goVersion": runtime.Version(), "architecture": runtime.GOARCH, "uptimeSeconds": int(time.Since(startedAt).Seconds()), "serviceAccount": "system:serviceaccount:kubemanager-system:kubemanager", "clusterRole": "cluster-admin", "namespace": "kubemanager-system", "auditStorage": auditStorageStatus(), "auditRetentionDays": auditPolicy.RetentionDays, "auditBackRetentionDays": auditPolicy.BackRetentionDays, "auditShellCommandAudit": auditPolicy.ShellCommandAudit, "authEnabled": true, "database": map[string]any{"driver": platformDatabaseDriver, "accessType": platformDatabaseAccess, "tlsMode": platformDatabaseTLSMode, "status": databaseStatus()}, "startedAt": startedAt.UTC().Format(time.RFC3339)})
}

func auditEntries(w http.ResponseWriter, r *http.Request) {
	auditAPI(w, r)
}

func legacyClusters(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	contextResult := runForRequest(r, "kubectl", []string{"config", "current-context"}, nil)
	contextName := strings.TrimSpace(contextResult.Output)
	if contextName == "" {
		contextName = "in-cluster"
	}
	name := strings.TrimSpace(os.Getenv("KUBEMANAGER_CLUSTER_NAME"))
	nodesResult := runForRequest(r, "kubectl", []string{"get", "nodes", "-o", "json"}, nil)
	nodeCount, readyCount := 0, 0
	if nodesResult.OK {
		var nodeList struct {
			Items []struct {
				Metadata struct {
					Name string `json:"name"`
				} `json:"metadata"`
				Status struct {
					Conditions []struct {
						Type, Status string
					} `json:"conditions"`
					NodeInfo struct {
						KubeletVersion string `json:"kubeletVersion"`
					} `json:"nodeInfo"`
				} `json:"status"`
			} `json:"items"`
		}
		if json.Unmarshal([]byte(nodesResult.Output), &nodeList) == nil {
			nodeCount = len(nodeList.Items)
			for _, node := range nodeList.Items {
				if name == "" && contextName == "in-cluster" {
					name = node.Metadata.Name
				}
				for _, condition := range node.Status.Conditions {
					if condition.Type == "Ready" && condition.Status == "True" {
						readyCount++
						break
					}
				}
			}
		}
	}
	if name == "" {
		name = contextName
	}
	environment := strings.TrimSpace(os.Getenv("KUBEMANAGER_CLUSTER_ENV"))
	if environment == "" {
		environment = "本地"
	}
	respond(w, http.StatusOK, []map[string]any{{
		"id": "in-cluster", "name": name, "context": contextName, "environment": environment,
		"status": map[bool]string{true: "connected", false: "unavailable"}[nodesResult.OK],
		"nodes":  nodeCount, "readyNodes": readyCount, "source": "ServiceAccount", "lastSeen": time.Now().UTC().Format(time.RFC3339),
	}})
}

func getEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "method", 405)
		return
	}
	namespace, name := r.URL.Query().Get("namespace"), r.URL.Query().Get("name")
	kind, uid := r.URL.Query().Get("kind"), r.URL.Query().Get("uid")
	if r.URL.Query().Get("scope") == "all" {
		eventType := r.URL.Query().Get("type")
		if eventType != "" && eventType != "Warning" && eventType != "Normal" {
			respond(w, 400, commandResult{Error: "事件类型无效"})
			return
		}
		args := []string{"get", "events", "-A", "--sort-by=.lastTimestamp", "-o", "json"}
		if eventType != "" {
			args = append(args, "--field-selector", "type="+eventType)
		}
		x := runForRequest(r, "kubectl", args, nil)
		if !x.OK {
			respond(w, 400, x)
			return
		}
		filtered, err := filterKubernetesListForRequest(r, []byte(x.Output))
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "事件授权过滤失败"})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(filtered)
		return
	}
	if namespace == "" && name == "" {
		x := runForRequest(r, "kubectl", []string{"get", "events", "-A", "--field-selector", "type=Warning", "--sort-by=.lastTimestamp", "-o", "json"}, nil)
		if !x.OK {
			respond(w, 400, x)
			return
		}
		filtered, err := filterKubernetesListForRequest(r, []byte(x.Output))
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "事件授权过滤失败"})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(filtered)
		return
	}
	if !valid(namespace, name) || (kind != "" && !valid(kind)) || (uid != "" && !valid(uid)) {
		respond(w, 400, commandResult{Error: "事件查询参数无效"})
		return
	}
	if !requireNamespaceAccess(w, r, namespace) {
		return
	}
	selectors := []string{"involvedObject.name=" + name}
	if kind != "" {
		selectors = append(selectors, "involvedObject.kind="+kind)
	}
	if uid != "" {
		selectors = append(selectors, "involvedObject.uid="+uid)
	}
	x := runForRequest(r, "kubectl", []string{"get", "events", "-n", namespace, "--field-selector", strings.Join(selectors, ","), "--sort-by=.lastTimestamp", "-o", "json"}, nil)
	if !x.OK {
		respond(w, 400, x)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(x.Output))
}

func describeResource(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "method", 405)
		return
	}
	kind, namespace, name := r.URL.Query().Get("kind"), r.URL.Query().Get("namespace"), r.URL.Query().Get("name")
	namespaced := resourceIsNamespaced(r, kind)
	if !valid(kind, name) || (namespaced && !valid(namespace)) {
		respond(w, 400, commandResult{Error: "资源诊断参数无效"})
		return
	}
	if !authorizeResourceRead(w, r, kind, namespace, false) {
		return
	}
	args := []string{"describe", kind, name}
	if namespaced {
		args = append(args, "-n", namespace)
	}
	x := runForRequest(r, "kubectl", args, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}

func restartWorkload(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	var q struct{ Namespace, Kind, Name string }
	if json.NewDecoder(io.LimitReader(r.Body, 32<<10)).Decode(&q) != nil || !valid(q.Namespace, q.Kind, q.Name) {
		respond(w, 400, commandResult{Error: "重启参数无效"})
		return
	}
	if !requireNamespaceAccess(w, r, q.Namespace) {
		return
	}
	if q.Kind != "deployment" && q.Kind != "statefulset" && q.Kind != "daemonset" {
		respond(w, 400, commandResult{Error: "该资源不支持滚动重启"})
		return
	}
	x := runForRequest(r, "kubectl", []string{"rollout", "restart", q.Kind + "/" + q.Name, "-n", q.Namespace}, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}

func getMetrics(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "method", 405)
		return
	}
	namespace, pod := r.URL.Query().Get("namespace"), r.URL.Query().Get("pod")
	if !valid(namespace, pod) {
		respond(w, 400, commandResult{Error: "监控查询参数无效"})
		return
	}
	if !requireNamespaceAccess(w, r, namespace) {
		return
	}
	x := runForRequest(r, "kubectl", []string{"top", "pod", pod, "-n", namespace, "--containers", "--no-headers"}, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 503, x)
	}
}

func getNodeMetrics(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "method", 405)
		return
	}
	name := r.URL.Query().Get("name")
	if !valid(name) {
		respond(w, 400, commandResult{Error: "节点监控查询参数无效"})
		return
	}
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	if hasNamespaceScope(identity) {
		respond(w, http.StatusForbidden, commandResult{Error: "当前用户未获得集群节点监控权限"})
		return
	}
	x := runForRequest(r, "kubectl", []string{"top", "node", name, "--no-headers"}, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 503, x)
	}
}

func getCustomResources(w http.ResponseWriter, r *http.Request) {
	resource, namespace := r.URL.Query().Get("resource"), r.URL.Query().Get("namespace")
	if r.Method != "GET" || !valid(resource) || (namespace != "" && namespace != "all" && !valid(namespace)) {
		respond(w, 400, commandResult{Error: "自定义资源查询参数无效"})
		return
	}
	if clusterRBACResource(resource) != "" {
		// ClusterRole resources have no namespace, even if a generic list view
		// supplied its current namespace filter.
		namespace = ""
	}
	if !authorizeResourceRead(w, r, resource, namespace, namespace == "all") {
		return
	}
	args := []string{"get", resource, "-o", "json"}
	if namespace == "all" {
		args = append(args, "-A")
	} else if namespace != "" {
		args = append(args, "-n", namespace)
	}
	x := runForRequest(r, "kubectl", args, nil)
	if !x.OK {
		respond(w, 400, x)
		return
	}
	output := []byte(x.Output)
	if namespace == "all" {
		filtered, filterErr := filterKubernetesListForRequest(r, output)
		if filterErr != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "资源授权过滤失败"})
			return
		}
		output = filtered
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(output)
}

type nodeActionRequest struct {
	Name, Action, Key, Value, Effect string
	DeleteEmptyDir                   bool
	Labels                           map[string]*string `json:"labels,omitempty"`
	Annotations                      map[string]*string `json:"annotations,omitempty"`
}

func validKubernetesMetadataKey(key string) bool {
	parts := strings.Split(key, "/")
	if len(parts) > 2 {
		return false
	}
	name := parts[len(parts)-1]
	if len(name) == 0 || len(name) > 63 || !kubernetesMetadataName.MatchString(name) {
		return false
	}
	if len(parts) == 1 {
		return true
	}
	prefix := parts[0]
	if len(prefix) == 0 || len(prefix) > 253 {
		return false
	}
	for _, label := range strings.Split(prefix, ".") {
		if len(label) == 0 || len(label) > 63 || !kubernetesDNSLabel.MatchString(label) {
			return false
		}
	}
	return true
}

func validKubernetesLabelValue(value string) bool {
	return value == "" || (len(value) <= 63 && kubernetesMetadataName.MatchString(value))
}

func buildNodeMetadataPatch(labels, annotations map[string]*string) ([]byte, error) {
	if len(labels) == 0 && len(annotations) == 0 {
		return nil, fmt.Errorf("节点元数据变更不能为空")
	}
	metadata := map[string]any{}
	if len(labels) > 0 {
		values := make(map[string]any, len(labels))
		for key, value := range labels {
			if !validKubernetesMetadataKey(key) {
				return nil, fmt.Errorf("标签键无效：%s", key)
			}
			if value == nil {
				values[key] = nil
				continue
			}
			if !validKubernetesLabelValue(*value) {
				return nil, fmt.Errorf("标签值无效：%s", key)
			}
			values[key] = *value
		}
		metadata["labels"] = values
	}
	if len(annotations) > 0 {
		values := make(map[string]any, len(annotations))
		for key, value := range annotations {
			if !validKubernetesMetadataKey(key) {
				return nil, fmt.Errorf("注解键无效：%s", key)
			}
			if value == nil {
				values[key] = nil
			} else {
				values[key] = *value
			}
		}
		metadata["annotations"] = values
	}
	return json.Marshal(map[string]any{"metadata": metadata})
}

func nodeAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	if !requireRoleLevel(w, r, 3) {
		return
	}
	var q nodeActionRequest
	if json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&q) != nil || !valid(q.Name, q.Action) {
		respond(w, 400, commandResult{Error: "节点操作参数无效"})
		return
	}
	var args []string
	switch q.Action {
	case "cordon", "uncordon":
		args = []string{q.Action, q.Name}
	case "drain":
		args = []string{"drain", q.Name, "--ignore-daemonsets", "--force", "--timeout=90s"}
		if q.DeleteEmptyDir {
			args = append(args, "--delete-emptydir-data")
		}
	case "label", "annotate":
		if !validKubernetesMetadataKey(q.Key) || (q.Action == "label" && !validKubernetesLabelValue(q.Value)) {
			respond(w, 400, commandResult{Error: "键或值无效"})
			return
		}
		args = []string{q.Action, "node", q.Name, q.Key + "=" + q.Value, "--overwrite"}
	case "metadata-patch":
		patch, err := buildNodeMetadataPatch(q.Labels, q.Annotations)
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		args = []string{"patch", "node", q.Name, "--type=merge", "--patch", string(patch)}
	case "taint":
		if !valid(q.Key, q.Effect) || strings.TrimSpace(q.Value) == "" {
			respond(w, 400, commandResult{Error: "污点参数无效"})
			return
		}
		args = []string{"taint", "node", q.Name, q.Key + "=" + q.Value + ":" + q.Effect, "--overwrite"}
	case "remove-label":
		if !valid(q.Key) {
			respond(w, 400, commandResult{Error: "标签键无效"})
			return
		}
		args = []string{"label", "node", q.Name, q.Key + "-"}
	case "remove-annotate":
		if !valid(q.Key) {
			respond(w, 400, commandResult{Error: "注解键无效"})
			return
		}
		args = []string{"annotate", "node", q.Name, q.Key + "-"}
	case "remove-taint":
		if !valid(q.Key) {
			respond(w, 400, commandResult{Error: "污点键无效"})
			return
		}
		suffix := q.Key + "-"
		if q.Effect != "" {
			if !valid(q.Effect) {
				respond(w, 400, commandResult{Error: "Effect 无效"})
				return
			}
			suffix = q.Key + ":" + q.Effect + "-"
		}
		args = []string{"taint", "node", q.Name, suffix}
	default:
		respond(w, 400, commandResult{Error: "不支持的节点操作"})
		return
	}
	x := runForRequest(r, "kubectl", args, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}

func writeKubeconfig() error {
	token, err := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/token")
	if err != nil {
		return err
	}
	host, port := os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT_HTTPS")
	if port == "" {
		port = "443"
	}
	config := fmt.Sprintf("apiVersion: v1\nkind: Config\nclusters:\n- name: in-cluster\n  cluster:\n    server: https://%s:%s\n    certificate-authority: /var/run/secrets/kubernetes.io/serviceaccount/ca.crt\nusers:\n- name: kubemanager\n  user:\n    token: %s\ncontexts:\n- name: in-cluster\n  context:\n    cluster: in-cluster\n    user: kubemanager\ncurrent-context: in-cluster\n", host, port, strings.TrimSpace(string(token)))
	if err := os.WriteFile("/tmp/kubeconfig", []byte(config), 0600); err != nil {
		return err
	}
	return os.Setenv("KUBECONFIG", "/tmp/kubeconfig")
}

func requestLog(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		log.Printf("%s %s", r.Method, r.URL.Path)
		r = captureAuditRequestMetadata(r)
		capture := &statusWriter{ResponseWriter: w, status: 200}
		next.ServeHTTP(capture, r)
		if shouldAuditRequest(r) {
			cluster := clusterIDFromRequest(r)
			if capture.status < http.StatusBadRequest {
				clearClusterRuntimeCaches(cluster)
			}
			if r.URL.Path != "/api/audit/clear" {
				recordHTTPRequestAudit(r, capture.status, int(time.Since(started).Milliseconds()))
			}
		}
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hijacker, ok := w.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, fmt.Errorf("websocket hijacking unsupported")
	}
	return hijacker.Hijack()
}

func (w *statusWriter) Flush() {
	if flusher, ok := w.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}
func staticETag(b []byte) string {
	sum := sha1.Sum(b)
	return `"` + hex.EncodeToString(sum[:]) + `"`
}

func staticCacheControl(p string) string {
	base := filepath.Base(p)
	// The HTML entry point references every asset, so it must always be
	// revalidated; otherwise a new deployment would keep serving old filenames.
	if base == "index.html" {
		return "no-cache, max-age=0, must-revalidate"
	}
	// Incremental assets carry a version suffix (-v84.js). Their name changes
	// with their content, so they are safe to cache for a year.
	if versionedStatic.MatchString(base) || bundleName.MatchString(base) {
		return "public, max-age=31536000, immutable"
	}
	return "public, max-age=600"
}

func staticETagMatches(header, etag string) bool {
	for _, part := range strings.Split(header, ",") {
		candidate := strings.TrimPrefix(strings.TrimSpace(part), "W/")
		if candidate == etag || candidate == "*" {
			return true
		}
	}
	return false
}

func staticWantsGzip(r *http.Request) bool {
	for _, part := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		fields := strings.Split(strings.TrimSpace(part), ";")
		if !strings.EqualFold(strings.TrimSpace(fields[0]), "gzip") {
			continue
		}
		for _, param := range fields[1:] {
			key, value, ok := strings.Cut(param, "=")
			if ok && strings.EqualFold(strings.TrimSpace(key), "q") {
				q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				return err == nil && q > 0 && q <= 1
			}
		}
		return true
	}
	return false
}

func staticGzipAllowed(contentType string, size int) bool {
	if size < 1024 {
		return false
	}
	for _, prefix := range []string{"text/", "application/javascript", "application/json", "application/xml", "image/svg+xml"} {
		if strings.HasPrefix(contentType, prefix) {
			return true
		}
	}
	return false
}

func staticGzipBytes(b []byte) []byte {
	var buf bytes.Buffer
	writer := gzip.NewWriter(&buf)
	_, _ = writer.Write(b)
	_ = writer.Close()
	return buf.Bytes()
}

func static(w http.ResponseWriter, r *http.Request) {
	p := strings.TrimPrefix(filepath.Clean(r.URL.Path), "/")
	if p == "." || p == "" {
		p = "index.html"
	}
	if strings.Contains(p, "..") {
		http.NotFound(w, r)
		return
	}
	b, e := os.ReadFile(filepath.Join(staticRoot, p))
	if e != nil {
		// SPA fallback: unknown paths still serve the entry point, and the
		// response headers must describe index.html rather than the bogus path.
		p = "index.html"
		b, e = os.ReadFile(filepath.Join(staticRoot, p))
	}
	if e != nil {
		http.NotFound(w, r)
		return
	}
	serveAsset(w, r, p, b, staticETag(b))
}

func serveAsset(w http.ResponseWriter, r *http.Request, p string, b []byte, etag string) {
	contentType := mime.TypeByExtension(filepath.Ext(p))
	if contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", staticCacheControl(p))
	compressible := staticGzipAllowed(contentType, len(b))
	if compressible {
		w.Header().Set("Vary", "Accept-Encoding")
	}
	if staticETagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	body := b
	if compressible && staticWantsGzip(r) {
		key := p + "|" + etag
		cached, ok := staticGzipCache.Load(key)
		if !ok {
			cached = staticGzipBytes(b)
			staticGzipCache.Store(key, cached)
		}
		body = cached.([]byte)
		w.Header().Set("Content-Encoding", "gzip")
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(body)
}
func run(name string, args []string, stdin []byte) commandResult {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	out, e := cmd.CombinedOutput()
	r := commandResult{OK: e == nil, Output: string(out)}
	if e != nil {
		r.Error = e.Error()
		if ctx.Err() == context.DeadlineExceeded {
			r.Error = "命令执行超时"
		}
	}
	return r
}
func respond(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}
func valid(xs ...string) bool {
	for _, x := range xs {
		if !safe.MatchString(x) {
			return false
		}
	}
	return true
}

var summaryResourceKeyByKind = map[string]string{
	"Namespace":                "namespaces",
	"Node":                     "nodes",
	"Deployment":               "deployments",
	"StatefulSet":              "statefulsets",
	"DaemonSet":                "daemonsets",
	"ReplicaSet":               "replicasets",
	"Job":                      "jobs.batch",
	"CronJob":                  "cronjobs.batch",
	"Service":                  "services",
	"ServiceAccount":           "serviceaccounts",
	"Endpoints":                "endpoints",
	"EndpointSlice":            "endpointslices.discovery.k8s.io",
	"Pod":                      "pods",
	"ConfigMap":                "configmaps",
	"Secret":                   "secrets",
	"PersistentVolume":         "persistentvolumes",
	"PersistentVolumeClaim":    "persistentvolumeclaims",
	"StorageClass":             "storageclasses.storage.k8s.io",
	"CustomResourceDefinition": "customresourcedefinitions.apiextensions.k8s.io",
	"HorizontalPodAutoscaler":  "horizontalpodautoscalers.autoscaling",
}

type summaryResourceQuery struct {
	name string
	args []string
}

var summaryResourceQueries = []summaryResourceQuery{
	{
		name: "命名空间资源",
		args: []string{"get", "deployments,statefulsets,daemonsets,replicasets,jobs.batch,cronjobs.batch,services,serviceaccounts,endpoints,endpointslices.discovery.k8s.io,pods,persistentvolumeclaims,horizontalpodautoscalers.autoscaling", "-A", "-o", "json", "--request-timeout=25s"},
	},
	{
		name: "集群资源",
		args: []string{"get", "namespaces,nodes,persistentvolumes,storageclasses.storage.k8s.io", "-o", "json", "--request-timeout=25s"},
	},
}

type summaryConfigQuery struct {
	key, name, kind string
	args            []string
}

var summaryConfigQueries = []summaryConfigQuery{
	{
		key:  "configmaps",
		name: "ConfigMap",
		kind: "ConfigMap",
		// Default kubectl output asks the API Server for a Table response. Unlike
		// -o json, it never transfers ConfigMap values into this process.
		args: []string{"get", "configmaps", "-A", "-l", "owner!=helm,kubemanager.io/internal!=true", "--no-headers", "--request-timeout=25s"},
	},
	{
		key:  "secrets",
		name: "Secret",
		kind: "Secret",
		// Secret values and Helm release payloads must never be part of the global
		// summary. A selected Secret is fetched separately when the user opens it.
		args: []string{"get", "secrets", "-A", "-l", "owner!=helm,kubemanager.io/managed-cluster!=true,kubemanager.io/internal!=true", "--no-headers", "--request-timeout=25s"},
	},
}

const summaryCRDJSONPath = `{range .items[*]}{.metadata.name}{"\t"}{.metadata.creationTimestamp}{"\t"}{.spec.group}{"\t"}{.spec.scope}{"\t"}{.spec.names.plural}{"\t"}{.spec.names.singular}{"\t"}{.spec.names.kind}{"\t"}{.spec.names.listKind}{"\t"}{range .spec.versions[*]}{.name}{":"}{.served}{":"}{.storage}{","}{end}{"\n"}{end}`

type summaryQueryResult struct {
	output   []byte
	err      error
	detail   string
	timedOut bool
}

func compactSummaryResource(raw json.RawMessage, kind string) (json.RawMessage, error) {
	if kind != "CustomResourceDefinition" {
		return raw, nil
	}
	var source struct {
		APIVersion string `json:"apiVersion"`
		Kind       string `json:"kind"`
		Metadata   struct {
			Name              string            `json:"name"`
			UID               string            `json:"uid,omitempty"`
			CreationTimestamp string            `json:"creationTimestamp,omitempty"`
			Labels            map[string]string `json:"labels,omitempty"`
			Annotations       map[string]string `json:"annotations,omitempty"`
		} `json:"metadata"`
		Spec struct {
			Group string `json:"group"`
			Scope string `json:"scope"`
			Names struct {
				Plural     string   `json:"plural"`
				Singular   string   `json:"singular,omitempty"`
				ShortNames []string `json:"shortNames,omitempty"`
				Kind       string   `json:"kind"`
				ListKind   string   `json:"listKind,omitempty"`
				Categories []string `json:"categories,omitempty"`
			} `json:"names"`
			Versions []struct {
				Name               string `json:"name"`
				Served             bool   `json:"served"`
				Storage            bool   `json:"storage"`
				Deprecated         bool   `json:"deprecated,omitempty"`
				DeprecationWarning string `json:"deprecationWarning,omitempty"`
			} `json:"versions"`
		} `json:"spec"`
	}
	if err := json.Unmarshal(raw, &source); err != nil {
		return nil, err
	}
	return json.Marshal(source)
}

func runSummaryQuery(ctx context.Context, path string, args []string) summaryQueryResult {
	queryContext, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var stdout, stderr bytes.Buffer
	command := commandWithKubeconfig(queryContext, path, "kubectl", args...)
	command.Stdout = &stdout
	command.Stderr = &stderr
	err := command.Run()
	detail := summaryCommandErrorDetail(err, stderr.String())
	return summaryQueryResult{
		output:   stdout.Bytes(),
		err:      err,
		detail:   detail,
		timedOut: queryContext.Err() == context.DeadlineExceeded,
	}
}

func summaryCommandErrorDetail(err error, stderr string) string {
	detail := strings.TrimSpace(stderr)
	if detail == "" && err != nil {
		detail = err.Error()
	}
	if len(detail) > 4096 {
		detail = detail[len(detail)-4096:]
	}
	return detail
}

// kubectlAgeToTimestamp converts the AGE column printed by kubectl's default
// table output into an RFC3339 creation timestamp. The AGE value is rounded by
// kubectl (e.g. "20d"), so the result is an approximation with day precision
// for older objects. Keeping the default table output is intentional: it asks
// the API server for a Table response and never transfers ConfigMap/Secret
// values into this process.
func kubectlAgeToTimestamp(age string, now time.Time) (string, bool) {
	age = strings.TrimSpace(age)
	if age == "" || age == "<unknown>" || age == "<invalid>" {
		return "", false
	}
	matches := kubectlAgeSegment.FindAllStringSubmatch(age, -1)
	if len(matches) == 0 {
		return "", false
	}
	rebuilt := ""
	var total time.Duration
	for _, match := range matches {
		value, err := strconv.ParseInt(match[1], 10, 64)
		if err != nil {
			return "", false
		}
		rebuilt += match[0]
		switch match[2] {
		case "s":
			total += time.Duration(value) * time.Second
		case "m":
			total += time.Duration(value) * time.Minute
		case "h":
			total += time.Duration(value) * time.Hour
		case "d":
			total += time.Duration(value) * 24 * time.Hour
		case "y":
			total += time.Duration(value) * 365 * 24 * time.Hour
		}
	}
	// Reject partially parsed garbage such as "20dx".
	if rebuilt != age || total <= 0 {
		return "", false
	}
	return now.UTC().Add(-total).Truncate(time.Second).Format(time.RFC3339), true
}

func compactConfigInventory(output []byte, kind string) ([]json.RawMessage, error) {
	if kind != "ConfigMap" && kind != "Secret" {
		return nil, fmt.Errorf("不支持的配置清单类型: %s", kind)
	}
	items := []json.RawMessage{}
	now := time.Now()
	for _, line := range strings.Split(strings.TrimSpace(string(output)), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		fields := strings.Fields(line)
		minimum := 4
		if kind == "Secret" {
			minimum = 5
		}
		if len(fields) < minimum {
			return nil, fmt.Errorf("%s 紧凑清单字段数量无效: %d", kind, len(fields))
		}
		countIndex := 2
		ageIndex := 3
		metadata := map[string]any{
			"namespace": fields[0],
			"name":      fields[1],
		}
		object := map[string]any{
			"apiVersion": "v1",
			"kind":       kind,
			"metadata":   metadata,
		}
		if kind == "Secret" {
			object["type"] = fields[2]
			countIndex = 3
			ageIndex = 4
		}
		count, err := strconv.Atoi(fields[countIndex])
		if err != nil || count < 0 || count > 100000 {
			return nil, fmt.Errorf("%s %s/%s 的数据项数量无效", kind, fields[0], fields[1])
		}
		object["dataCount"] = count
		if len(fields) > ageIndex {
			if created, ok := kubectlAgeToTimestamp(fields[ageIndex], now); ok {
				metadata["creationTimestamp"] = created
				metadata["age"] = fields[ageIndex]
			}
		}
		encoded, err := json.Marshal(object)
		if err != nil {
			return nil, err
		}
		items = append(items, encoded)
	}
	return items, nil
}

func compactCRDInventory(output []byte) ([]json.RawMessage, error) {
	items := []json.RawMessage{}
	for _, line := range strings.Split(strings.TrimSpace(string(output)), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		fields := strings.Split(line, "\t")
		if len(fields) != 9 {
			return nil, fmt.Errorf("CRD 紧凑索引字段数量无效: %d", len(fields))
		}
		versions := []map[string]any{}
		for _, encoded := range strings.Split(fields[8], ",") {
			if encoded == "" {
				continue
			}
			parts := strings.Split(encoded, ":")
			if len(parts) != 3 || parts[0] == "" {
				return nil, fmt.Errorf("CRD %s 的版本索引无效", fields[0])
			}
			served, servedErr := strconv.ParseBool(parts[1])
			storage, storageErr := strconv.ParseBool(parts[2])
			if servedErr != nil || storageErr != nil {
				return nil, fmt.Errorf("CRD %s 的版本状态无效", fields[0])
			}
			versions = append(versions, map[string]any{"name": parts[0], "served": served, "storage": storage})
		}
		object := map[string]any{
			"apiVersion": "apiextensions.k8s.io/v1",
			"kind":       "CustomResourceDefinition",
			"metadata": map[string]any{
				"name":              fields[0],
				"creationTimestamp": fields[1],
			},
			"spec": map[string]any{
				"group": fields[2],
				"scope": fields[3],
				"names": map[string]any{
					"plural":   fields[4],
					"singular": fields[5],
					"kind":     fields[6],
					"listKind": fields[7],
				},
				"versions": versions,
			},
		}
		encoded, err := json.Marshal(object)
		if err != nil {
			return nil, err
		}
		items = append(items, encoded)
	}
	return items, nil
}

func summary(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "method", 405)
		return
	}
	summaryCache.Lock()
	if summaryCache.entries == nil {
		summaryCache.entries = map[string]summaryCacheEntry{}
	}
	clusterID := clusterIDFromRequest(r)
	entry := summaryCache.entries[clusterID]
	summaryCache.Unlock()
	if len(entry.data) > 0 && time.Since(entry.updatedAt) < 2*time.Second {
		filtered, err := filterSummaryForRequest(r, entry.data)
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "资源授权过滤失败"})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(filtered)
		return
	}
	type resourceList struct {
		APIVersion string            `json:"apiVersion"`
		Kind       string            `json:"kind"`
		Items      []json.RawMessage `json:"items"`
	}
	lists := map[string]*resourceList{}
	for _, key := range summaryResourceKeyByKind {
		lists[key] = &resourceList{APIVersion: "v1", Kind: "List", Items: []json.RawMessage{}}
	}
	path, pathErr := kubeconfigForCluster(clusterID)
	if pathErr != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: pathErr.Error()})
		return
	}
	for _, query := range summaryResourceQueries {
		result := runSummaryQuery(r.Context(), path, query.args)
		if result.err != nil {
			message := fmt.Sprintf("%s读取失败", query.name)
			status := http.StatusBadGateway
			if result.timedOut {
				message = fmt.Sprintf("%s读取超时，请检查目标集群 API Server", query.name)
				status = http.StatusGatewayTimeout
			} else if result.detail != "" {
				message += ": " + result.detail
			}
			respond(w, status, commandResult{Error: message})
			return
		}
		var aggregate resourceList
		if json.Unmarshal(result.output, &aggregate) != nil {
			respond(w, 500, commandResult{Error: "集群资源解析失败"})
			return
		}
		for _, raw := range aggregate.Items {
			var meta struct {
				Kind     string `json:"kind"`
				Metadata struct {
					Labels map[string]string `json:"labels"`
				} `json:"metadata"`
			}
			if json.Unmarshal(raw, &meta) == nil {
				if (meta.Kind == "Secret" && meta.Metadata.Labels[clusterSecretLabel] == "true") || (meta.Kind == "ConfigMap" && meta.Metadata.Labels["kubemanager.io/internal"] == "true") {
					continue
				}
				if key := summaryResourceKeyByKind[meta.Kind]; key != "" {
					compact, compactErr := compactSummaryResource(raw, meta.Kind)
					if compactErr != nil {
						respond(w, http.StatusInternalServerError, commandResult{Error: "集群资源压缩失败"})
						return
					}
					lists[key].Items = append(lists[key].Items, compact)
				}
			}
		}
	}
	for _, query := range summaryConfigQueries {
		result := runSummaryQuery(r.Context(), path, query.args)
		if result.err != nil {
			message := fmt.Sprintf("%s读取失败", query.name)
			status := http.StatusBadGateway
			if result.timedOut {
				message = fmt.Sprintf("%s读取超时，请检查目标集群 API Server", query.name)
				status = http.StatusGatewayTimeout
			} else if result.detail != "" {
				message += ": " + result.detail
			}
			respond(w, status, commandResult{Error: message})
			return
		}
		items, parseErr := compactConfigInventory(result.output, query.kind)
		if parseErr != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: parseErr.Error()})
			return
		}
		lists[query.key].Items = items
	}
	crdResult := runSummaryQuery(r.Context(), path, []string{"get", "customresourcedefinitions.apiextensions.k8s.io", "-o", "jsonpath=" + summaryCRDJSONPath, "--request-timeout=25s"})
	if crdResult.err != nil {
		message := "自定义资源定义读取失败"
		status := http.StatusBadGateway
		if crdResult.timedOut {
			message = "自定义资源定义读取超时，请检查目标集群 API Server"
			status = http.StatusGatewayTimeout
		} else if crdResult.detail != "" {
			message += ": " + crdResult.detail
		}
		respond(w, status, commandResult{Error: message})
		return
	}
	compactCRDs, compactErr := compactCRDInventory(crdResult.output)
	if compactErr != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: compactErr.Error()})
		return
	}
	lists["customresourcedefinitions.apiextensions.k8s.io"].Items = compactCRDs
	data := map[string]json.RawMessage{}
	for key, list := range lists {
		encoded, _ := json.Marshal(list)
		data[key] = encoded
	}
	b, err := json.Marshal(data)
	if err != nil {
		respond(w, 500, commandResult{Error: "集群数据编码失败"})
		return
	}
	summaryCache.Lock()
	summaryCache.entries[clusterID] = summaryCacheEntry{data: b, updatedAt: time.Now()}
	summaryCache.Unlock()
	filtered, err := filterSummaryForRequest(r, b)
	if err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: "资源授权过滤失败"})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(filtered)
}

func clearSummaryCache(clusterID string) {
	summaryCache.Lock()
	if summaryCache.entries != nil {
		delete(summaryCache.entries, clusterID)
	}
	summaryCache.Unlock()
}

func readYAMLDocument(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	b, err := io.ReadAll(io.LimitReader(r.Body, maxYAMLDocumentBytes+1))
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "YAML 读取失败"})
		return nil, false
	}
	if len(b) > maxYAMLDocumentBytes {
		respond(w, http.StatusRequestEntityTooLarge, commandResult{Error: "YAML 不能超过 2 MiB"})
		return nil, false
	}
	if len(bytes.TrimSpace(b)) == 0 {
		respond(w, http.StatusBadRequest, commandResult{Error: "YAML 不能为空"})
		return nil, false
	}
	return b, true
}

func applyYAML(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	b, ok := readYAMLDocument(w, r)
	if !ok {
		return
	}
	b, err := normalizeJSONDocumentList(b)
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	b, err = decorateManagedWorkloadManifest(b, identity)
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "工作负载归属信息处理失败：" + err.Error()})
		return
	}
	if !authorizeManifestMutation(w, r, b) {
		return
	}
	if err = rejectManagedPlatformRBACManifest(r, b); err != nil {
		respond(w, http.StatusConflict, commandResult{Error: err.Error()})
		return
	}
	check := runForRequest(r, "kubectl", []string{"apply", "--dry-run=server", "--validate=true", "-f", "-"}, b)
	if !check.OK {
		if check.Error == "" {
			check.Error = "YAML 校验失败"
		}
		respond(w, 400, check)
		return
	}
	x := runForRequest(r, "kubectl", []string{"apply", "-f", "-"}, b)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}

func validateYAML(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	b, ok := readYAMLDocument(w, r)
	if !ok {
		return
	}
	b, err := normalizeJSONDocumentList(b)
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	if !authorizeManifestMutation(w, r, b) {
		return
	}
	if err = rejectManagedPlatformRBACManifest(r, b); err != nil {
		respond(w, http.StatusConflict, commandResult{Error: err.Error()})
		return
	}
	x := runForRequest(r, "kubectl", []string{"apply", "--dry-run=server", "--validate=true", "-f", "-"}, b)
	if x.OK {
		respond(w, 200, x)
	} else {
		if x.Error == "" {
			x.Error = "YAML 校验失败"
		}
		respond(w, 400, x)
	}
}

func rolloutWorkload(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	var q struct{ Namespace, Kind, Name, Action string }
	if json.NewDecoder(io.LimitReader(r.Body, 32<<10)).Decode(&q) != nil || !valid(q.Namespace, q.Kind, q.Name, q.Action) {
		respond(w, 400, commandResult{Error: "状态操作参数无效"})
		return
	}
	if !requireNamespaceAccess(w, r, q.Namespace) {
		return
	}
	allowedKind := q.Kind == "deployment" || q.Kind == "statefulset" || q.Kind == "daemonset"
	allowedAction := q.Action == "restart" || q.Action == "undo" || (q.Kind == "deployment" && (q.Action == "pause" || q.Action == "resume"))
	if !allowedKind || !allowedAction {
		respond(w, 400, commandResult{Error: "该资源不支持此状态操作"})
		return
	}
	x := runForRequest(r, "kubectl", []string{"rollout", q.Action, q.Kind + "/" + q.Name, "-n", q.Namespace}, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}

func rolloutHistory(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "method", 405)
		return
	}
	namespace, kind, name := r.URL.Query().Get("namespace"), r.URL.Query().Get("kind"), r.URL.Query().Get("name")
	if !valid(namespace, kind, name) || (kind != "deployment" && kind != "statefulset" && kind != "daemonset") {
		respond(w, 400, commandResult{Error: "发布历史参数无效"})
		return
	}
	x := runForRequest(r, "kubectl", []string{"rollout", "history", kind + "/" + name, "-n", namespace}, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}

func workloadState(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	var q struct{ Namespace, Kind, Name, Action string }
	if json.NewDecoder(io.LimitReader(r.Body, 32<<10)).Decode(&q) != nil || !valid(q.Namespace, q.Kind, q.Name, q.Action) {
		respond(w, 400, commandResult{Error: "状态操作参数无效"})
		return
	}
	if !requireNamespaceAccess(w, r, q.Namespace) {
		return
	}
	if (q.Kind != "deployment" && q.Kind != "statefulset") || (q.Action != "start" && q.Action != "stop") {
		respond(w, 400, commandResult{Error: "该资源不支持启动或停止"})
		return
	}
	resource := q.Kind + "/" + q.Name
	if q.Action == "stop" {
		current := runForRequest(r, "kubectl", []string{"get", resource, "-n", q.Namespace, "-o", "jsonpath={.spec.replicas}"}, nil)
		if !current.OK {
			respond(w, 400, current)
			return
		}
		replicas := strings.TrimSpace(current.Output)
		if replicas == "" || replicas == "0" {
			replicas = "1"
		}
		marked := runForRequest(r, "kubectl", []string{"annotate", resource, "-n", q.Namespace, "kubemanager.io/stopped-replicas=" + replicas, "--overwrite"}, nil)
		if !marked.OK {
			respond(w, 400, marked)
			return
		}
		x := runForRequest(r, "kubectl", []string{"scale", resource, "-n", q.Namespace, "--replicas=0"}, nil)
		if x.OK {
			respond(w, 200, x)
		} else {
			respond(w, 400, x)
		}
		return
	}
	saved := runForRequest(r, "kubectl", []string{"get", resource, "-n", q.Namespace, "-o", `jsonpath={.metadata.annotations.kubemanager\.io/stopped-replicas}`}, nil)
	replicas := strings.TrimSpace(saved.Output)
	if !saved.OK || replicas == "" {
		replicas = "1"
	}
	x := runForRequest(r, "kubectl", []string{"scale", resource, "-n", q.Namespace, "--replicas=" + replicas}, nil)
	if !x.OK {
		respond(w, 400, x)
		return
	}
	runForRequest(r, "kubectl", []string{"annotate", resource, "-n", q.Namespace, "kubemanager.io/stopped-replicas-"}, nil)
	respond(w, 200, x)
}
func resource(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodDelete {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	k, n, ns := r.URL.Query().Get("kind"), r.URL.Query().Get("name"), r.URL.Query().Get("namespace")
	namespaced, scopeKnown := resourceScopeForAuthorization(r, k)
	if !valid(k, n) || (namespaced && !valid(ns)) {
		respond(w, 400, commandResult{Error: "非法资源标识"})
		return
	}
	if r.Method == http.MethodGet {
		if !authorizeResourceRead(w, r, k, ns, false) {
			return
		}
		args := []string{"get", k, n, "-o", "json"}
		if namespaced {
			args = append(args, "-n", ns)
		}
		x := runForRequest(r, "kubectl", args, nil)
		if !x.OK {
			respond(w, http.StatusBadGateway, x)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(x.Output))
		return
	}
	if !authorizeResourceMutation(w, r, k, ns, namespaced, scopeKnown) {
		return
	}
	if managed, err := managedPlatformRBACResource(r, k, ns, n); err != nil {
		respond(w, http.StatusBadGateway, commandResult{Error: "RBAC 资源托管状态检查失败：" + err.Error()})
		return
	} else if managed {
		respond(w, http.StatusConflict, commandResult{Error: "该 RBAC 资源由 kubemanager 模板托管，请在用户管理中解绑"})
		return
	}
	cascade := strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("cascadeServices")), "true")
	var linkedServices []string
	if cascade {
		if _, supported := ownedWorkloadKinds[canonicalResourceName(k)]; !supported || !namespaced {
			respond(w, http.StatusBadRequest, commandResult{Error: "该资源不支持级联删除 Service"})
			return
		}
		listed := runForRequest(r, "kubectl", []string{"get", "services", "-n", ns, "-l", managedByLabelKey + "=" + managedByLabelValue, "-o", "json"}, nil)
		if !listed.OK {
			respond(w, http.StatusBadGateway, commandResult{Error: "无法确认关联 Service，已取消删除", Output: listed.Output})
			return
		}
		var err error
		linkedServices, err = filterOwnedCascadeServices([]byte(listed.Output), n, canonicalResourceName(k))
		if err != nil {
			respond(w, http.StatusBadGateway, commandResult{Error: err.Error()})
			return
		}
	}
	args := []string{"delete", k, n, "--wait=false"}
	if namespaced {
		args = append(args, "-n", ns)
	}
	x := runForRequest(r, "kubectl", args, nil)
	if !x.OK {
		respond(w, 400, x)
		return
	}
	if len(linkedServices) > 0 {
		serviceArgs := append([]string{"delete", "service"}, linkedServices...)
		serviceArgs = append(serviceArgs, "--wait=false", "-n", ns)
		servicesDeleted := runForRequest(r, "kubectl", serviceArgs, nil)
		if !servicesDeleted.OK {
			respond(w, http.StatusBadGateway, commandResult{Error: "工作负载已删除，但关联 Service 删除失败：" + servicesDeleted.Error, Output: x.Output + servicesDeleted.Output})
			return
		}
		x.Output += servicesDeleted.Output
	}
	respond(w, 200, x)
}
func image(w http.ResponseWriter, r *http.Request) {
	if r.Method != "PATCH" {
		http.Error(w, "method", 405)
		return
	}
	var q struct{ Namespace, Kind, Name, Deployment, Container, Image string }
	if json.NewDecoder(r.Body).Decode(&q) != nil {
		respond(w, 400, commandResult{Error: "参数无效"})
		return
	}
	if q.Name == "" {
		q.Name = q.Deployment
	}
	if q.Kind == "" {
		q.Kind = "deployment"
	}
	if !requireNamespaceAccess(w, r, q.Namespace) {
		return
	}
	allowed := q.Kind == "deployment" || q.Kind == "statefulset" || q.Kind == "daemonset"
	if !allowed || !valid(q.Namespace, q.Kind, q.Name, q.Container, q.Image) {
		respond(w, 400, commandResult{Error: "参数无效"})
		return
	}
	x := runForRequest(r, "kubectl", []string{"set", "image", q.Kind + "/" + q.Name, q.Container + "=" + q.Image, "-n", q.Namespace}, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}
func scale(w http.ResponseWriter, r *http.Request) {
	if r.Method != "PATCH" {
		http.Error(w, "method", 405)
		return
	}
	var q struct {
		Namespace, Kind, Name string
		Replicas              int
	}
	if json.NewDecoder(r.Body).Decode(&q) != nil || !valid(q.Namespace, q.Kind, q.Name) || q.Replicas < 0 || q.Replicas > 1000 {
		respond(w, 400, commandResult{Error: "参数无效"})
		return
	}
	if !requireNamespaceAccess(w, r, q.Namespace) {
		return
	}
	x := runForRequest(r, "kubectl", []string{"scale", q.Kind + "/" + q.Name, "--replicas", fmt.Sprint(q.Replicas), "-n", q.Namespace}, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}

func newPortForwardID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return "pf-" + hex.EncodeToString(raw[:]), nil
}

func portForwardAPI(w http.ResponseWriter, r *http.Request) {
	clusterID := clusterIDFromRequest(r)
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	portForwards.Lock()
	if portForwards.Items == nil {
		portForwards.Items = map[string]*portForwardSession{}
	}
	portForwards.Unlock()
	if r.Method == "GET" {
		portForwards.Lock()
		items := make([]map[string]any, 0, len(portForwards.Items))
		for _, s := range portForwards.Items {
			if !portForwardSessionAllowed(identity, s) {
				continue
			}
			items = append(items, map[string]any{"id": s.ID, "cluster": s.Cluster, "namespace": s.Namespace, "service": s.Service, "port": s.ServicePort, "servicePort": s.ServicePort, "localPort": s.LocalPort, "url": "/forward/" + s.ID + "/", "log": s.Output.String(), "startedAt": s.StartedAt})
		}
		portForwards.Unlock()
		respond(w, 200, map[string]any{"items": items})
		return
	}
	if r.Method == "DELETE" {
		id := r.URL.Query().Get("id")
		if !valid(id) {
			respond(w, 400, commandResult{Error: "端口转发会话无效"})
			return
		}
		portForwards.Lock()
		s := portForwards.Items[id]
		portForwards.Unlock()
		if !portForwardSessionAllowed(identity, s) {
			respond(w, 404, commandResult{Error: "端口转发会话不存在"})
			return
		}
		if !requireNamespaceAccessForCluster(w, r, s.Cluster, s.Namespace) {
			return
		}
		var killErr error
		if s.Cmd.Process != nil {
			killErr = s.Cmd.Process.Kill()
		}
		select {
		case <-s.Done:
			respond(w, 200, commandResult{OK: true, Output: "端口转发已停止"})
		case <-time.After(5 * time.Second):
			if killErr != nil {
				respond(w, 500, commandResult{Error: "停止端口转发失败: " + killErr.Error()})
			} else {
				respond(w, 504, commandResult{Error: "等待端口转发退出超时"})
			}
		}
		return
	}
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	var q struct {
		Namespace, Service string
		Port, LocalPort    int
	}
	if json.NewDecoder(io.LimitReader(r.Body, 32<<10)).Decode(&q) != nil || !valid(q.Namespace, q.Service) || q.Port < 1 || q.Port > 65535 || (q.LocalPort != 0 && (q.LocalPort < 1024 || q.LocalPort > 65535)) {
		respond(w, 400, commandResult{Error: "端口转发参数无效"})
		return
	}
	if !requireNamespaceAccess(w, r, q.Namespace) {
		return
	}
	listenAddress := "127.0.0.1:0"
	if q.LocalPort != 0 {
		listenAddress = fmt.Sprintf("127.0.0.1:%d", q.LocalPort)
	}
	listener, err := net.Listen("tcp", listenAddress)
	if err != nil {
		message := "无法分配平台本地端口"
		if q.LocalPort != 0 {
			message = "指定的本地端口已被占用；可在端口转发会话列表中停止旧会话，或留空自动分配端口"
		}
		respond(w, http.StatusConflict, commandResult{Error: message})
		return
	}
	localPort := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	id, err := newPortForwardID()
	if err != nil {
		respond(w, 500, commandResult{Error: "生成端口转发会话 ID 失败"})
		return
	}
	cmd, err := detachedCommandForRequest(r, "kubectl", "port-forward", "service/"+q.Service, fmt.Sprintf("%d:%d", localPort, q.Port), "-n", q.Namespace, "--address=127.0.0.1")
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	cmd.WaitDelay = 5 * time.Second
	output := newBoundedBuffer(portForwardLogLimit)
	cmd.Stdout = output
	cmd.Stderr = output
	s := &portForwardSession{ID: id, OwnerID: identity.ID, Cluster: clusterID, Namespace: q.Namespace, Service: q.Service, ServicePort: q.Port, LocalPort: localPort, StartedAt: time.Now(), Cmd: cmd, Output: output, Done: make(chan struct{})}
	portForwards.Lock()
	if len(portForwards.Items) >= maxPortForwardSessions {
		portForwards.Unlock()
		respond(w, http.StatusTooManyRequests, commandResult{Error: fmt.Sprintf("端口转发会话已达到上限（%d）", maxPortForwardSessions)})
		return
	}
	if _, exists := portForwards.Items[id]; exists {
		portForwards.Unlock()
		respond(w, 500, commandResult{Error: "端口转发会话 ID 冲突，请重试"})
		return
	}
	if err := cmd.Start(); err != nil {
		portForwards.Unlock()
		respond(w, 500, commandResult{Error: err.Error()})
		return
	}
	portForwards.Items[id] = s
	portForwards.Unlock()
	go func() {
		_ = cmd.Wait()
		portForwards.Lock()
		if portForwards.Items[id] == s {
			delete(portForwards.Items, id)
		}
		portForwards.Unlock()
		close(s.Done)
	}()
	ready := false
	for i := 0; i < 30; i++ {
		conn, dialErr := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", localPort), 100*time.Millisecond)
		if dialErr == nil {
			conn.Close()
			ready = true
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !ready {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		select {
		case <-s.Done:
		case <-time.After(5 * time.Second):
		}
		respond(w, 400, commandResult{Error: "端口转发启动失败", Output: output.String()})
		return
	}
	select {
	case <-s.Done:
		respond(w, 400, commandResult{Error: "端口转发启动后立即退出", Output: output.String()})
		return
	default:
	}
	respond(w, 200, map[string]any{"ok": true, "id": id, "cluster": clusterID, "url": "/forward/" + id + "/", "namespace": q.Namespace, "service": q.Service, "port": q.Port, "servicePort": q.Port, "localPort": localPort, "log": output.String(), "startedAt": s.StartedAt})
}
func portForwardProxy(w http.ResponseWriter, r *http.Request) {
	parts := strings.SplitN(strings.TrimPrefix(r.URL.Path, "/forward/"), "/", 2)
	if len(parts) == 0 || !valid(parts[0]) {
		http.NotFound(w, r)
		return
	}
	portForwards.Lock()
	s := portForwards.Items[parts[0]]
	portForwards.Unlock()
	if s == nil {
		http.Error(w, "端口转发会话已结束", http.StatusGone)
		return
	}
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	if !portForwardSessionAllowed(identity, s) {
		respond(w, http.StatusForbidden, commandResult{Error: "当前用户无权访问该端口转发会话"})
		return
	}
	target, _ := url.Parse("http://127.0.0.1:" + strconv.Itoa(s.LocalPort))
	proxy := newIsolatedPortForwardProxy(target)
	if len(parts) == 2 {
		r.URL.Path = "/" + parts[1]
	} else {
		r.URL.Path = "/"
	}
	proxy.ServeHTTP(w, r)
}
func getYAML(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "method", 405)
		return
	}
	k, n, ns := r.URL.Query().Get("kind"), r.URL.Query().Get("name"), r.URL.Query().Get("namespace")
	namespaced := resourceIsNamespaced(r, k)
	if !valid(k, n) || (namespaced && !valid(ns)) {
		respond(w, 400, commandResult{Error: "非法资源标识"})
		return
	}
	if !authorizeResourceRead(w, r, k, ns, false) {
		return
	}
	args := []string{"get", k, n, "-o", "yaml"}
	if namespaced {
		args = append(args, "-n", ns)
	}
	x := runForRequest(r, "kubectl", args, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}
func getLogs(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "method", 405)
		return
	}
	n, ns, container := r.URL.Query().Get("name"), r.URL.Query().Get("namespace"), r.URL.Query().Get("container")
	if !valid(n, ns) || (container != "" && !valid(container)) {
		respond(w, 400, commandResult{Error: "非法 Pod 标识"})
		return
	}
	if !requireNamespaceAccess(w, r, ns) {
		return
	}
	tail, since := r.URL.Query().Get("tail"), r.URL.Query().Get("since")
	allowedTail := map[string]bool{"100": true, "500": true, "1000": true, "5000": true}
	allowedSince := map[string]bool{"": true, "5m": true, "15m": true, "1h": true, "6h": true, "24h": true}
	if !allowedTail[tail] {
		tail = "1000"
	}
	if !allowedSince[since] {
		respond(w, 400, commandResult{Error: "日志时间范围无效"})
		return
	}
	args := []string{"logs", n, "-n", ns, "--tail=" + tail, "--timestamps=true"}
	if since != "" {
		args = append(args, "--since="+since)
	}
	if r.URL.Query().Get("previous") == "true" {
		args = append(args, "--previous=true")
	}
	if container != "" {
		args = append(args, "-c", container)
	} else {
		args = append(args, "--all-containers=true")
	}
	x := runForRequest(r, "kubectl", args, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}

type webSocketReadError struct {
	code    uint16
	message string
}

func (e *webSocketReadError) Error() string { return e.message }

// These ioctl request values are stable across the Linux architectures used by
// the scratch image. Keeping them here avoids a runtime helper or extra module.
const (
	linuxTIOCSPTLCK = uintptr(0x40045431)
	linuxTIOCGPTN   = uintptr(0x80045430)
	linuxTCGETS     = uintptr(0x5401)
	linuxTCSETS     = uintptr(0x5402)
	linuxTIOCSWINSZ = uintptr(0x5414)
)

type linuxWindowSize struct {
	Rows, Columns uint16
	X, Y          uint16
}

func linuxIoctl(fd, request uintptr, argument unsafe.Pointer) error {
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, fd, request, uintptr(argument))
	if errno != 0 {
		return errno
	}
	return nil
}

func setLinuxPTYRaw(slave *os.File) error {
	var state syscall.Termios
	if err := linuxIoctl(slave.Fd(), linuxTCGETS, unsafe.Pointer(&state)); err != nil {
		return err
	}
	state.Iflag &^= syscall.BRKINT | syscall.ICRNL | syscall.INPCK | syscall.ISTRIP | syscall.IXON
	state.Oflag &^= syscall.OPOST
	state.Cflag &^= syscall.CSIZE | syscall.PARENB
	state.Cflag |= syscall.CS8
	state.Lflag &^= syscall.ECHO | syscall.ICANON | syscall.IEXTEN | syscall.ISIG
	state.Cc[syscall.VMIN] = 1
	state.Cc[syscall.VTIME] = 0
	return linuxIoctl(slave.Fd(), linuxTCSETS, unsafe.Pointer(&state))
}

func openLinuxPTY(rows, columns int) (*os.File, *os.File, error) {
	if runtime.GOOS != "linux" {
		return nil, nil, fmt.Errorf("interactive PTY is only available on Linux")
	}
	master, err := os.OpenFile("/dev/ptmx", os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		return nil, nil, err
	}
	closeMaster := true
	defer func() {
		if closeMaster {
			_ = master.Close()
		}
	}()
	var unlock int32
	if err = linuxIoctl(master.Fd(), linuxTIOCSPTLCK, unsafe.Pointer(&unlock)); err != nil {
		return nil, nil, fmt.Errorf("unlock ptmx: %w", err)
	}
	var number uint32
	if err = linuxIoctl(master.Fd(), linuxTIOCGPTN, unsafe.Pointer(&number)); err != nil {
		return nil, nil, fmt.Errorf("resolve PTY number: %w", err)
	}
	slave, err := os.OpenFile(fmt.Sprintf("/dev/pts/%d", number), os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		return nil, nil, err
	}
	if err = setLinuxPTYRaw(slave); err != nil {
		_ = slave.Close()
		return nil, nil, fmt.Errorf("configure PTY: %w", err)
	}
	size := linuxWindowSize{Rows: uint16(rows), Columns: uint16(columns)}
	if err = linuxIoctl(slave.Fd(), linuxTIOCSWINSZ, unsafe.Pointer(&size)); err != nil {
		_ = slave.Close()
		return nil, nil, fmt.Errorf("set PTY size: %w", err)
	}
	closeMaster = false
	return master, slave, nil
}

func terminalDimension(raw string, fallback, minimum, maximum int) int {
	value, err := strconv.Atoi(raw)
	if err != nil || value < minimum || value > maximum {
		return fallback
	}
	return value
}

type terminalWebSocketWriter struct {
	conn   net.Conn
	mu     *sync.Mutex
	onFail func()
}

func (w *terminalWebSocketWriter) Write(payload []byte) (int, error) {
	if len(payload) == 0 {
		return 0, nil
	}
	w.mu.Lock()
	err := writeWSFrameWithDeadline(w.conn, 0x1, payload, 10*time.Second)
	w.mu.Unlock()
	if err != nil {
		w.onFail()
		return 0, err
	}
	return len(payload), nil
}

func headerHasToken(value, token string) bool {
	for _, part := range strings.Split(value, ",") {
		if strings.EqualFold(strings.TrimSpace(part), token) {
			return true
		}
	}
	return false
}

func terminal(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	ns, pod, container, shell := q.Get("namespace"), q.Get("pod"), q.Get("container"), q.Get("shell")
	columns := terminalDimension(q.Get("cols"), 120, 20, 500)
	rows := terminalDimension(q.Get("rows"), 36, 5, 300)
	key := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key"))
	decodedKey, keyErr := base64.StdEncoding.DecodeString(key)
	if !webSocketSameOrigin(r) {
		http.Error(w, "terminal origin rejected", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet || !valid(ns, pod, container) || (shell != "/bin/sh" && shell != "/bin/bash") || !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") || !headerHasToken(r.Header.Get("Connection"), "upgrade") || r.Header.Get("Sec-WebSocket-Version") != "13" || keyErr != nil || len(decodedKey) != 16 {
		http.Error(w, "invalid terminal request", http.StatusBadRequest)
		return
	}
	if !requireNamespaceAccess(w, r, ns) {
		return
	}
	shellAuditStarted := time.Now()
	recordAuditEvent(r, "container.shell.open", ns, "Pod", pod, http.StatusSwitchingProtocols, 0, "container="+container+",shell="+shell)
	defer func() {
		recordAuditEvent(r, "container.shell.close", ns, "Pod", pod, http.StatusOK, int(time.Since(shellAuditStarted).Milliseconds()), "container="+container+",shell="+shell)
	}()
	master, slave, err := openLinuxPTY(rows, columns)
	if err != nil {
		http.Error(w, "interactive terminal unavailable: "+err.Error(), http.StatusInternalServerError)
		return
	}
	defer master.Close()
	defer slave.Close()
	h, ok := w.(http.Hijacker)
	if !ok {
		_ = slave.Close()
		http.Error(w, "websocket unsupported", http.StatusInternalServerError)
		return
	}
	conn, rw, err := h.Hijack()
	if err != nil {
		_ = slave.Close()
		return
	}
	defer conn.Close()
	sum := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	accept := base64.StdEncoding.EncodeToString(sum[:])
	if _, err = fmt.Fprintf(rw, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", accept); err != nil {
		return
	}
	if err = rw.Flush(); err != nil {
		return
	}

	stopped := make(chan struct{})
	var stopOnce sync.Once
	stop := func() { stopOnce.Do(func() { close(stopped) }) }
	var wsMu sync.Mutex
	wsOutput := &terminalWebSocketWriter{conn: conn, mu: &wsMu, onFail: stop}
	cmd, err := commandForRequest(r, "kubectl", "exec", "-i", "-t", pod, "-n", ns, "-c", container, "--", shell)
	if err != nil {
		wsMu.Lock()
		_ = writeWSFrameWithDeadline(conn, 0x1, []byte("cluster connection failed: "+err.Error()), time.Second)
		_ = writeWSFrameWithDeadline(conn, 0x8, []byte{0x03, 0xf3}, time.Second)
		wsMu.Unlock()
		return
	}
	cmd.Stdin = slave
	cmd.Stdout = slave
	cmd.Stderr = slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true, Ctty: 0}
	cmd.WaitDelay = 5 * time.Second
	if err = cmd.Start(); err != nil {
		_ = slave.Close()
		wsMu.Lock()
		_ = writeWSFrameWithDeadline(conn, 0x1, []byte("terminal start failed: "+err.Error()), time.Second)
		_ = writeWSFrameWithDeadline(conn, 0x8, []byte{0x03, 0xf3}, time.Second)
		wsMu.Unlock()
		return
	}
	_ = slave.Close()

	processDone := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(processDone)
		stop()
	}()

	input := make(chan []byte, 16)
	outputDone := make(chan struct{})
	var ioWG sync.WaitGroup
	ioWG.Add(3)
	go func() {
		defer ioWG.Done()
		defer close(outputDone)
		buffer := make([]byte, 4096)
		for {
			n, readErr := master.Read(buffer)
			if n > 0 {
				if _, writeErr := wsOutput.Write(buffer[:n]); writeErr != nil {
					stop()
					return
				}
			}
			if readErr != nil {
				stop()
				return
			}
		}
	}()
	go func() {
		defer ioWG.Done()
		defer close(input)
		for {
			opcode, payload, readErr := readWS(rw.Reader)
			if readErr != nil {
				if protocolErr, ok := readErr.(*webSocketReadError); ok {
					closePayload := append([]byte{byte(protocolErr.code >> 8), byte(protocolErr.code)}, []byte(protocolErr.message)...)
					if len(closePayload) > 125 {
						closePayload = closePayload[:125]
					}
					wsMu.Lock()
					_ = writeWSFrameWithDeadline(conn, 0x8, closePayload, time.Second)
					wsMu.Unlock()
				}
				stop()
				return
			}
			switch opcode {
			case 0x1, 0x2:
				select {
				case input <- payload:
				default:
					wsMu.Lock()
					_ = writeWSFrameWithDeadline(conn, 0x8, []byte{0x03, 0xf1}, time.Second)
					wsMu.Unlock()
					stop()
					return
				}
			case 0x8:
				wsMu.Lock()
				_ = writeWSFrameWithDeadline(conn, 0x8, payload, time.Second)
				wsMu.Unlock()
				stop()
				return
			case 0x9:
				wsMu.Lock()
				pongErr := writeWSFrameWithDeadline(conn, 0xa, payload, 5*time.Second)
				wsMu.Unlock()
				if pongErr != nil {
					stop()
					return
				}
			case 0xa:
			}
		}
	}()
	go func() {
		defer ioWG.Done()
		for payload := range input {
			if len(payload) == 0 {
				continue
			}
			if _, writeErr := master.Write(payload); writeErr != nil {
				stop()
				return
			}
		}
	}()

	<-stopped
	processExited := false
	select {
	case <-processDone:
		processExited = true
		select {
		case <-outputDone:
		case <-time.After(100 * time.Millisecond):
		}
	case <-time.After(200 * time.Millisecond):
	}
	if !processExited && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	if !processExited {
		select {
		case <-processDone:
		case <-time.After(5 * time.Second):
		}
	}
	wsMu.Lock()
	_ = writeWSFrameWithDeadline(conn, 0x8, []byte{0x03, 0xe8}, time.Second)
	wsMu.Unlock()
	_ = conn.Close()
	_ = master.Close()
	ioWG.Wait()
}

func writeWSFrameWithDeadline(conn net.Conn, opcode byte, payload []byte, timeout time.Duration) error {
	if err := conn.SetWriteDeadline(time.Now().Add(timeout)); err != nil {
		return err
	}
	err := writeWSFrame(conn, opcode, payload)
	_ = conn.SetWriteDeadline(time.Time{})
	return err
}

func writeWSFrame(w io.Writer, opcode byte, payload []byte) error {
	if opcode >= 0x8 && len(payload) > 125 {
		return fmt.Errorf("websocket control frame too large")
	}
	var header [10]byte
	header[0] = 0x80 | opcode
	headerLength := 2
	switch {
	case len(payload) < 126:
		header[1] = byte(len(payload))
	case len(payload) <= 65535:
		header[1] = 126
		binary.BigEndian.PutUint16(header[2:4], uint16(len(payload)))
		headerLength = 4
	default:
		header[1] = 127
		binary.BigEndian.PutUint64(header[2:10], uint64(len(payload)))
		headerLength = 10
	}
	if err := writeAll(w, header[:headerLength]); err != nil {
		return err
	}
	return writeAll(w, payload)
}

func writeAll(w io.Writer, payload []byte) error {
	for len(payload) > 0 {
		n, err := w.Write(payload)
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrShortWrite
		}
		payload = payload[n:]
	}
	return nil
}

func readWS(r *bufio.Reader) (byte, []byte, error) {
	first, err := r.ReadByte()
	if err != nil {
		return 0, nil, err
	}
	second, err := r.ReadByte()
	if err != nil {
		return 0, nil, err
	}
	if first&0x70 != 0 {
		return 0, nil, &webSocketReadError{code: 1002, message: "websocket RSV bits are not supported"}
	}
	opcode := first & 0x0f
	final := first&0x80 != 0
	control := opcode >= 0x8
	switch opcode {
	case 0x1, 0x2:
		if !final {
			return 0, nil, &webSocketReadError{code: 1002, message: "fragmented websocket messages are not supported"}
		}
	case 0x8, 0x9, 0xa:
		if !final {
			return 0, nil, &webSocketReadError{code: 1002, message: "fragmented websocket control frame"}
		}
	default:
		return 0, nil, &webSocketReadError{code: 1002, message: "unsupported websocket opcode"}
	}
	if second&0x80 == 0 {
		return 0, nil, &webSocketReadError{code: 1002, message: "client websocket frames must be masked"}
	}
	length := uint64(second & 0x7f)
	if length == 126 {
		var short uint16
		if err = binary.Read(r, binary.BigEndian, &short); err != nil {
			return 0, nil, err
		}
		length = uint64(short)
	} else if length == 127 {
		if err = binary.Read(r, binary.BigEndian, &length); err != nil {
			return 0, nil, err
		}
	}
	if control && length > 125 {
		return 0, nil, &webSocketReadError{code: 1002, message: "websocket control frame too large"}
	}
	if length > maxWebSocketFrameSize {
		return 0, nil, &webSocketReadError{code: 1009, message: "websocket frame exceeds terminal limit"}
	}
	var mask [4]byte
	if _, err = io.ReadFull(r, mask[:]); err != nil {
		return 0, nil, err
	}
	payload := make([]byte, int(length))
	if _, err = io.ReadFull(r, payload); err != nil {
		return 0, nil, err
	}
	for i := range payload {
		payload[i] ^= mask[i%len(mask)]
	}
	if opcode == 0x8 && len(payload) == 1 {
		return 0, nil, &webSocketReadError{code: 1002, message: "invalid websocket close payload"}
	}
	return opcode, payload, nil
}

func containerFile(w http.ResponseWriter, r *http.Request) {
	if r.Method == "GET" {
		q := r.URL.Query()
		ns, pod, c, p := q.Get("namespace"), q.Get("pod"), q.Get("container"), q.Get("path")
		if !valid(ns, pod, c) || !safePath.MatchString(p) {
			http.Error(w, "invalid", 400)
			return
		}
		if !requireNamespaceAccess(w, r, ns) {
			return
		}
		cmd, err := commandForRequest(r, "kubectl", "exec", pod, "-n", ns, "-c", c, "--", "cat", p)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
			return
		}
		out, err := cmd.Output()
		if err != nil {
			respond(w, 400, commandResult{Error: err.Error()})
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", "attachment; filename="+filepath.Base(p))
		w.Write(out)
		return
	}
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 50<<20)
	if r.ParseMultipartForm(50<<20) != nil {
		respond(w, 400, commandResult{Error: "上传内容无效"})
		return
	}
	ns, pod, c, p := r.FormValue("namespace"), r.FormValue("pod"), r.FormValue("container"), r.FormValue("path")
	if !valid(ns, pod, c) || !safePath.MatchString(p) {
		respond(w, 400, commandResult{Error: "路径或资源标识无效"})
		return
	}
	if !requireNamespaceAccess(w, r, ns) {
		return
	}
	f, h, err := r.FormFile("file")
	if err != nil {
		respond(w, 400, commandResult{Error: "缺少文件"})
		return
	}
	defer f.Close()
	dest := p
	if strings.HasSuffix(p, "/") {
		filename := filepath.Base(h.Filename)
		if !valid(filename) {
			respond(w, 400, commandResult{Error: "文件名无效"})
			return
		}
		dest += filename
	}
	b, err := io.ReadAll(f)
	if err != nil {
		respond(w, 400, commandResult{Error: "读取上传文件失败"})
		return
	}
	x := runForRequest(r, "kubectl", []string{"exec", "-i", pod, "-n", ns, "-c", c, "--", "sh", "-c", "cat > " + dest}, b)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}

func containerFiles(w http.ResponseWriter, r *http.Request) {
	if r.Method == "GET" {
		q := r.URL.Query()
		ns, pod, container, path, action := q.Get("namespace"), q.Get("pod"), q.Get("container"), q.Get("path"), q.Get("action")
		if !valid(ns, pod, container) || !validContainerPath(path) {
			respond(w, 400, commandResult{Error: "容器文件参数无效"})
			return
		}
		if !requireNamespaceAccess(w, r, ns) {
			return
		}
		if action == "read" {
			x := runForRequest(r, "kubectl", []string{"exec", pod, "-n", ns, "-c", container, "--", "cat", path}, nil)
			if !x.OK {
				respond(w, 400, x)
				return
			}
			respond(w, 200, x)
			return
		}
		x := runForRequest(r, "kubectl", []string{"exec", pod, "-n", ns, "-c", container, "--", "sh", "-c", `ls -Ap1 "$1"`, "sh", path}, nil)
		if !x.OK {
			respond(w, 400, x)
			return
		}
		items := []map[string]any{}
		for _, line := range strings.Split(strings.TrimSpace(x.Output), "\n") {
			name := strings.TrimSpace(line)
			if name == "" || name == "./" || name == "../" {
				continue
			}
			directory := strings.HasSuffix(name, "/")
			name = strings.TrimSuffix(name, "/")
			items = append(items, map[string]any{"name": name, "directory": directory})
		}
		respond(w, 200, map[string]any{"path": path, "items": items})
		return
	}
	var q struct {
		Namespace, Pod, Container, Path, Content string
	}
	if json.NewDecoder(io.LimitReader(r.Body, 2<<20)).Decode(&q) != nil || !valid(q.Namespace, q.Pod, q.Container) || !validContainerPath(q.Path) {
		respond(w, 400, commandResult{Error: "容器文件参数无效"})
		return
	}
	if !requireNamespaceAccess(w, r, q.Namespace) {
		return
	}
	if r.Method == "PUT" {
		x := runForRequest(r, "kubectl", []string{"exec", "-i", q.Pod, "-n", q.Namespace, "-c", q.Container, "--", "sh", "-c", `cat > "$1"`, "sh", q.Path}, []byte(q.Content))
		if x.OK {
			respond(w, 200, x)
		} else {
			respond(w, 400, x)
		}
		return
	}
	if r.Method == "DELETE" {
		x := runForRequest(r, "kubectl", []string{"exec", q.Pod, "-n", q.Namespace, "-c", q.Container, "--", "rm", "-f", "--", q.Path}, nil)
		if x.OK {
			respond(w, 200, x)
		} else {
			respond(w, 400, x)
		}
		return
	}
	http.Error(w, "method", 405)
}

func validContainerPath(path string) bool {
	return path == "/" || safePath.MatchString(path)
}
func execContainer(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	var q struct{ Namespace, Pod, Container, Command string }
	if json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&q) != nil || !valid(q.Namespace, q.Pod, q.Container) || strings.TrimSpace(q.Command) == "" {
		respond(w, 400, commandResult{Error: "控制台参数无效"})
		return
	}
	if !requireNamespaceAccess(w, r, q.Namespace) {
		return
	}
	x := runForRequest(r, "kubectl", []string{"exec", q.Pod, "-n", q.Namespace, "-c", q.Container, "--", "sh", "-lc", q.Command}, nil)
	if x.OK {
		respond(w, 200, x)
	} else {
		respond(w, 400, x)
	}
}

func completeContainer(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	var q struct{ Namespace, Pod, Container, Prefix string }
	if json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&q) != nil || !valid(q.Namespace, q.Pod, q.Container) {
		respond(w, 400, commandResult{Error: "补全参数无效"})
		return
	}
	if !requireNamespaceAccess(w, r, q.Namespace) {
		return
	}
	prefixOK := regexp.MustCompile(`^[a-zA-Z0-9_./@+-]*$`)
	if !prefixOK.MatchString(q.Prefix) {
		respond(w, 400, commandResult{Error: "当前输入不支持补全"})
		return
	}
	script := `p="$1"; case "$p" in */*) d="${p%/*}"; b="${p##*/}"; [ -z "$d" ] && d=/; for x in "$d"/"$b"*; do [ -e "$x" ] || continue; [ -d "$x" ] && x="$x/"; printf '%s\n' "$x"; done ;; *) old="$IFS"; IFS=:; for d in $PATH; do [ -d "$d" ] || continue; for x in "$d"/"$p"*; do [ -x "$x" ] && printf '%s\n' "${x##*/}"; done; done; IFS="$old" ;; esac`
	x := runForRequest(r, "kubectl", []string{"exec", q.Pod, "-n", q.Namespace, "-c", q.Container, "--", "sh", "-c", script, "sh", q.Prefix}, nil)
	if !x.OK {
		respond(w, 400, x)
		return
	}
	lines, seen, unique := strings.Split(strings.TrimSpace(x.Output), "\n"), map[string]bool{}, []string{}
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "//") {
			line = line[1:]
		}
		if line != "" && !seen[line] {
			seen[line] = true
			unique = append(unique, line)
		}
	}
	respond(w, 200, map[string]any{"ok": true, "items": unique})
}

// runForRequestSeparated keeps stdout and stderr apart. Helm writes permission
// and connection warnings to stderr; merging them into "helm list -o json"
// corrupts the payload and leaves the UI stuck on its loading state.
func runForRequestSeparated(r *http.Request, timeout time.Duration, name string, args []string, stdin []byte) (stdout, stderr string, err error) {
	path, resolveErr := kubeconfigForCluster(clusterIDFromRequest(r))
	if resolveErr != nil {
		return "", "", resolveErr
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	cmd := commandWithKubeconfig(ctx, path, name, args...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var out, errOut bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errOut
	runErr := cmd.Run()
	if ctx.Err() == context.DeadlineExceeded {
		return out.String(), errOut.String(), fmt.Errorf("命令执行超时")
	}
	return out.String(), errOut.String(), runErr
}

// runHelmForRequest runs a helm command with clean stdout. On failure the
// stderr diagnostics are surfaced instead of the generic process error.
func runHelmForRequest(r *http.Request, timeout time.Duration, args []string, stdin []byte) commandResult {
	stdout, stderr, runErr := runForRequestSeparated(r, timeout, "helm", args, stdin)
	result := commandResult{OK: runErr == nil, Output: stdout}
	if runErr != nil {
		detail := strings.TrimSpace(stderr)
		if detail == "" {
			detail = strings.TrimSpace(stdout)
		}
		if detail == "" {
			detail = runErr.Error()
		}
		if len(detail) > 2000 {
			detail = detail[:2000]
		}
		result.Error = detail
	}
	return result
}

// helmListPayload validates the output of "helm list -A -o json". Only stdout
// may be used as the JSON body; stderr is reserved for diagnostics. It returns
// the payload and, on failure, a human-readable detail string.
func helmListPayload(stdout, stderr string, runErr error) (string, string) {
	detail := strings.TrimSpace(stderr)
	if detail == "" {
		detail = strings.TrimSpace(stdout)
	}
	clip := func(value string) string {
		if len(value) > 800 {
			return value[:800]
		}
		return value
	}
	if runErr != nil {
		if detail == "" {
			detail = runErr.Error()
		}
		return "", clip(detail)
	}
	payload := strings.TrimSpace(stdout)
	if !strings.HasPrefix(payload, "[") {
		problem := detail
		if problem == "" {
			problem = payload
		}
		if problem == "" {
			problem = "helm 未返回任何数据"
		}
		return "", clip(problem)
	}
	return payload, ""
}

func helm(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case "GET":
		// --all includes pending-install / pending-upgrade / uninstalling /
		// superseded releases; without it Helm only returns deployed + failed,
		// so failed installations silently disappear from the UI.
		stdout, stderr, runErr := runForRequestSeparated(r, 30*time.Second, "helm", []string{"list", "-A", "-o", "json", "--all"}, nil)
		payload, detail := helmListPayload(stdout, stderr, runErr)
		if detail != "" {
			respond(w, 500, commandResult{Error: "读取 Helm Release 失败", Output: detail})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(payload))
	case "POST":
		var q struct{ Release, Chart, Namespace, Values string }
		if json.NewDecoder(r.Body).Decode(&q) != nil || !valid(q.Release, q.Chart, q.Namespace) {
			respond(w, 400, commandResult{Error: "参数无效"})
			return
		}
		args := []string{"upgrade", "--install", q.Release, q.Chart, "-n", q.Namespace, "--create-namespace", "--wait", "--timeout", "90s"}
		if helmChartUsesRepository(q.Chart) {
			if synced := ensureHelmRepositories(); !synced.OK {
				respond(w, 400, synced)
				return
			}
		}
		if q.Values != "" {
			args = append(args, "--set", q.Values)
		}
		x := runHelmForRequest(r, 120*time.Second, args, nil)
		if x.OK {
			respond(w, 200, x)
		} else {
			respond(w, 400, x)
		}
	case "DELETE":
		rel, ns := r.URL.Query().Get("release"), r.URL.Query().Get("namespace")
		if !valid(rel, ns) {
			respond(w, 400, commandResult{Error: "参数无效"})
			return
		}
		args := []string{"uninstall", rel, "-n", ns}
		// A failed or pending install never ran its lifecycle hooks, so a
		// normal uninstall can hang or error. force=1 skips hooks for cleanup.
		if r.URL.Query().Get("force") == "1" {
			args = append(args, "--no-hooks")
		}
		x := runHelmForRequest(r, 90*time.Second, args, nil)
		if x.OK {
			respond(w, 200, x)
		} else {
			respond(w, 400, x)
		}
	default:
		http.Error(w, "method", 405)
	}
}

func helmRepositories(w http.ResponseWriter, r *http.Request) {
	helmRepositoriesLegacy(w, r)
}
