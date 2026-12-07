package main

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
)

var protectedNamespaces = map[string]struct{}{
	"kubemanager-system": {},
	"kube-system":        {},
	"kube-public":        {},
	"kube-node-lease":    {},
}

var adminOnlyResourceKinds = map[string]struct{}{
	"namespace":                       {},
	"namespaces":                      {},
	"node":                            {},
	"nodes":                           {},
	"persistentvolume":                {},
	"persistentvolumes":               {},
	"pv":                              {},
	"storageclass":                    {},
	"storageclasses":                  {},
	"sc":                              {},
	"customresourcedefinition":        {},
	"customresourcedefinitions":       {},
	"crd":                             {},
	"role":                            {},
	"roles":                           {},
	"rolebinding":                     {},
	"rolebindings":                    {},
	"clusterrole":                     {},
	"clusterroles":                    {},
	"clusterrolebinding":              {},
	"clusterrolebindings":             {},
	"validatingwebhookconfiguration":  {},
	"validatingwebhookconfigurations": {},
	"mutatingwebhookconfiguration":    {},
	"mutatingwebhookconfigurations":   {},
}

var adminOnlyAPIGroups = map[string]struct{}{
	"rbac.authorization.k8s.io":    {},
	"apiextensions.k8s.io":         {},
	"admissionregistration.k8s.io": {},
}

var namespacedDefaultAPIGroups = map[string]struct{}{
	"":                          {},
	"apps":                      {},
	"autoscaling":               {},
	"batch":                     {},
	"coordination.k8s.io":       {},
	"discovery.k8s.io":          {},
	"gateway.networking.k8s.io": {},
	"networking.k8s.io":         {},
	"policy":                    {},
}

// These built-in resources are namespaced, so Kubernetes may safely default an
// omitted metadata.namespace to "default". Unknown resources must state their
// namespace explicitly: otherwise an editor could submit a cluster-scoped CR.
var knownNamespacedManifestKinds = map[string]struct{}{
	"binding": {}, "configmap": {}, "endpoints": {}, "event": {}, "limitrange": {},
	"persistentvolumeclaim": {}, "pod": {}, "podtemplate": {}, "replicationcontroller": {},
	"resourcequota": {}, "secret": {}, "service": {}, "serviceaccount": {},
	"controllerrevision": {}, "daemonset": {}, "deployment": {}, "replicaset": {}, "statefulset": {},
	"cronjob": {}, "job": {}, "lease": {}, "endpointslice": {},
	"horizontalpodautoscaler": {}, "ingress": {}, "networkpolicy": {},
	"poddisruptionbudget": {}, "gateway": {}, "grpcroute": {}, "httproute": {},
	"referencegrant": {}, "tcproute": {}, "tlsroute": {}, "udproute": {},
	"certificate": {}, "issuer": {},
}

type manifestAuthorizationMetadata struct {
	APIVersion string `yaml:"apiVersion"`
	Kind       string `yaml:"kind"`
	RoleRef    struct {
		APIGroup string `yaml:"apiGroup"`
		Kind     string `yaml:"kind"`
		Name     string `yaml:"name"`
	} `yaml:"roleRef"`
	Metadata struct {
		Name      string            `yaml:"name"`
		Namespace string            `yaml:"namespace"`
		Labels    map[string]string `yaml:"labels"`
	} `yaml:"metadata"`
}

func requestRole(r *http.Request) string {
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	return identity.Role
}

func requestRoleLevel(r *http.Request) int { return roleLevel(requestRole(r)) }

func isProtectedNamespace(namespace string) bool {
	_, protected := protectedNamespaces[strings.ToLower(strings.TrimSpace(namespace))]
	return protected
}

// canonicalResourceName accepts kubectl kind/resource spellings as well as
// common GVR spellings such as v1/secrets and secrets.v1.
func canonicalResourceName(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if slash := strings.LastIndexByte(value, '/'); slash >= 0 {
		value = value[slash+1:]
	}
	if dot := strings.IndexByte(value, '.'); dot >= 0 {
		value = value[:dot]
	}
	return value
}

