package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

const clusterRBACAPIGroup = "rbac.authorization.k8s.io"

var clusterRBACVerbs = []string{"get", "list", "create", "update", "patch", "delete"}
var clusterRBACNamePattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$`)

func validClusterRBACName(name string) bool {
	return len(name) <= 253 && clusterRBACNamePattern.MatchString(name)
}

// Keep the command behind a small seam so authorization tests exercise the
// actual SubjectAccessReview document without needing a live cluster.
var runClusterRBACReview = func(r *http.Request, payload []byte) commandResult {
	return runForRequest(r, "kubectl", []string{"create", "-f", "-", "-o", "json"}, payload)
}

var runClusterRBACLookup = func(r *http.Request, resource, name string) commandResult {
	return runForRequest(r, "kubectl", []string{"get", resource, name, "-o", "json", "--ignore-not-found"}, nil)
}

func clusterRBACResource(value string) string {
	switch canonicalResourceName(value) {
	case "clusterrole", "clusterroles":
		return "clusterroles"
	case "clusterrolebinding", "clusterrolebindings":
		return "clusterrolebindings"
	default:
		return ""
	}
}

func clusterRBACSubjectAllowed(r *http.Request, resource, verb, name string) bool {
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	if strings.TrimSpace(identity.Username) == "" || clusterRBACResource(resource) == "" {
		return false
	}
	input := rbacAccessReviewRequest{
		User:     platformRBACPrincipal(identity.Username),
		APIGroup: clusterRBACAPIGroup,
		Resource: clusterRBACResource(resource),
		Verb:     verb,
		Name:     name,
	}
	payload, err := json.Marshal(buildRBACReview(input))
	if err != nil {
		return false
	}
	result := runClusterRBACReview(r, payload)
	if !result.OK {
		return false
	}
	var reviewed rbacReviewDocument
	if json.Unmarshal([]byte(result.Output), &reviewed) != nil || reviewed.Kind != "SubjectAccessReview" {
		return false
	}
	return reviewed.Status.Allowed && !reviewed.Status.Denied && reviewed.Status.EvaluationError == ""
}

func clusterRBACActionAllowed(r *http.Request, resource, verb, name, roleRefName string) bool {
	if requestRoleLevel(r) >= 3 {
		return true
	}
	resource = clusterRBACResource(resource)
	if resource == "" || name != "" && !validClusterRBACName(name) || roleRefName != "" && !validClusterRBACName(roleRefName) {
		return false
	}
	// Kubernetes authorizes create requests before the object name is known.
	// Passing a name to SAR here could incorrectly honor resourceNames grants.
	reviewName := name
	if verb == "create" {
		reviewName = ""
	}
	if !clusterRBACSubjectAllowed(r, resource, verb, reviewName) {
		return false
	}
	if verb != "create" && verb != "update" && verb != "patch" {
		return true
	}
	if resource == "clusterroles" {
		// The platform uses its own ServiceAccount for kubectl. Kubernetes would
		// otherwise evaluate escalation against that privileged account.
		return clusterRBACSubjectAllowed(r, "clusterroles", "escalate", name)
	}
	// A user may write a binding only if they can bind its referenced role.
	return clusterRBACSubjectAllowed(r, "clusterroles", "bind", roleRefName)
}

func authorizeClusterRBACAction(w http.ResponseWriter, r *http.Request, resource, verb, name, roleRefName string) bool {
	if clusterRBACActionAllowed(r, resource, verb, name, roleRefName) {
		return true
	}
	respond(w, http.StatusForbidden, commandResult{Error: "当前用户未获得该集群 RBAC 资源的操作权限"})
	return false
}

func clusterRBACManifestVerb(r *http.Request, resource, name string) (string, error) {
	result := runClusterRBACLookup(r, resource, name)
	if !result.OK {
		return "", errors.New("无法确认集群 RBAC 资源是否存在")
	}
	if strings.TrimSpace(result.Output) == "" {
		return "create", nil
	}
	var existing struct {
		Metadata struct {
			Name string `json:"name"`
		} `json:"metadata"`
	}
	if json.Unmarshal([]byte(result.Output), &existing) != nil || existing.Metadata.Name != name {
		return "", fmt.Errorf("无法确认集群 RBAC 资源 %s 的当前状态", name)
	}
	// kubectl apply patches existing resources; update is a separate RBAC verb.
	return "patch", nil
}

func clusterRBACCapabilities(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	resources := map[string]map[string]bool{}
	for _, resource := range []string{"clusterroles", "clusterrolebindings"} {
		verbs := map[string]bool{}
		for _, verb := range clusterRBACVerbs {
			verbs[verb] = false
		}
		resources[resource] = verbs
	}
	resources["clusterroles"]["escalate"] = false
	resources["clusterroles"]["bind"] = false
	if requestRoleLevel(r) >= 3 {
		for _, verbs := range resources {
			for verb := range verbs {
				verbs[verb] = true
			}
		}
	} else {
		// Capabilities describe resource verbs. Escalate and bind are separate
		// because a bind grant may be limited to specific role names; submission
		// checks those permissions against the actual manifest.
		type capabilityCheck struct{ resource, verb string }
		checks := make([]capabilityCheck, 0, len(clusterRBACVerbs)*2+2)
		for _, resource := range []string{"clusterroles", "clusterrolebindings"} {
			for _, verb := range clusterRBACVerbs {
				checks = append(checks, capabilityCheck{resource, verb})
			}
		}
		checks = append(checks, capabilityCheck{"clusterroles", "escalate"}, capabilityCheck{"clusterroles", "bind"})
		allowed := make([]bool, len(checks))
		ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
		defer cancel()
		checkRequest := r.WithContext(ctx)
		var pending sync.WaitGroup
		slots := make(chan struct{}, 4)
		for index, check := range checks {
			pending.Add(1)
			go func(index int, check capabilityCheck) {
				defer pending.Done()
				slots <- struct{}{}
				defer func() { <-slots }()
				if ctx.Err() == nil {
					allowed[index] = clusterRBACSubjectAllowed(checkRequest, check.resource, check.verb, "")
				}
			}(index, check)
		}
		pending.Wait()
		for index, check := range checks {
			resources[check.resource][check.verb] = allowed[index]
		}
	}
	respond(w, http.StatusOK, map[string]any{
		"clusterId": clusterIDFromRequest(r),
		"resources": resources,
	})
}
