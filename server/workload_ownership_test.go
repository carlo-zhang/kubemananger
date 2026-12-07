package main

import (
	"strings"
	"testing"
)

type ownershipTestResource struct {
	Kind     string `yaml:"kind"`
	Metadata struct {
		Name        string            `yaml:"name"`
		Labels      map[string]string `yaml:"labels"`
		Annotations map[string]string `yaml:"annotations"`
	} `yaml:"metadata"`
}

func decodeOwnershipResources(t *testing.T, input []byte) []ownershipTestResource {
	t.Helper()
	documents, err := decodeManifestDocuments(input)
	if err != nil {
		t.Fatalf("decode ownership documents: %v\n%s", err, input)
	}
	resources := make([]ownershipTestResource, 0, len(documents))
	for _, document := range documents {
		var resource ownershipTestResource
		if err = document.Decode(&resource); err != nil {
			t.Fatalf("decode ownership resource: %v", err)
		}
		resources = append(resources, resource)
	}
	return resources
}

func TestDecorateManagedWorkloadManifestLinksMatchingService(t *testing.T) {
	input := []byte(`apiVersion: apps/v1
kind: Deployment
metadata:
  name: demo
  namespace: default
spec:
  selector:
    matchLabels:
      app: demo
  template:
    metadata:
      labels:
        app: demo
    spec:
      containers:
      - name: app
        image: nginx
---
apiVersion: v1
kind: Service
metadata:
  name: demo
  namespace: default
spec:
  selector:
    app: demo
  ports:
  - port: 80
`)
	output, err := decorateManagedWorkloadManifest(input, platformIdentity{Username: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	resources := decodeOwnershipResources(t, output)
	if len(resources) != 2 {
		t.Fatalf("expected two resources, got %d", len(resources))
	}
	for _, resource := range resources {
		if resource.Metadata.Labels[managerMarkerLabelKey] != "carlo" || resource.Metadata.Labels[managedByLabelKey] != managedByLabelValue || resource.Metadata.Labels[managerOwnerLabelKey] != "carlo" {
			t.Fatalf("%s missing ownership labels: %#v", resource.Kind, resource.Metadata.Labels)
		}
		if resource.Metadata.Annotations[managerCreatedByAnnotation] != "carlo" || resource.Metadata.Annotations[managerUserAnnotation] != "admin" {
			t.Fatalf("%s missing creator annotations: %#v", resource.Kind, resource.Metadata.Annotations)
		}
	}
	service := resources[1]
	if service.Metadata.Annotations[managerWorkloadAnnotation] != "demo" || service.Metadata.Annotations[managerKindAnnotation] != "Deployment" {
		t.Fatalf("service was not linked to workload: %#v", service.Metadata.Annotations)
	}
}

func TestDecorateManagedWorkloadManifestLeavesUnmanagedObjectsUntouched(t *testing.T) {
	input := []byte("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: demo\ndata:\n  value: ok\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: external\nspec:\n  selector:\n    app: elsewhere\n  ports:\n  - port: 80\n")
	output, err := decorateManagedWorkloadManifest(input, platformIdentity{Username: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	if string(output) != string(input) {
		t.Fatalf("unmanaged resources changed:\n%s", output)
	}
}

func TestDecorateManagedWorkloadManifestNormalizesMarkedService(t *testing.T) {
	input := []byte(`apiVersion: v1
kind: Service
metadata:
  name: demo
  labels:
    app.kubernetes.io/managed-by: kubemanager
  annotations:
    kubemanager.io/workload: demo-app
    kubemanager.io/workload-kind: StatefulSet
spec:
  selector:
    app: demo
  ports:
  - port: 80
`)
	output, err := decorateManagedWorkloadManifest(input, platformIdentity{Username: "operator"})
	if err != nil {
		t.Fatal(err)
	}
	resource := decodeOwnershipResources(t, output)[0]
	if resource.Metadata.Labels[managerMarkerLabelKey] != "carlo" || resource.Metadata.Annotations[managerUserAnnotation] != "operator" {
		t.Fatalf("marked service was not normalized: %#v %#v", resource.Metadata.Labels, resource.Metadata.Annotations)
	}
	if resource.Metadata.Annotations[managerWorkloadAnnotation] != "demo-app" || resource.Metadata.Annotations[managerKindAnnotation] != "StatefulSet" {
		t.Fatalf("service link was lost: %#v", resource.Metadata.Annotations)
	}
}

func TestDecorateManagedWorkloadManifestLinksEachServiceToUniqueWorkload(t *testing.T) {
	input := []byte(`apiVersion: apps/v1
kind: Deployment
metadata:
  name: frontend
  namespace: default
spec:
  template:
    metadata:
      labels:
        app: frontend
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: database
  namespace: default
spec:
  template:
    metadata:
      labels:
        app: database
---
apiVersion: v1
kind: Service
metadata:
  name: frontend
  namespace: default
spec:
  selector:
    app: frontend
---
apiVersion: v1
kind: Service
metadata:
  name: database
  namespace: default
spec:
  selector:
    app: database
`)
	output, err := decorateManagedWorkloadManifest(input, platformIdentity{Username: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	resources := decodeOwnershipResources(t, output)
	if len(resources) != 4 {
		t.Fatalf("expected four resources, got %d", len(resources))
	}
	want := map[string][2]string{
		"frontend": {"frontend", "Deployment"},
		"database": {"database", "StatefulSet"},
	}
	for _, resource := range resources[2:] {
		expected := want[resource.Metadata.Name]
		if resource.Metadata.Annotations[managerWorkloadAnnotation] != expected[0] || resource.Metadata.Annotations[managerKindAnnotation] != expected[1] {
			t.Fatalf("service %s linked incorrectly: %#v", resource.Metadata.Name, resource.Metadata.Annotations)
		}
	}
}

func TestDecorateManagedWorkloadManifestRejectsAmbiguousClientLink(t *testing.T) {
	input := []byte(`apiVersion: apps/v1
kind: Deployment
metadata:
  name: first
spec:
  template:
    metadata:
      labels:
        app: shared
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: second
spec:
  template:
    metadata:
      labels:
        app: shared
---
apiVersion: v1
kind: Service
metadata:
  name: shared
  labels:
    kubemanager: carlo
  annotations:
    kubemanager.io/workload: first
    kubemanager.io/workload-kind: Deployment
spec:
  selector:
    app: shared
`)
	output, err := decorateManagedWorkloadManifest(input, platformIdentity{Username: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	service := decodeOwnershipResources(t, output)[2]
	if service.Metadata.Annotations[managerWorkloadAnnotation] != "" || service.Metadata.Annotations[managerKindAnnotation] != "" {
		t.Fatalf("ambiguous service retained client-supplied link: %#v", service.Metadata.Annotations)
	}
	if service.Metadata.Labels[managerMarkerLabelKey] != "carlo" || service.Metadata.Labels[managedByLabelKey] != managedByLabelValue {
		t.Fatalf("platform ownership markers were lost: %#v", service.Metadata.Labels)
	}
}

func TestFilterOwnedCascadeServicesRequiresAllOwnershipMarkers(t *testing.T) {
	input := []byte(`{"items":[
{"metadata":{"name":"linked","labels":{"kubemanager":"carlo","app.kubernetes.io/managed-by":"kubemanager","kubemanager.io/owner":"carlo"},"annotations":{"kubemanager.io/workload":"demo","kubemanager.io/workload-kind":"Deployment"}}},
{"metadata":{"name":"wrong-kind","labels":{"kubemanager":"carlo","app.kubernetes.io/managed-by":"kubemanager","kubemanager.io/owner":"carlo"},"annotations":{"kubemanager.io/workload":"demo","kubemanager.io/workload-kind":"StatefulSet"}}},
{"metadata":{"name":"missing-owner","labels":{"kubemanager":"carlo","app.kubernetes.io/managed-by":"kubemanager"},"annotations":{"kubemanager.io/workload":"demo","kubemanager.io/workload-kind":"Deployment"}}}
]}`)
	names, err := filterOwnedCascadeServices(input, "demo", "deployment")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(names, ",") != "linked" {
		t.Fatalf("unexpected cascade targets: %#v", names)
	}
}

func TestDescribeOwnedManifestRejectsInvalidMetadata(t *testing.T) {
	documents, err := decodeManifestDocuments([]byte("apiVersion: apps/v1\nkind: Deployment\nmetadata: broken\n"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = describeOwnedManifest(documents[0]); err == nil {
		t.Fatal("expected invalid metadata to be rejected")
	}
}
