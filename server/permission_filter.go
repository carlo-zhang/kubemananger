package main

import (
	"encoding/json"
	"net/http"
)

func namespaceVisibleToIdentity(identity platformIdentity, clusterID, namespace string) bool {
	if identity.Role != "admin" && isProtectedNamespace(namespace) {
		return false
	}
	return !hasNamespaceScope(identity) || namespacePermissionAllows(identity, clusterID, namespace, false)
}

func filterKubernetesListForRequest(r *http.Request, raw []byte) ([]byte, error) {
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	if !hasNamespaceScope(identity) {
		return raw, nil
	}
	return filterKubernetesList(raw, identity, clusterIDFromRequest(r))
}

func filterKubernetesList(raw []byte, identity platformIdentity, clusterID string) ([]byte, error) {
	var list map[string]json.RawMessage
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	var items []json.RawMessage
	if err := json.Unmarshal(list["items"], &items); err != nil {
		return nil, err
	}
	filtered := make([]json.RawMessage, 0, len(items))
	for _, item := range items {
		var metadata struct {
			Kind     string `json:"kind"`
			Metadata struct {
				Name      string `json:"name"`
				Namespace string `json:"namespace"`
			} `json:"metadata"`
		}
		if err := json.Unmarshal(item, &metadata); err != nil {
			continue
		}
		namespace := metadata.Metadata.Namespace
		if metadata.Kind == "Namespace" {
			namespace = metadata.Metadata.Name
		}
		if namespace == "" || !namespaceVisibleToIdentity(identity, clusterID, namespace) {
			continue
		}
		filtered = append(filtered, item)
	}
	encodedItems, err := json.Marshal(filtered)
	if err != nil {
		return nil, err
	}
	list["items"] = encodedItems
	return json.Marshal(list)
}

func filterSummaryForRequest(r *http.Request, raw []byte) ([]byte, error) {
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	if !hasNamespaceScope(identity) {
		return raw, nil
	}
	var data map[string]json.RawMessage
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, err
	}
	clusterID := clusterIDFromRequest(r)
	for key, list := range data {
		filtered, err := filterKubernetesList(list, identity, clusterID)
		if err != nil {
			return nil, err
		}
		data[key] = filtered
	}
	return json.Marshal(data)
}
