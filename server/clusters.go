package main

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	managementKubeconfig = "/tmp/kubeconfig"
	clusterSecretLabel   = "kubemanager.io/managed-cluster"
)

var clusterIDPattern = regexp.MustCompile(`^[a-z0-9](?:[-a-z0-9.]{0,38}[a-z0-9])?$`)

var clusterConfigs = struct {
	sync.Mutex
	paths map[string]string
}{paths: map[string]string{"in-cluster": managementKubeconfig}}

var resourceScopes = struct {
	sync.Mutex
	clusters map[string]resourceScopeCache
}{clusters: map[string]resourceScopeCache{}}

type resourceScopeCache struct {
	values    map[string]bool
	updatedAt time.Time
}

var fixedResourceScopes = map[string]bool{
	"configmap":                              true,
	"configmaps":                             true,
	"secret":                                 true,
	"secrets":                                true,
	"serviceaccount":                         true,
	"serviceaccounts":                        true,
	"role":                                   true,
	"roles":                                  true,
	"role.rbac.authorization.k8s.io":         true,
	"roles.rbac.authorization.k8s.io":        true,
	"rolebinding":                            true,
	"rolebindings":                           true,
	"rolebinding.rbac.authorization.k8s.io":  true,
	"rolebindings.rbac.authorization.k8s.io": true,
	"clusterrole":                            false,
	"clusterroles":                           false,
	"clusterrole.rbac.authorization.k8s.io":  false,
	"clusterroles.rbac.authorization.k8s.io": false,
	"clusterrolebinding":                     false,
	"clusterrolebindings":                    false,
	"clusterrolebinding.rbac.authorization.k8s.io":  false,
	"clusterrolebindings.rbac.authorization.k8s.io": false,
}

func fixedResourceScope(kind string) (bool, bool) {
	namespaced, ok := fixedResourceScopes[strings.ToLower(strings.TrimSpace(kind))]
	return namespaced, ok
}

type managedClusterInput struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Environment string `json:"environment"`
	Kubeconfig  string `json:"kubeconfig"`
}

type managedClusterInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Context     string `json:"context"`
	Environment string `json:"environment"`
	Status      string `json:"status"`
	Nodes       int    `json:"nodes"`
	ReadyNodes  int    `json:"readyNodes"`
	Source      string `json:"source"`
	LastSeen    string `json:"lastSeen"`
	Error       string `json:"error,omitempty"`
}

type storedClusterSecret struct {
	Metadata struct {
		ResourceVersion string            `json:"resourceVersion"`
		Name            string            `json:"name"`
		Labels          map[string]string `json:"labels"`
		Annotations     map[string]string `json:"annotations"`
	} `json:"metadata"`
	Data map[string]string `json:"data"`
}

type kubeconfigCertificateInfo struct {
	Type          string `json:"type"`
	Name          string `json:"name"`
	Subject       string `json:"subject"`
	Issuer        string `json:"issuer"`
	NotBefore     string `json:"notBefore"`
	NotAfter      string `json:"notAfter"`
	DaysRemaining int    `json:"daysRemaining"`
	Status        string `json:"status"`
}

type kubeconfigValidationResult struct {
	Valid                  bool                        `json:"valid"`
	FormatValid            bool                        `json:"formatValid"`
	CertificatesValid      bool                        `json:"certificatesValid"`
	CurrentContext         string                      `json:"currentContext"`
	Cluster                string                      `json:"cluster"`
	User                   string                      `json:"user,omitempty"`
	Namespace              string                      `json:"namespace,omitempty"`
	Server                 string                      `json:"server"`
	Certificates           []kubeconfigCertificateInfo `json:"certificates"`
	Warnings               []string                    `json:"warnings"`
	externalFileReferences []string
}

type kubeconfigDocument struct {
	CurrentContext string `json:"current-context"`
	Clusters       []struct {
		Name    string `json:"name"`
		Cluster struct {
			Server                   string `json:"server"`
			CertificateAuthority     string `json:"certificate-authority"`
			CertificateAuthorityData string `json:"certificate-authority-data"`
			InsecureSkipTLSVerify    bool   `json:"insecure-skip-tls-verify"`
		} `json:"cluster"`
	} `json:"clusters"`
	Contexts []struct {
		Name    string `json:"name"`
		Context struct {
			Cluster   string `json:"cluster"`
			AuthInfo  string `json:"user"`
			Namespace string `json:"namespace"`
		} `json:"context"`
	} `json:"contexts"`
	Users []struct {
		Name string `json:"name"`
		User struct {
			ClientCertificate     string          `json:"client-certificate"`
			ClientCertificateData string          `json:"client-certificate-data"`
			ClientKey             string          `json:"client-key"`
			ClientKeyData         string          `json:"client-key-data"`
			Token                 string          `json:"token"`
			Exec                  json.RawMessage `json:"exec"`
			AuthProvider          json.RawMessage `json:"auth-provider"`
		} `json:"user"`
	} `json:"users"`
}

