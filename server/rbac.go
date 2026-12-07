package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

const maxRBACReviewBody = 64 << 10

var (
	rbacVerbPattern       = regexp.MustCompile(`^(?:\*|[a-z][a-z0-9-]*)$`)
	rbacResourcePattern   = regexp.MustCompile(`^(?:\*|[a-z0-9][a-z0-9.-]*)$`)
	rbacAPIGroupPattern   = regexp.MustCompile(`^(?:\*|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)$`)
	rbacAPIVersionPattern = regexp.MustCompile(`^(?:\*|v[0-9]+(?:(?:alpha|beta)[0-9]+)?)$`)
)

type rbacResourceDefinition struct {
	resource   string
	namespaced bool
}

var rbacResourceDefinitions = map[string]rbacResourceDefinition{
	"serviceaccount":      {resource: "serviceaccounts", namespaced: true},
	"serviceaccounts":     {resource: "serviceaccounts", namespaced: true},
	"role":                {resource: "roles.rbac.authorization.k8s.io", namespaced: true},
	"roles":               {resource: "roles.rbac.authorization.k8s.io", namespaced: true},
	"rolebinding":         {resource: "rolebindings.rbac.authorization.k8s.io", namespaced: true},
	"rolebindings":        {resource: "rolebindings.rbac.authorization.k8s.io", namespaced: true},
	"clusterrole":         {resource: "clusterroles.rbac.authorization.k8s.io", namespaced: false},
	"clusterroles":        {resource: "clusterroles.rbac.authorization.k8s.io", namespaced: false},
	"clusterrolebinding":  {resource: "clusterrolebindings.rbac.authorization.k8s.io", namespaced: false},
	"clusterrolebindings": {resource: "clusterrolebindings.rbac.authorization.k8s.io", namespaced: false},
}

var runRBACResourceQuery = func(r *http.Request, args []string) commandResult {
	return runForRequest(r, "kubectl", args, nil)
}

type rbacDiscoveryResource struct {
	Name       string   `json:"name"`
	APIGroup   string   `json:"apiGroup"`
	APIVersion string   `json:"apiVersion"`
	Version    string   `json:"version"`
	Namespaced bool     `json:"namespaced"`
	Kind       string   `json:"kind"`
	Verbs      []string `json:"verbs"`
}

type rbacDiscoveryCacheEntry struct {
	data      []byte
	updatedAt time.Time
}

var rbacDiscoveryCache = struct {
	sync.Mutex
	items map[string]rbacDiscoveryCacheEntry
}{items: map[string]rbacDiscoveryCacheEntry{}}

type rbacAccessReviewRequest struct {
	Verb        string   `json:"verb"`
	Resource    string   `json:"resource"`
	APIGroup    string   `json:"apiGroup,omitempty"`
	Version     string   `json:"version,omitempty"`
	Namespace   string   `json:"namespace,omitempty"`
	Name        string   `json:"name,omitempty"`
	Subresource string   `json:"subresource,omitempty"`
	User        string   `json:"user,omitempty"`
	Groups      []string `json:"groups,omitempty"`
}

type rbacAccessReviewResponse struct {
	Allowed         bool                    `json:"allowed"`
	Denied          bool                    `json:"denied"`
	Reason          string                  `json:"reason,omitempty"`
	EvaluationError string                  `json:"evaluationError,omitempty"`
	Mode            string                  `json:"mode"`
	Attributes      rbacAccessReviewRequest `json:"attributes"`
}

type rbacReviewDocument struct {
	APIVersion string `json:"apiVersion"`
	Kind       string `json:"kind"`
	Spec       struct {
		User               string   `json:"user,omitempty"`
		Groups             []string `json:"groups,omitempty"`
		ResourceAttributes struct {
			Namespace   string `json:"namespace,omitempty"`
			Verb        string `json:"verb"`
			Group       string `json:"group,omitempty"`
			Version     string `json:"version,omitempty"`
			Resource    string `json:"resource"`
			Subresource string `json:"subresource,omitempty"`
			Name        string `json:"name,omitempty"`
		} `json:"resourceAttributes"`
	} `json:"spec"`
	Status struct {
		Allowed         bool   `json:"allowed"`
		Denied          bool   `json:"denied"`
		Reason          string `json:"reason,omitempty"`
		EvaluationError string `json:"evaluationError,omitempty"`
	} `json:"status,omitempty"`
}

func rbacResourceCommand(resource, namespace, name string) ([]string, error) {
	definition, ok := rbacResourceDefinitions[strings.ToLower(strings.TrimSpace(resource))]
	if !ok {
		return nil, errors.New("不支持的 RBAC 资源")
	}
	if name != "" && !valid(name) {
		return nil, errors.New("资源名称无效")
	}
	args := []string{"get", definition.resource}
	if name != "" {
		args = append(args, name)
	}
	if definition.namespaced {
		switch namespace {
		case "", "all":
			if name != "" {
				return nil, errors.New("查询单个命名空间资源时必须选择命名空间")
			}
			args = append(args, "-A")
		default:
			if !valid(namespace) {
				return nil, errors.New("命名空间无效")
			}
			args = append(args, "-n", namespace)
		}
	} else if namespace != "" && namespace != "all" {
		return nil, errors.New("集群级 RBAC 资源不使用命名空间")
	}
	args = append(args, "-o", "json")
	return args, nil
}