func isSecretResource(value string) bool {
	resource := canonicalResourceName(value)
	return resource == "secret" || resource == "secrets"
}

func isAdminOnlyResource(value string) bool {
	_, protected := adminOnlyResourceKinds[canonicalResourceName(value)]
	return protected
}

func resourceReadMinimumRole(resource, namespace string, allNamespaces bool) int {
	if isProtectedNamespace(namespace) || allNamespaces {
		return 3
	}
	if isSecretResource(resource) {
		return 2
	}
	return 1
}

func resourceMutationMinimumRole(resource, namespace string, namespaced, scopeKnown bool) int {
	if isProtectedNamespace(namespace) || isAdminOnlyResource(resource) || !namespaced || !scopeKnown {
		return 3
	}
	return 2
}

// resourceScopeForAuthorization distinguishes a discovered namespaced CR from
// an unknown resource. Treating an unknown resource as namespaced is useful for
// read UX, but is not sufficient assurance for an editor delete because
// kubectl can ignore -n when the resolved resource is actually cluster-scoped.
func resourceScopeForAuthorization(r *http.Request, resource string) (namespaced, known bool) {
	if namespaced, known = fixedResourceScope(resource); known {
		return namespaced, true
	}
	fallback := resourceIsNamespaced(r, resource)
	clusterID := clusterIDFromRequest(r)
	resourceScopes.Lock()
	cached := resourceScopes.clusters[clusterID]
	resourceScopes.Unlock()
	candidate := strings.ToLower(strings.SplitN(strings.TrimSpace(resource), ".", 2)[0])
	if namespaced, known = cached.values[candidate]; known {
		return namespaced, true
	}
	return fallback, false
}

func denyInsufficientRole(w http.ResponseWriter) {
	respond(w, http.StatusForbidden, commandResult{Error: "当前平台角色没有此操作权限"})
}

func requireRoleLevel(w http.ResponseWriter, r *http.Request, required int) bool {
	if requestRoleLevel(r) >= required {
		return true
	}
	denyInsufficientRole(w)
	return false
}

func requireNamespaceAccess(w http.ResponseWriter, r *http.Request, namespace string) bool {
	return requireNamespaceAccessForCluster(w, r, clusterIDFromRequest(r), namespace)
}

func requireNamespaceAccessForCluster(w http.ResponseWriter, r *http.Request, clusterID, namespace string) bool {
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	if isProtectedNamespace(namespace) && requestRoleLevel(r) < 3 {
		denyInsufficientRole(w)
		return false
	}
	if hasNamespaceScope(identity) && !namespacePermissionAllows(identity, clusterID, namespace, namespaceWriteRequest(r)) {
		respond(w, http.StatusForbidden, commandResult{Error: "当前用户未获得该集群命名空间的操作权限"})
		return false
	}
	return true
}

func authorizeResourceRead(w http.ResponseWriter, r *http.Request, resource, namespace string, allNamespaces bool) bool {
	if clusterRBACResource(resource) != "" {
		verb := "list"
		if r.URL.Query().Get("name") != "" {
			verb = "get"
		}
		return authorizeClusterRBACAction(w, r, resource, verb, r.URL.Query().Get("name"), "")
	}
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	minimumRole := resourceReadMinimumRole(resource, namespace, allNamespaces)
	// A scoped identity may use an all-namespaces inventory endpoint because
	// the response is filtered to its grants before it leaves the server. The
	// same request remains administrator-only for an unscoped identity.
	if allNamespaces && hasNamespaceScope(identity) {
		minimumRole = resourceReadMinimumRole(resource, "", false)
	}
	if !requireRoleLevel(w, r, minimumRole) {
		return false
	}
	if !allNamespaces && hasNamespaceScope(identity) {
		if namespace == "" || !namespacePermissionAllows(identity, clusterIDFromRequest(r), namespace, false) {
			respond(w, http.StatusForbidden, commandResult{Error: "当前用户未获得该资源作用域的查看权限"})
			return false
		}
	}
	return true
}