func clusterIDFromRequest(r *http.Request) string {
	id := strings.TrimSpace(r.Header.Get("X-Kubemanager-Cluster"))
	if id == "" {
		id = strings.TrimSpace(r.URL.Query().Get("cluster"))
	}
	if id == "" {
		return "in-cluster"
	}
	return id
}

func resourceIsNamespaced(r *http.Request, kind string) bool {
	if namespaced, ok := fixedResourceScope(kind); ok {
		return namespaced
	}
	clusterID := clusterIDFromRequest(r)
	resourceScopes.Lock()
	cached := resourceScopes.clusters[clusterID]
	resourceScopes.Unlock()
	if len(cached.values) == 0 || time.Since(cached.updatedAt) > 5*time.Minute {
		result := runForRequest(r, "kubectl", []string{"api-resources", "--no-headers", "-o", "wide"}, nil)
		if result.OK {
			values := map[string]bool{}
			for _, line := range strings.Split(result.Output, "\n") {
				fields := strings.Fields(line)
				if len(fields) < 5 || (fields[3] != "true" && fields[3] != "false") {
					continue
				}
				namespaced := fields[3] == "true"
				values[strings.ToLower(fields[0])] = namespaced
				values[strings.ToLower(fields[4])] = namespaced
				for _, short := range strings.Split(fields[1], ",") {
					if short != "" && short != "<none>" {
						values[strings.ToLower(short)] = namespaced
					}
				}
			}
			cached = resourceScopeCache{values: values, updatedAt: time.Now()}
			resourceScopes.Lock()
			resourceScopes.clusters[clusterID] = cached
			resourceScopes.Unlock()
		}
	}
	candidate := strings.ToLower(strings.SplitN(kind, ".", 2)[0])
	if namespaced, ok := cached.values[candidate]; ok {
		return namespaced
	}
	// Unknown resources are treated as namespaced to avoid accidentally
	// broadening a destructive operation.
	return true
}

func runForRequest(r *http.Request, name string, args []string, stdin []byte) commandResult {
	return runForRequestTimeout(r, 30*time.Second, name, args, stdin)
}

func runForRequestTimeout(r *http.Request, timeout time.Duration, name string, args []string, stdin []byte) commandResult {
	path, err := kubeconfigForCluster(clusterIDFromRequest(r))
	if err != nil {
		return commandResult{Error: err.Error()}
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	cmd := commandWithKubeconfig(ctx, path, name, args...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	out, commandErr := cmd.CombinedOutput()
	result := commandResult{OK: commandErr == nil, Output: string(out)}
	if commandErr != nil {
		result.Error = commandErr.Error()
		if ctx.Err() == context.DeadlineExceeded {
			result.Error = "命令执行超时"
		}
	}
	return result
}

func commandForRequest(r *http.Request, name string, args ...string) (*exec.Cmd, error) {
	path, err := kubeconfigForCluster(clusterIDFromRequest(r))
	if err != nil {
		return nil, err
	}
	return commandWithKubeconfig(r.Context(), path, name, args...), nil
}

func detachedCommandForRequest(r *http.Request, name string, args ...string) (*exec.Cmd, error) {
	path, err := kubeconfigForCluster(clusterIDFromRequest(r))
	if err != nil {
		return nil, err
	}
	return commandWithKubeconfig(context.Background(), path, name, args...), nil
}

func commandWithKubeconfig(ctx context.Context, path, name string, args ...string) *exec.Cmd {
	if name == "kubectl" {
		args = append([]string{"--kubeconfig", path}, args...)
	}
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), "KUBECONFIG="+path)
	return cmd
}