func parseRBACDiscovery(output string) []rbacDiscoveryResource {
	resources := make([]rbacDiscoveryResource, 0)
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 {
			continue
		}
		scopeIndex := -1
		for index := 1; index < len(fields); index++ {
			if fields[index] == "true" || fields[index] == "false" {
				scopeIndex = index
				break
			}
		}
		if scopeIndex < 2 || scopeIndex+2 >= len(fields) {
			continue
		}
		apiVersion := fields[scopeIndex-1]
		apiGroup, version := "", apiVersion
		if separator := strings.LastIndex(apiVersion, "/"); separator >= 0 {
			apiGroup, version = apiVersion[:separator], apiVersion[separator+1:]
		}
		verbs := make([]string, 0)
		verbFields := fields[scopeIndex+2:]
		if strings.HasPrefix(verbFields[0], "[") {
			for _, field := range verbFields {
				closed := strings.Contains(field, "]")
				for _, verb := range strings.Split(strings.Trim(field, "[],"), ",") {
					if verb = strings.TrimSpace(verb); verb != "" && verb != "<none>" {
						verbs = append(verbs, verb)
					}
				}
				if closed {
					break
				}
			}
		} else {
			for _, verb := range strings.Split(verbFields[0], ",") {
				if verb = strings.TrimSpace(strings.Trim(verb, "[]")); verb != "" && verb != "<none>" {
					verbs = append(verbs, verb)
				}
			}
		}
		resources = append(resources, rbacDiscoveryResource{
			Name:       fields[0],
			APIGroup:   apiGroup,
			APIVersion: apiVersion,
			Version:    version,
			Namespaced: fields[scopeIndex] == "true",
			Kind:       fields[scopeIndex+1],
			Verbs:      verbs,
		})
	}
	return resources
}

func clearRBACDiscoveryCache(clusterID string) {
	rbacDiscoveryCache.Lock()
	delete(rbacDiscoveryCache.items, clusterID)
	rbacDiscoveryCache.Unlock()
}