func authorizeResourceMutation(w http.ResponseWriter, r *http.Request, resource, namespace string, namespaced, scopeKnown bool) bool {
	if clusterRBACResource(resource) != "" {
		return authorizeClusterRBACAction(w, r, resource, "delete", r.URL.Query().Get("name"), "")
	}
	if !requireRoleLevel(w, r, resourceMutationMinimumRole(resource, namespace, namespaced, scopeKnown)) {
		return false
	}
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	if hasNamespaceScope(identity) && (!namespaced || !namespacePermissionAllows(identity, clusterIDFromRequest(r), namespace, true)) {
		respond(w, http.StatusForbidden, commandResult{Error: "当前用户未获得该资源作用域的写入权限"})
		return false
	}
	return true
}

func namespaceWriteRequest(r *http.Request) bool {
	if unsafeRequest(r) {
		return true
	}
	switch r.URL.Path {
	case "/api/terminal", "/api/exec", "/api/complete", "/api/file", "/api/files", "/api/port-forward":
		return true
	default:
		return false
	}
}

func manifestAPIGroup(apiVersion string) string {
	apiVersion = strings.ToLower(strings.TrimSpace(apiVersion))
	if slash := strings.IndexByte(apiVersion, '/'); slash >= 0 {
		return apiVersion[:slash]
	}
	return ""
}

func authorizeManifestForRole(role string, input []byte) error {
	return authorizeManifestForRoleWithClusterRBAC(role, input, false)
}

func authorizeManifestForRoleWithClusterRBAC(role string, input []byte, allowClusterRBAC bool) error {
	if roleLevel(role) >= 3 {
		return nil
	}
	documents, err := decodeManifestDocuments(input)
	if err != nil {
		return fmt.Errorf("清单格式错误：%w", err)
	}
	if len(documents) == 0 {
		return errors.New("清单不能为空")
	}
	for index, document := range documents {
		var metadata manifestAuthorizationMetadata
		if err := document.Decode(&metadata); err != nil {
			return fmt.Errorf("第 %d 个资源无法解析：%w", index+1, err)
		}
		metadata.Kind = strings.TrimSpace(metadata.Kind)
		metadata.APIVersion = strings.TrimSpace(metadata.APIVersion)
		metadata.Metadata.Name = strings.TrimSpace(metadata.Metadata.Name)
		metadata.Metadata.Namespace = strings.TrimSpace(metadata.Metadata.Namespace)
		if metadata.Kind == "" || metadata.APIVersion == "" || metadata.Metadata.Name == "" {
			return fmt.Errorf("第 %d 个资源必须包含 apiVersion、kind 和 metadata.name", index+1)
		}
		kind := canonicalResourceName(metadata.Kind)
		if kind == "list" || strings.HasSuffix(kind, "list") {
			return fmt.Errorf("第 %d 个资源不允许使用 List 包装，请提交独立资源文档", index+1)
		}
		group := manifestAPIGroup(metadata.APIVersion)
		if allowClusterRBAC && clusterRBACResource(kind) != "" && group == clusterRBACAPIGroup {
			if metadata.Metadata.Namespace != "" {
				return fmt.Errorf("第 %d 个集群 RBAC 资源不应设置 metadata.namespace", index+1)
			}
			continue
		}
		if roleLevel(role) < 2 {
			return errors.New("当前平台角色没有此操作权限")
		}
		if _, protected := adminOnlyAPIGroups[group]; protected || isAdminOnlyResource(kind) {
			return fmt.Errorf("第 %d 个资源 %s 仅平台管理员可变更", index+1, metadata.Kind)
		}
		if isProtectedNamespace(metadata.Metadata.Namespace) {
			return fmt.Errorf("第 %d 个资源位于受保护命名空间 %s，仅平台管理员可变更", index+1, metadata.Metadata.Namespace)
		}
		if metadata.Metadata.Namespace == "" {
			_, knownNamespaced := knownNamespacedManifestKinds[kind]
			_, defaultsNamespace := namespacedDefaultAPIGroups[group]
			if !knownNamespaced || !defaultsNamespace {
				return fmt.Errorf("第 %d 个资源 %s 无法确认作用域，请明确 metadata.namespace 或由平台管理员提交", index+1, metadata.Kind)
			}
		}
		if isSecretResource(kind) {
			labels := metadata.Metadata.Labels
			if strings.EqualFold(labels["kubemanager.io/internal"], "true") || strings.EqualFold(labels[clusterSecretLabel], "true") {
				return fmt.Errorf("第 %d 个资源是平台内部 Secret，仅平台管理员可变更", index+1)
			}
			name := strings.ToLower(metadata.Metadata.Name)
			if name == "kubemanager-auth" || name == "kubemanager-database" {
				return fmt.Errorf("第 %d 个资源是平台内部 Secret，仅平台管理员可变更", index+1)
			}
		}
	}
	return nil
}