func runManagement(name string, args []string, stdin []byte) commandResult {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := commandWithKubeconfig(ctx, managementKubeconfig, name, args...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	out, err := cmd.CombinedOutput()
	result := commandResult{OK: err == nil, Output: string(out)}
	if err != nil {
		result.Error = err.Error()
	}
	return result
}

func kubeconfigForCluster(id string) (string, error) {
	if id == "" || id == "in-cluster" {
		return managementKubeconfig, nil
	}
	if !clusterIDPattern.MatchString(id) {
		return "", fmt.Errorf("集群 ID 无效")
	}
	clusterConfigs.Lock()
	path := clusterConfigs.paths[id]
	clusterConfigs.Unlock()
	if path != "" {
		if _, err := os.Stat(path); err == nil {
			return path, nil
		}
	}
	return materializeClusterKubeconfig(id)
}

func materializeClusterKubeconfig(id string) (string, error) {
	secretName := clusterSecretName(id)
	result := runManagement("kubectl", []string{"get", "secret", secretName, "-n", "kubemanager-system", "-o", "json"}, nil)
	if !result.OK {
		return "", fmt.Errorf("集群 %s 未注册或凭据不可用", id)
	}
	var secret storedClusterSecret
	if err := json.Unmarshal([]byte(result.Output), &secret); err != nil {
		return "", fmt.Errorf("解析集群凭据失败: %w", err)
	}
	raw, err := base64.StdEncoding.DecodeString(secret.Data["kubeconfig"])
	if err != nil || len(raw) == 0 {
		return "", fmt.Errorf("集群 %s 的 KubeConfig 无效", id)
	}
	directory := "/tmp/kubemanager-clusters"
	if err = os.MkdirAll(directory, 0700); err != nil {
		return "", err
	}
	path := filepath.Join(directory, id+".yaml")
	if err = os.WriteFile(path, raw, 0600); err != nil {
		return "", err
	}
	clusterConfigs.Lock()
	clusterConfigs.paths[id] = path
	clusterConfigs.Unlock()
	return path, nil
}

func clusters(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		listManagedClusters(w, r)
	case http.MethodPost, http.MethodPut:
		upsertManagedCluster(w, r)
	case http.MethodDelete:
		deleteManagedCluster(w, r)
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}

func clusterKubeconfigValidation(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	var input struct {
		Kubeconfig string `json:"kubeconfig"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&input); err != nil || strings.TrimSpace(input.Kubeconfig) == "" {
		respond(w, http.StatusBadRequest, commandResult{Error: "请粘贴完整的 KubeConfig"})
		return
	}
	validation, path, err := validateKubeconfigStructure([]byte(input.Kubeconfig), time.Now())
	if path != "" {
		defer os.Remove(path)
	}
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	respond(w, http.StatusOK, validation)
}

func clusterConnectionTest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	var input managedClusterInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&input); err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "请提供有效的 KubeConfig"})
		return
	}
	input.ID = strings.TrimSpace(input.ID)
	if strings.TrimSpace(input.Kubeconfig) == "" && clusterIDPattern.MatchString(input.ID) {
		path := managementKubeconfig
		if input.ID != "in-cluster" {
			var err error
			path, err = kubeconfigForCluster(input.ID)
			if err != nil {
				respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
				return
			}
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: "集群凭据读取失败"})
			return
		}
		input.Kubeconfig = string(raw)
	}
	if strings.TrimSpace(input.Kubeconfig) == "" {
		respond(w, http.StatusBadRequest, commandResult{Error: "请提供集群 ID 或有效的 KubeConfig"})
		return
	}
	startedAt := time.Now()
	validation, validationPath, validationErr := validateKubeconfigStructure([]byte(input.Kubeconfig), startedAt)
	if validationErr != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: validationErr.Error()})
		return
	}
	flattened, contextName, path, err := flattenAndConnectKubeconfig(validation, validationPath)
	if path != "" {
		defer os.Remove(path)
	}
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	info := inspectCluster(path, "test", input.Name, input.Environment, contextName, "KubeConfig")
	info.ID = input.ID
	version := "—"
	versionResult := runWithKubeconfig(path, "kubectl", []string{"get", "--raw=/version", "--request-timeout=10s"}, nil, 12*time.Second)
	if versionResult.OK {
		var versionPayload struct {
			GitVersion string `json:"gitVersion"`
		}
		if json.Unmarshal([]byte(versionResult.Output), &versionPayload) == nil && versionPayload.GitVersion != "" {
			version = versionPayload.GitVersion
		}
	}
	respond(w, http.StatusOK, map[string]any{
		"ok":             true,
		"cluster":        info,
		"flattenedBytes": len(flattened),
		"connection": map[string]any{
			"context":       contextName,
			"server":        validation.Server,
			"serverVersion": version,
			"nodes":         info.Nodes,
			"readyNodes":    info.ReadyNodes,
			"clusterAdmin":  true,
			"latencyMs":     time.Since(startedAt).Milliseconds(),
		},
		"certificates": validation.Certificates,
		"warnings":     validation.Warnings,
	})
}

func listManagedClusters(w http.ResponseWriter, r *http.Request) {
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	force := r.URL.Query().Get("refresh") == "1"
	items := []managedClusterInfo{}
	if clusterPermissionAllows(identity, "in-cluster") {
		items = append(items, clusterHealth.get("in-cluster", "", force, func() managedClusterInfo {
			return inspectCluster(managementKubeconfig, "in-cluster", os.Getenv("KUBEMANAGER_CLUSTER_NAME"), os.Getenv("KUBEMANAGER_CLUSTER_ENV"), "in-cluster", "ServiceAccount")
		}))
	}
	enabled, err := platformPluginEnabled(r.Context(), "multi-cluster")
	if err != nil {
		respond(w, http.StatusServiceUnavailable, commandResult{Error: "无法读取插件状态"})
		return
	}
	if !enabled {
		respond(w, http.StatusOK, items)
		return
	}
	result := runManagement("kubectl", []string{"get", "secrets", "-n", "kubemanager-system", "-l", clusterSecretLabel + "=true", "-o", "json"}, nil)
	if result.OK {
		var list struct {
			Items []storedClusterSecret `json:"items"`
		}
		if json.Unmarshal([]byte(result.Output), &list) == nil {
			extra := make([]managedClusterInfo, len(list.Items))
			var wait sync.WaitGroup
			for index, secret := range list.Items {
				id := secret.Metadata.Labels["kubemanager.io/cluster-id"]
				if !clusterIDPattern.MatchString(id) || id == "in-cluster" || !clusterPermissionAllows(identity, id) {
					continue
				}
				name, env, contextName := annotation(secret, "name", id), annotation(secret, "environment", "未分组"), annotation(secret, "context", "—")
				version := secret.Metadata.ResourceVersion
				wait.Add(1)
				go func() {
					defer wait.Done()
					extra[index] = clusterHealth.get(id, version, force, func() managedClusterInfo {
						path, err := kubeconfigForCluster(id)
						if err != nil {
							return managedClusterInfo{ID: id, Name: name, Environment: env, Context: contextName, Status: "unavailable", Source: "Secret", Error: err.Error()}
						}
						return inspectCluster(path, id, name, env, contextName, "Secret")
					})
				}()
			}
			wait.Wait()
			for _, item := range extra {
				if item.ID != "" {
					items = append(items, item)
				}
			}
		}
	}
	items = filterManagedClustersForIdentity(items, identity)
	respond(w, http.StatusOK, items)
}

func filterManagedClustersForIdentity(items []managedClusterInfo, identity platformIdentity) []managedClusterInfo {
	if !hasNamespaceScope(identity) {
		return items
	}
	visible := make([]managedClusterInfo, 0, len(items))
	for _, item := range items {
		if clusterPermissionAllows(identity, item.ID) {
			visible = append(visible, item)
		}
	}
	return visible
}

func inspectCluster(path, id, name, environment, contextName, source string) managedClusterInfo {
	if name == "" {
		name = id
	}
	if environment == "" {
		environment = "本地"
	}
	result := runWithKubeconfig(path, "kubectl", []string{"get", "nodes", "-o", "json"}, nil, 12*time.Second)
	info := managedClusterInfo{ID: id, Name: name, Context: contextName, Environment: environment, Status: "unavailable", Source: source, LastSeen: time.Now().UTC().Format(time.RFC3339)}
	if !result.OK {
		info.Error = strings.TrimSpace(result.Output + " " + result.Error)
		return info
	}
	var nodes struct {
		Items []struct {
			Status struct {
				Conditions []struct{ Type, Status string } `json:"conditions"`
			} `json:"status"`
		} `json:"items"`
	}
	if json.Unmarshal([]byte(result.Output), &nodes) != nil {
		info.Error = "节点数据解析失败"
		return info
	}
	info.Status = "connected"
	info.Nodes = len(nodes.Items)
	for _, node := range nodes.Items {
		for _, condition := range node.Status.Conditions {
			if condition.Type == "Ready" && condition.Status == "True" {
				info.ReadyNodes++
				break
			}
		}
	}
	return info
}

func upsertManagedCluster(w http.ResponseWriter, r *http.Request) {
	var input managedClusterInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&input); err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "集群参数无效"})
		return
	}
	input.ID = strings.ToLower(strings.TrimSpace(input.ID))
	input.Name = strings.TrimSpace(input.Name)
	input.Environment = strings.TrimSpace(input.Environment)
	if !clusterIDPattern.MatchString(input.ID) || input.ID == "in-cluster" || input.Name == "" {
		respond(w, http.StatusBadRequest, commandResult{Error: "请填写合法的集群 ID、名称和 KubeConfig"})
		return
	}
	if strings.TrimSpace(input.Kubeconfig) == "" && r.Method == http.MethodPut {
		stored := runManagement("kubectl", []string{"get", "secret", clusterSecretName(input.ID), "-n", "kubemanager-system", "-o", "json"}, nil)
		var secret storedClusterSecret
		if !stored.OK || json.Unmarshal([]byte(stored.Output), &secret) != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: "现有集群凭据不存在，请重新粘贴 KubeConfig"})
			return
		}
		raw, decodeErr := base64.StdEncoding.DecodeString(secret.Data["kubeconfig"])
		if decodeErr != nil || len(raw) == 0 {
			respond(w, http.StatusBadRequest, commandResult{Error: "现有集群凭据损坏，请重新粘贴 KubeConfig"})
			return
		}
		input.Kubeconfig = string(raw)
	}
	if strings.TrimSpace(input.Kubeconfig) == "" {
		respond(w, http.StatusBadRequest, commandResult{Error: "请粘贴 KubeConfig"})
		return
	}
	flattened, contextName, temporaryPath, err := validateAndFlattenKubeconfig([]byte(input.Kubeconfig))
	if temporaryPath != "" {
		defer os.Remove(temporaryPath)
	}
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	if input.Environment == "" {
		input.Environment = "未分组"
	}
	secret := map[string]any{
		"apiVersion": "v1", "kind": "Secret", "type": "Opaque",
		"metadata": map[string]any{
			"name": clusterSecretName(input.ID), "namespace": "kubemanager-system",
			"labels":      map[string]string{clusterSecretLabel: "true", "kubemanager.io/cluster-id": input.ID},
			"annotations": map[string]string{"kubemanager.io/name": input.Name, "kubemanager.io/environment": input.Environment, "kubemanager.io/context": contextName},
		},
		"data": map[string]string{"kubeconfig": base64.StdEncoding.EncodeToString(flattened)},
	}
	body, _ := json.Marshal(secret)
	result := runManagement("kubectl", []string{"apply", "-f", "-"}, body)
	if !result.OK {
		respond(w, http.StatusBadRequest, result)
		return
	}
	path, err := writeClusterKubeconfig(input.ID, flattened)
	if err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: err.Error()})
		return
	}
	clusterHealth.invalidate(input.ID)
	clearClusterRuntimeCaches(input.ID)
	info := inspectCluster(path, input.ID, input.Name, input.Environment, contextName, "Secret")
	respond(w, http.StatusOK, map[string]any{"ok": true, "cluster": info})
}

func deleteManagedCluster(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if !clusterIDPattern.MatchString(id) || id == "in-cluster" {
		respond(w, http.StatusBadRequest, commandResult{Error: "集群 ID 无效或不可删除"})
		return
	}
	result := runManagement("kubectl", []string{"delete", "secret", clusterSecretName(id), "-n", "kubemanager-system", "--ignore-not-found=false"}, nil)
	if !result.OK {
		respond(w, http.StatusBadRequest, result)
		return
	}
	clusterConfigs.Lock()
	path := clusterConfigs.paths[id]
	delete(clusterConfigs.paths, id)
	clusterConfigs.Unlock()
	if path != "" {
		_ = os.Remove(path)
	}
	clusterHealth.invalidate(id)
	clearClusterRuntimeCaches(id)
	respond(w, http.StatusOK, commandResult{OK: true, Output: "集群已移除"})
}

func clearClusterRuntimeCaches(id string) {
	clearSummaryCache(id)
	clearRBACDiscoveryCache(id)
	resourceScopes.Lock()
	delete(resourceScopes.clusters, id)
	resourceScopes.Unlock()
	metricsSnapshots.Lock()
	delete(metricsSnapshots.items, id)
	metricsSnapshots.Unlock()
}

func validateKubeconfigStructure(raw []byte, now time.Time) (kubeconfigValidationResult, string, error) {
	result := kubeconfigValidationResult{Certificates: []kubeconfigCertificateInfo{}, Warnings: []string{}}
	if len(bytes.TrimSpace(raw)) == 0 || len(raw) > 2<<20 {
		return result, "", fmt.Errorf("KubeConfig 为空或超过 2 MiB")
	}
	path, err := writeTemporaryKubeconfig(raw)
	if err != nil {
		return result, "", err
	}
	view := runWithKubeconfig(path, "kubectl", []string{"config", "view", "--raw", "-o", "json"}, nil, 10*time.Second)
	if !view.OK || strings.TrimSpace(view.Output) == "" {
		_ = os.Remove(path)
		message := strings.TrimSpace(view.Output + " " + view.Error)
		if message == "" {
			message = "无法解析配置"
		}
		return result, "", fmt.Errorf("KubeConfig 格式校验失败: %s", message)
	}
	var document kubeconfigDocument
	if err = json.Unmarshal([]byte(view.Output), &document); err != nil {
		_ = os.Remove(path)
		return result, "", fmt.Errorf("KubeConfig 规范化结果无效: %w", err)
	}
	result, err = validateKubeconfigDocument(document, now)
	if err != nil {
		_ = os.Remove(path)
		return result, "", err
	}
	return result, path, nil
}

func writeTemporaryKubeconfig(raw []byte) (string, error) {
	file, err := os.CreateTemp("/tmp", "kubemanager-kubeconfig-*.yaml")
	if err != nil {
		return "", err
	}
	path := file.Name()
	if err = file.Chmod(0600); err == nil {
		_, err = file.Write(raw)
	}
	closeErr := file.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(path)
		return "", err
	}
	return path, nil
}

func validateKubeconfigDocument(document kubeconfigDocument, now time.Time) (kubeconfigValidationResult, error) {
	result := kubeconfigValidationResult{
		Certificates:      []kubeconfigCertificateInfo{},
		Warnings:          []string{},
		CertificatesValid: true,
		CurrentContext:    strings.TrimSpace(document.CurrentContext),
	}
	if result.CurrentContext == "" {
		return result, fmt.Errorf("KubeConfig 未设置 current-context")
	}
	var current *struct {
		Name    string `json:"name"`
		Context struct {
			Cluster   string `json:"cluster"`
			AuthInfo  string `json:"user"`
			Namespace string `json:"namespace"`
		} `json:"context"`
	}
	for index := range document.Contexts {
		if document.Contexts[index].Name == result.CurrentContext {
			current = &document.Contexts[index]
			break
		}
	}
	if current == nil {
		return result, fmt.Errorf("current-context %q 在 contexts 中不存在", result.CurrentContext)
	}
	result.Cluster = strings.TrimSpace(current.Context.Cluster)
	result.User = strings.TrimSpace(current.Context.AuthInfo)
	result.Namespace = strings.TrimSpace(current.Context.Namespace)
	if result.Cluster == "" {
		return result, fmt.Errorf("当前上下文未引用 cluster")
	}
	var selectedCluster *struct {
		Name    string `json:"name"`
		Cluster struct {
			Server                   string `json:"server"`
			CertificateAuthority     string `json:"certificate-authority"`
			CertificateAuthorityData string `json:"certificate-authority-data"`
			InsecureSkipTLSVerify    bool   `json:"insecure-skip-tls-verify"`
		} `json:"cluster"`
	}
	for index := range document.Clusters {
		if document.Clusters[index].Name == result.Cluster {
			selectedCluster = &document.Clusters[index]
			break
		}
	}
	if selectedCluster == nil {
		return result, fmt.Errorf("当前上下文引用的 cluster %q 不存在", result.Cluster)
	}
	result.Server = strings.TrimSpace(selectedCluster.Cluster.Server)
	serverURL, err := url.Parse(result.Server)
	if err != nil || serverURL.Host == "" || (serverURL.Scheme != "https" && serverURL.Scheme != "http") {
		return result, fmt.Errorf("API Server 地址无效: %q", result.Server)
	}
	if selectedCluster.Cluster.CertificateAuthority != "" {
		ref := "cluster/" + result.Cluster + " certificate-authority"
		result.externalFileReferences = append(result.externalFileReferences, ref)
		result.Warnings = append(result.Warnings, ref+" 使用文件路径，平台不会读取服务端本地文件；请改用 certificate-authority-data")
	}
	if selectedCluster.Cluster.CertificateAuthorityData != "" {
		certificates, certErr := parseKubeconfigCertificates(selectedCluster.Cluster.CertificateAuthorityData, "cluster-ca", result.Cluster, now)
		if certErr != nil {
			return result, fmt.Errorf("cluster/%s 的 certificate-authority-data 格式无效: %w", result.Cluster, certErr)
		}
		result.Certificates = append(result.Certificates, certificates...)
	} else if selectedCluster.Cluster.InsecureSkipTLSVerify {
		result.Warnings = append(result.Warnings, "当前 cluster 已启用 insecure-skip-tls-verify，API Server 证书不会被验证")
	} else if selectedCluster.Cluster.CertificateAuthority == "" && serverURL.Scheme == "https" {
		result.Warnings = append(result.Warnings, "未内嵌 API Server CA，将使用系统信任证书池")
	}

	if result.User == "" {
		result.Warnings = append(result.Warnings, "当前上下文未引用用户凭据，将尝试匿名连接")
	} else {
		var selectedUser *struct {
			Name string `json:"name"`
			User struct {
				ClientCertificate     string          `json:"client-certificate"`
				ClientCertificateData string          `json:"client-certificate-data"`
				ClientKey             string          `json:"client-key"`
				ClientKeyData         string          `json:"client-key-data"`
				Token                 string          `json:"token"`
				Exec                  json.RawMessage `json:"exec"`
				AuthProvider          json.RawMessage `json:"auth-provider"`
			} `json:"user"`
		}
		for index := range document.Users {
			if document.Users[index].Name == result.User {
				selectedUser = &document.Users[index]
				break
			}
		}
		if selectedUser == nil {
			return result, fmt.Errorf("当前上下文引用的 user %q 不存在", result.User)
		}
		if selectedUser.User.ClientCertificate != "" {
			ref := "user/" + result.User + " client-certificate"
			result.externalFileReferences = append(result.externalFileReferences, ref)
			result.Warnings = append(result.Warnings, ref+" 使用文件路径；请改用 client-certificate-data")
		}
		if selectedUser.User.ClientKey != "" {
			ref := "user/" + result.User + " client-key"
			result.externalFileReferences = append(result.externalFileReferences, ref)
			result.Warnings = append(result.Warnings, ref+" 使用文件路径；请改用 client-key-data")
		}
		if selectedUser.User.ClientCertificateData != "" {
			certificates, certErr := parseKubeconfigCertificates(selectedUser.User.ClientCertificateData, "client", result.User, now)
			if certErr != nil {
				return result, fmt.Errorf("user/%s 的 client-certificate-data 格式无效: %w", result.User, certErr)
			}
			result.Certificates = append(result.Certificates, certificates...)
			if selectedUser.User.ClientKeyData == "" && selectedUser.User.ClientKey == "" {
				result.Warnings = append(result.Warnings, "已提供客户端证书，但缺少 client-key-data")
			}
		}
		if selectedUser.User.ClientKeyData != "" {
			if keyErr := validateKubeconfigPrivateKey(selectedUser.User.ClientKeyData); keyErr != nil {
				return result, fmt.Errorf("user/%s 的 client-key-data 格式无效: %w", result.User, keyErr)
			}
		}
		if selectedUser.User.ClientCertificateData == "" && selectedUser.User.Token == "" && len(selectedUser.User.Exec) == 0 && len(selectedUser.User.AuthProvider) == 0 && selectedUser.User.ClientCertificate == "" {
			result.Warnings = append(result.Warnings, "当前 user 未包含客户端证书、Token 或 Exec/AuthProvider 凭据")
		}
	}
	for _, certificate := range result.Certificates {
		if certificate.Status == "expired" || certificate.Status == "not-yet-valid" {
			result.CertificatesValid = false
			break
		}
	}
	result.FormatValid = true
	// A path in a pasted KubeConfig points at the user's machine, not at the
	// kubemanager Pod. Keep the structure result visible, but do not mark the
	// configuration ready for test/save until credentials are embedded.
	result.Valid = result.FormatValid && result.CertificatesValid && len(result.externalFileReferences) == 0
	return result, nil
}

func decodeKubeconfigData(value string) ([]byte, error) {
	compact := strings.Join(strings.Fields(value), "")
	decoded, err := base64.StdEncoding.DecodeString(compact)
	if err == nil {
		return decoded, nil
	}
	decoded, rawErr := base64.RawStdEncoding.DecodeString(compact)
	if rawErr != nil {
		return nil, err
	}
	return decoded, nil
}

func parseKubeconfigCertificates(value, certificateType, name string, now time.Time) ([]kubeconfigCertificateInfo, error) {
	raw, err := decodeKubeconfigData(value)
	if err != nil {
		return nil, fmt.Errorf("不是有效的 Base64 数据")
	}
	var certificates []*x509.Certificate
	remaining := raw
	for {
		block, rest := pem.Decode(remaining)
		if block == nil {
			break
		}
		remaining = rest
		if block.Type != "CERTIFICATE" {
			continue
		}
		parsed, parseErr := x509.ParseCertificates(block.Bytes)
		if parseErr != nil {
			return nil, parseErr
		}
		certificates = append(certificates, parsed...)
	}
	if len(certificates) == 0 {
		certificates, err = x509.ParseCertificates(raw)
		if err != nil {
			return nil, fmt.Errorf("不是有效的 PEM 或 DER X.509 证书")
		}
	}
	result := make([]kubeconfigCertificateInfo, 0, len(certificates))
	for _, certificate := range certificates {
		status := "valid"
		if now.Before(certificate.NotBefore) {
			status = "not-yet-valid"
		} else if !now.Before(certificate.NotAfter) {
			status = "expired"
		} else if certificate.NotAfter.Sub(now) <= 30*24*time.Hour {
			status = "expiring"
		}
		result = append(result, kubeconfigCertificateInfo{
			Type:          certificateType,
			Name:          name,
			Subject:       certificate.Subject.String(),
			Issuer:        certificate.Issuer.String(),
			NotBefore:     certificate.NotBefore.UTC().Format(time.RFC3339),
			NotAfter:      certificate.NotAfter.UTC().Format(time.RFC3339),
			DaysRemaining: int(math.Floor(certificate.NotAfter.Sub(now).Hours() / 24)),
			Status:        status,
		})
	}
	return result, nil
}

func validateKubeconfigPrivateKey(value string) error {
	raw, err := decodeKubeconfigData(value)
	if err != nil {
		return fmt.Errorf("不是有效的 Base64 数据")
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return fmt.Errorf("不是有效的 PEM 私钥")
	}
	switch block.Type {
	case "PRIVATE KEY":
		_, err = x509.ParsePKCS8PrivateKey(block.Bytes)
	case "RSA PRIVATE KEY":
		_, err = x509.ParsePKCS1PrivateKey(block.Bytes)
	case "EC PRIVATE KEY":
		_, err = x509.ParseECPrivateKey(block.Bytes)
	default:
		return fmt.Errorf("不支持的 PEM 类型 %q", block.Type)
	}
	if err != nil {
		return fmt.Errorf("私钥解析失败: %w", err)
	}
	return nil
}

func validateAndFlattenKubeconfig(raw []byte) ([]byte, string, string, error) {
	validation, path, err := validateKubeconfigStructure(raw, time.Now())
	if err != nil {
		return nil, "", "", err
	}
	return flattenAndConnectKubeconfig(validation, path)
}

func flattenAndConnectKubeconfig(validation kubeconfigValidationResult, path string) ([]byte, string, string, error) {
	if len(validation.externalFileReferences) > 0 {
		_ = os.Remove(path)
		return nil, "", "", fmt.Errorf("KubeConfig 引用了本地证书或密钥文件；请使用 certificate-authority-data、client-certificate-data 和 client-key-data 内嵌凭据")
	}
	if !validation.CertificatesValid {
		_ = os.Remove(path)
		return nil, "", "", fmt.Errorf("KubeConfig 包含已过期或尚未生效的证书")
	}
	view := runWithKubeconfig(path, "kubectl", []string{"config", "view", "--raw", "--flatten", "--minify", "-o", "json"}, nil, 10*time.Second)
	if !view.OK || strings.TrimSpace(view.Output) == "" {
		_ = os.Remove(path)
		return nil, "", "", fmt.Errorf("KubeConfig 解析失败: %s", strings.TrimSpace(view.Output+" "+view.Error))
	}
	var config struct {
		CurrentContext string `json:"current-context"`
	}
	if json.Unmarshal([]byte(view.Output), &config) != nil || config.CurrentContext == "" {
		_ = os.Remove(path)
		return nil, "", "", fmt.Errorf("KubeConfig 未设置 current-context")
	}
	flattened := []byte(view.Output)
	if err := os.WriteFile(path, flattened, 0600); err != nil {
		_ = os.Remove(path)
		return nil, "", "", err
	}
	test := runWithKubeconfig(path, "kubectl", []string{"get", "nodes", "-o", "json", "--request-timeout=10s"}, nil, 12*time.Second)
	if !test.OK {
		_ = os.Remove(path)
		return nil, "", "", fmt.Errorf("集群连接或权限校验失败: %s", strings.TrimSpace(test.Output+" "+test.Error))
	}
	admin := runWithKubeconfig(path, "kubectl", []string{"auth", "can-i", "*", "*", "--all-namespaces", "--quiet"}, nil, 12*time.Second)
	if !admin.OK {
		_ = os.Remove(path)
		return nil, "", "", fmt.Errorf("该 KubeConfig 不具备集群管理权限，请使用 cluster-admin 凭据")
	}
	return flattened, config.CurrentContext, path, nil
}

func runWithKubeconfig(path, name string, args []string, stdin []byte, timeout time.Duration) commandResult {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := commandWithKubeconfig(ctx, path, name, args...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	out, err := cmd.CombinedOutput()
	result := commandResult{OK: err == nil, Output: string(out)}
	if err != nil {
		result.Error = err.Error()
	}
	return result
}

func writeClusterKubeconfig(id string, raw []byte) (string, error) {
	directory := "/tmp/kubemanager-clusters"
	if err := os.MkdirAll(directory, 0700); err != nil {
		return "", err
	}
	path := filepath.Join(directory, id+".yaml")
	if err := os.WriteFile(path, raw, 0600); err != nil {
		return "", err
	}
	clusterConfigs.Lock()
	clusterConfigs.paths[id] = path
	clusterConfigs.Unlock()
	return path, nil
}

func clusterSecretName(id string) string { return "kubemanager-cluster-" + id }

func annotation(secret storedClusterSecret, key, fallback string) string {
	if value := secret.Metadata.Annotations["kubemanager.io/"+key]; value != "" {
		return value
	}
	return fallback
}
