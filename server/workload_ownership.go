package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

const (
	managedByLabelKey          = "app.kubernetes.io/managed-by"
	managedByLabelValue        = "kubemanager"
	managerOwnerLabelKey       = "kubemanager.io/owner"
	managerMarkerLabelKey      = "kubemanager"
	managerCreatedByAnnotation = "kubemanager.io/created-by"
	managerUserAnnotation      = "kubemanager.io/platform-user"
	managerWorkloadAnnotation  = "kubemanager.io/workload"
	managerKindAnnotation      = "kubemanager.io/workload-kind"
)

var kubernetesLabelValue = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9_.-]{0,61}[A-Za-z0-9])?$`)

var ownedWorkloadKinds = map[string]struct{}{
	"deployment": {}, "statefulset": {}, "daemonset": {}, "replicaset": {},
	"job": {}, "cronjob": {}, "pod": {},
}

type ownedManifestResource struct {
	document    *yaml.Node
	root        *yaml.Node
	kind        string
	name        string
	namespace   string
	labels      map[string]string
	selector    map[string]string
	annotations map[string]string
}

// managedResourceOwner is deliberately configurable, while keeping the local
// kubemanager install's documented marker stable by default.
func managedResourceOwner() string {
	value := strings.TrimSpace(os.Getenv("KUBEMANAGER_RESOURCE_OWNER"))
	if len(value) == 0 || len(value) > 63 || !kubernetesLabelValue.MatchString(value) {
		return "carlo"
	}
	return value
}

func yamlMappingValue(mapping *yaml.Node, key string) *yaml.Node {
	if mapping == nil || mapping.Kind != yaml.MappingNode {
		return nil
	}
	for index := 0; index+1 < len(mapping.Content); index += 2 {
		if mapping.Content[index].Value == key {
			return mapping.Content[index+1]
		}
	}
	return nil
}

func ensureYAMLMapping(mapping *yaml.Node, key string) (*yaml.Node, error) {
	if mapping == nil || mapping.Kind != yaml.MappingNode {
		return nil, errors.New("资源根节点必须是对象")
	}
	if existing := yamlMappingValue(mapping, key); existing != nil {
		if existing.Kind != yaml.MappingNode {
			return nil, fmt.Errorf("%s 必须是对象", key)
		}
		return existing, nil
	}
	keyNode := &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key}
	valueNode := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
	mapping.Content = append(mapping.Content, keyNode, valueNode)
	return valueNode, nil
}

func yamlScalar(mapping *yaml.Node, key string) string {
	value := yamlMappingValue(mapping, key)
	if value == nil || value.Kind != yaml.ScalarNode {
		return ""
	}
	return strings.TrimSpace(value.Value)
}

func yamlStringMap(mapping *yaml.Node, key string) map[string]string {
	result := map[string]string{}
	value := yamlMappingValue(mapping, key)
	if value == nil || value.Kind != yaml.MappingNode {
		return result
	}
	for index := 0; index+1 < len(value.Content); index += 2 {
		item := value.Content[index+1]
		if item.Kind == yaml.ScalarNode {
			result[value.Content[index].Value] = item.Value
		}
	}
	return result
}

func setYAMLString(mapping *yaml.Node, key, value string) {
	for index := 0; index+1 < len(mapping.Content); index += 2 {
		if mapping.Content[index].Value == key {
			mapping.Content[index+1] = &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: value}
			return
		}
	}
	mapping.Content = append(mapping.Content,
		&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key},
		&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: value},
	)
}

func deleteYAMLKey(mapping *yaml.Node, key string) {
	if mapping == nil || mapping.Kind != yaml.MappingNode {
		return
	}
	for index := 0; index+1 < len(mapping.Content); index += 2 {
		if mapping.Content[index].Value == key {
			mapping.Content = append(mapping.Content[:index], mapping.Content[index+2:]...)
			return
		}
	}
}

func nestedYAMLMapping(root *yaml.Node, keys ...string) *yaml.Node {
	current := root
	for _, key := range keys {
		current = yamlMappingValue(current, key)
		if current == nil || current.Kind != yaml.MappingNode {
			return nil
		}
	}
	return current
}

func describeOwnedManifest(document *yaml.Node) (ownedManifestResource, error) {
	resource := ownedManifestResource{document: document, labels: map[string]string{}, selector: map[string]string{}, annotations: map[string]string{}}
	if document == nil || len(document.Content) == 0 || document.Content[0].Kind != yaml.MappingNode {
		return resource, errors.New("资源文档必须是对象")
	}
	resource.root = document.Content[0]
	resource.kind = yamlScalar(resource.root, "kind")
	metadata := yamlMappingValue(resource.root, "metadata")
	if metadata != nil && metadata.Kind != yaml.MappingNode {
		return resource, errors.New("metadata 必须是对象")
	}
	resource.name = yamlScalar(metadata, "name")
	resource.namespace = yamlScalar(metadata, "namespace")
	if resource.namespace == "" {
		resource.namespace = "default"
	}
	resource.labels = yamlStringMap(metadata, "labels")
	resource.annotations = yamlStringMap(metadata, "annotations")
	if strings.EqualFold(resource.kind, "Service") {
		resource.selector = yamlStringMap(yamlMappingValue(resource.root, "spec"), "selector")
		return resource, nil
	}
	kind := strings.ToLower(resource.kind)
	var podMetadata *yaml.Node
	switch kind {
	case "pod":
		podMetadata = metadata
	case "cronjob":
		podMetadata = nestedYAMLMapping(resource.root, "spec", "jobTemplate", "spec", "template", "metadata")
	default:
		podMetadata = nestedYAMLMapping(resource.root, "spec", "template", "metadata")
	}
	resource.labels = yamlStringMap(podMetadata, "labels")
	return resource, nil
}

func selectorMatchesLabels(selector, labels map[string]string) bool {
	if len(selector) == 0 || len(labels) == 0 {
		return false
	}
	for key, value := range selector {
		if labels[key] != value {
			return false
		}
	}
	return true
}

func decorateOwnedResource(resource ownedManifestResource, identity platformIdentity, workloadName, workloadKind string) error {
	metadata, err := ensureYAMLMapping(resource.root, "metadata")
	if err != nil {
		return err
	}
	labels, err := ensureYAMLMapping(metadata, "labels")
	if err != nil {
		return fmt.Errorf("metadata.labels %w", err)
	}
	owner := managedResourceOwner()
	setYAMLString(labels, managerMarkerLabelKey, owner)
	setYAMLString(labels, managedByLabelKey, managedByLabelValue)
	setYAMLString(labels, managerOwnerLabelKey, owner)
	annotations, err := ensureYAMLMapping(metadata, "annotations")
	if err != nil {
		return fmt.Errorf("metadata.annotations %w", err)
	}
	setYAMLString(annotations, managerCreatedByAnnotation, owner)
	if identity.Username != "" {
		setYAMLString(annotations, managerUserAnnotation, identity.Username)
	}
	if workloadName != "" {
		setYAMLString(annotations, managerWorkloadAnnotation, workloadName)
	}
	if workloadKind != "" {
		setYAMLString(annotations, managerKindAnnotation, workloadKind)
	}
	return nil
}

// decorateManagedWorkloadManifest is the server-side ownership boundary. It
// marks every workload applied through the platform and only marks a Service
// as linked when its selector uniquely matches a workload in the same request,
// or when the UI already supplied the reserved platform marker.
func decorateManagedWorkloadManifest(input []byte, identity platformIdentity) ([]byte, error) {
	documents, err := decodeManifestDocuments(input)
	if err != nil {
		return nil, err
	}
	resources := make([]ownedManifestResource, 0, len(documents))
	workloads := make([]ownedManifestResource, 0, len(documents))
	for index, document := range documents {
		resource, describeErr := describeOwnedManifest(document)
		if describeErr != nil {
			return nil, fmt.Errorf("第 %d 个资源：%w", index+1, describeErr)
		}
		resources = append(resources, resource)
		if _, supported := ownedWorkloadKinds[strings.ToLower(resource.kind)]; supported {
			workloads = append(workloads, resource)
		}
	}
	changed := false
	for _, resource := range resources {
		kind := strings.ToLower(resource.kind)
		if _, supported := ownedWorkloadKinds[kind]; supported {
			if err = decorateOwnedResource(resource, identity, resource.name, resource.kind); err != nil {
				return nil, err
			}
			changed = true
			continue
		}
		if kind != "service" {
			continue
		}
		var matches []ownedManifestResource
		for _, workload := range workloads {
			if workload.namespace == resource.namespace && selectorMatchesLabels(resource.selector, workload.labels) {
				matches = append(matches, workload)
			}
		}
		markedByUI := resource.labels[managedByLabelKey] == managedByLabelValue || resource.labels[managerMarkerLabelKey] != ""
		if len(matches) == 1 {
			if err = decorateOwnedResource(resource, identity, matches[0].name, matches[0].kind); err != nil {
				return nil, err
			}
			changed = true
		} else if markedByUI {
			workloadName := resource.annotations[managerWorkloadAnnotation]
			workloadKind := resource.annotations[managerKindAnnotation]
			_, supportedKind := ownedWorkloadKinds[strings.ToLower(workloadKind)]
			// Only a standalone Service created by the Service form may carry an
			// explicit existing-workload reference. When workloads are present in
			// the same manifest, the selector must identify exactly one of them.
			if len(workloads) != 0 || !valid(workloadName) || !supportedKind {
				workloadName, workloadKind = "", ""
			}
			if err = decorateOwnedResource(resource, identity, workloadName, workloadKind); err != nil {
				return nil, err
			}
			if workloadName == "" {
				metadata := yamlMappingValue(resource.root, "metadata")
				annotations := yamlMappingValue(metadata, "annotations")
				deleteYAMLKey(annotations, managerWorkloadAnnotation)
				deleteYAMLKey(annotations, managerKindAnnotation)
			}
			changed = true
		}
	}
	if !changed {
		return input, nil
	}
	var output bytes.Buffer
	encoder := yaml.NewEncoder(&output)
	encoder.SetIndent(2)
	for _, document := range documents {
		useBlockCollections(document)
		if err = encoder.Encode(document); err != nil {
			return nil, err
		}
	}
	if err = encoder.Close(); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}

type cascadeServiceList struct {
	Items []struct {
		Metadata struct {
			Name        string            `json:"name"`
			Labels      map[string]string `json:"labels"`
			Annotations map[string]string `json:"annotations"`
		} `json:"metadata"`
	} `json:"items"`
}

func filterOwnedCascadeServices(input []byte, workloadName, workloadKind string) ([]string, error) {
	var list cascadeServiceList
	if err := json.Unmarshal(input, &list); err != nil {
		return nil, fmt.Errorf("解析关联 Service 失败: %w", err)
	}
	owner := managedResourceOwner()
	names := make([]string, 0)
	for _, service := range list.Items {
		labels, annotations := service.Metadata.Labels, service.Metadata.Annotations
		if labels[managerMarkerLabelKey] != owner || labels[managedByLabelKey] != managedByLabelValue || labels[managerOwnerLabelKey] != owner {
			continue
		}
		if annotations[managerWorkloadAnnotation] != workloadName || !strings.EqualFold(annotations[managerKindAnnotation], workloadKind) {
			continue
		}
		if valid(service.Metadata.Name) {
			names = append(names, service.Metadata.Name)
		}
	}
	sort.Strings(names)
	return names, nil
}