func authorizeManifestMutation(w http.ResponseWriter, r *http.Request, input []byte) bool {
	if err := authorizeManifestForRoleWithClusterRBAC(requestRole(r), input, true); err != nil {
		respond(w, http.StatusForbidden, commandResult{Error: err.Error()})
		return false
	}
	if requestRoleLevel(r) >= 3 {
		return true
	}
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	documents, err := decodeManifestDocuments(input)
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "清单格式错误：" + err.Error()})
		return false
	}
	for index, document := range documents {
		var metadata manifestAuthorizationMetadata
		if err = document.Decode(&metadata); err != nil {
			respond(w, http.StatusBadRequest, commandResult{Error: fmt.Sprintf("第 %d 个资源无法解析", index+1)})
			return false
		}
		if clusterResource := clusterRBACResource(metadata.Kind); clusterResource != "" && manifestAPIGroup(metadata.APIVersion) == clusterRBACAPIGroup {
			name := strings.TrimSpace(metadata.Metadata.Name)
			if !validClusterRBACName(name) {
				respond(w, http.StatusBadRequest, commandResult{Error: fmt.Sprintf("第 %d 个集群 RBAC 资源名称无效", index+1)})
				return false
			}
			verb, lookupErr := clusterRBACManifestVerb(r, clusterResource, name)
			if lookupErr != nil {
				respond(w, http.StatusBadGateway, commandResult{Error: lookupErr.Error()})
				return false
			}
			roleRefName := ""
			if clusterResource == "clusterrolebindings" {
				if metadata.RoleRef.APIGroup != clusterRBACAPIGroup || metadata.RoleRef.Kind != "ClusterRole" || !validClusterRBACName(strings.TrimSpace(metadata.RoleRef.Name)) {
					respond(w, http.StatusBadRequest, commandResult{Error: fmt.Sprintf("第 %d 个 ClusterRoleBinding 缺少有效的 ClusterRole 引用", index+1)})
					return false
				}
				roleRefName = strings.TrimSpace(metadata.RoleRef.Name)
			}
			if !authorizeClusterRBACAction(w, r, clusterResource, verb, name, roleRefName) {
				return false
			}
			continue
		}
		if hasNamespaceScope(identity) {
			namespace := strings.TrimSpace(metadata.Metadata.Namespace)
			if namespace == "" {
				namespace = "default"
			}
			if !namespacePermissionAllows(identity, clusterIDFromRequest(r), namespace, true) {
				respond(w, http.StatusForbidden, commandResult{Error: fmt.Sprintf("第 %d 个资源的命名空间 %s 未授权", index+1, namespace)})
				return false
			}
		}
	}
	return true
}

func webSocketSameOrigin(r *http.Request) bool {
	return strings.TrimSpace(r.Header.Get("Origin")) != "" && sameOriginRequest(r)
}