func rbacDiscovery(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	clusterID := clusterIDFromRequest(r)
	rbacDiscoveryCache.Lock()
	cached := rbacDiscoveryCache.items[clusterID]
	rbacDiscoveryCache.Unlock()
	if len(cached.data) > 0 && time.Since(cached.updatedAt) < 5*time.Minute {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(cached.data)
		return
	}
	result := runForRequest(r, "kubectl", []string{"api-resources", "--no-headers", "-o", "wide"}, nil)
	if !result.OK {
		respond(w, http.StatusBadGateway, commandResult{Error: "Kubernetes API 资源发现失败", Output: result.Output})
		return
	}
	payload, err := json.Marshal(map[string]any{"items": parseRBACDiscovery(result.Output)})
	if err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: "API 资源发现结果编码失败"})
		return
	}
	rbacDiscoveryCache.Lock()
	rbacDiscoveryCache.items[clusterID] = rbacDiscoveryCacheEntry{data: payload, updatedAt: time.Now()}
	rbacDiscoveryCache.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func rbacResources(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("resource")), "discovery") {
		rbacDiscovery(w, r)
		return
	}
	resource := r.URL.Query().Get("resource")
	namespace := r.URL.Query().Get("namespace")
	name := r.URL.Query().Get("name")
	args, err := rbacResourceCommand(resource, namespace, name)
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	definition := rbacResourceDefinitions[strings.ToLower(strings.TrimSpace(resource))]
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	if definition.namespaced && namespace != "" && namespace != "all" && !namespaceVisibleToIdentity(identity, clusterIDFromRequest(r), namespace) {
		respond(w, http.StatusForbidden, commandResult{Error: "当前用户未获得该命名空间的查看权限"})
		return
	}
	if clusterResource := clusterRBACResource(resource); clusterResource != "" {
		verb := "list"
		if name != "" {
			verb = "get"
		}
		if !authorizeClusterRBACAction(w, r, clusterResource, verb, name, "") {
			return
		}
	}
	result := runRBACResourceQuery(r, args)
	if !result.OK {
		status := http.StatusBadGateway
		lowerOutput := strings.ToLower(result.Output)
		if strings.Contains(lowerOutput, "(notfound)") || strings.Contains(lowerOutput, "not found") {
			status = http.StatusNotFound
		}
		respond(w, status, commandResult{Error: "RBAC 资源查询失败", Output: result.Output})
		return
	}
	output := []byte(result.Output)
	if definition.namespaced && (namespace == "" || namespace == "all") && identity.Role != "admin" {
		output, err = filterKubernetesList(output, identity, clusterIDFromRequest(r))
		if err != nil {
			respond(w, http.StatusInternalServerError, commandResult{Error: "RBAC 资源授权过滤失败"})
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(output)
}

func normalizeRBACAccessReview(input rbacAccessReviewRequest) rbacAccessReviewRequest {
	input.Verb = strings.TrimSpace(strings.ToLower(input.Verb))
	input.Resource = strings.TrimSpace(strings.ToLower(input.Resource))
	input.APIGroup = strings.TrimSpace(strings.ToLower(input.APIGroup))
	input.Version = strings.TrimSpace(strings.ToLower(input.Version))
	input.Namespace = strings.TrimSpace(input.Namespace)
	input.Name = strings.TrimSpace(input.Name)
	input.Subresource = strings.TrimSpace(strings.ToLower(input.Subresource))
	return input
}

func validRBACPrincipal(value string) bool {
	if value == "" || len(value) > 253 || strings.TrimSpace(value) != value {
		return false
	}
	for _, character := range value {
		if character < 0x21 || character == 0x7f {
			return false
		}
	}
	return true
}

func validateRBACAccessReview(input rbacAccessReviewRequest) string {
	input = normalizeRBACAccessReview(input)
	if !rbacVerbPattern.MatchString(input.Verb) {
		return "verb 无效"
	}
	if !rbacResourcePattern.MatchString(input.Resource) {
		return "resource 无效"
	}
	if input.APIGroup != "" && !rbacAPIGroupPattern.MatchString(input.APIGroup) {
		return "apiGroup 无效"
	}
	if input.Version != "" && !rbacAPIVersionPattern.MatchString(input.Version) {
		return "version 无效"
	}
	if input.Namespace != "" && !valid(input.Namespace) {
		return "namespace 无效"
	}
	if input.Name != "" && !valid(input.Name) {
		return "name 无效"
	}
	if input.Subresource != "" && !rbacResourcePattern.MatchString(input.Subresource) {
		return "subresource 无效"
	}
	if input.User != "" && !validRBACPrincipal(input.User) {
		return "user 无效"
	}
	if len(input.Groups) > 32 {
		return "groups 不能超过 32 个"
	}
	for _, group := range input.Groups {
		if !validRBACPrincipal(group) {
			return "group 无效"
		}
	}
	return ""
}

func buildRBACReview(input rbacAccessReviewRequest) rbacReviewDocument {
	input = normalizeRBACAccessReview(input)
	document := rbacReviewDocument{APIVersion: "authorization.k8s.io/v1", Kind: "SelfSubjectAccessReview"}
	if input.User != "" || len(input.Groups) > 0 {
		document.Kind = "SubjectAccessReview"
		document.Spec.User = input.User
		document.Spec.Groups = append([]string(nil), input.Groups...)
	}
	document.Spec.ResourceAttributes.Namespace = input.Namespace
	document.Spec.ResourceAttributes.Verb = strings.ToLower(input.Verb)
	document.Spec.ResourceAttributes.Group = strings.ToLower(input.APIGroup)
	document.Spec.ResourceAttributes.Version = strings.ToLower(input.Version)
	document.Spec.ResourceAttributes.Resource = strings.ToLower(input.Resource)
	document.Spec.ResourceAttributes.Subresource = strings.ToLower(input.Subresource)
	document.Spec.ResourceAttributes.Name = input.Name
	return document
}

func rbacAccessReview(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxRBACReviewBody+1))
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "权限测试参数读取失败"})
		return
	}
	if len(body) > maxRBACReviewBody {
		respond(w, http.StatusRequestEntityTooLarge, commandResult{Error: "权限测试参数不能超过 64 KiB"})
		return
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	var input rbacAccessReviewRequest
	if err := decoder.Decode(&input); err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "权限测试参数无效"})
		return
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		respond(w, http.StatusBadRequest, commandResult{Error: "权限测试参数无效"})
		return
	}
	input = normalizeRBACAccessReview(input)
	if reason := validateRBACAccessReview(input); reason != "" {
		respond(w, http.StatusBadRequest, commandResult{Error: reason})
		return
	}
	document := buildRBACReview(input)
	payload, err := json.Marshal(document)
	if err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: "权限测试请求生成失败"})
		return
	}
	result := runForRequest(r, "kubectl", []string{"create", "-f", "-", "-o", "json"}, payload)
	if !result.OK {
		respond(w, http.StatusBadGateway, commandResult{Error: "Kubernetes 权限测试失败", Output: result.Output})
		return
	}
	var reviewed rbacReviewDocument
	if err := json.Unmarshal([]byte(result.Output), &reviewed); err != nil {
		respond(w, http.StatusBadGateway, commandResult{Error: "Kubernetes 权限测试结果无法解析"})
		return
	}
	mode := "self"
	if document.Kind == "SubjectAccessReview" {
		mode = "subject"
	}
	respond(w, http.StatusOK, rbacAccessReviewResponse{
		Allowed:         reviewed.Status.Allowed,
		Denied:          reviewed.Status.Denied,
		Reason:          reviewed.Status.Reason,
		EvaluationError: reviewed.Status.EvaluationError,
		Mode:            mode,
		Attributes:      input,
	})
}
