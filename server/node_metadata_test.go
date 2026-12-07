package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func nodeMetadataValue(value string) *string { return &value }

func TestBuildNodeMetadataPatchSupportsEmptyValuesAndDeletes(t *testing.T) {
	patch, err := buildNodeMetadataPatch(
		map[string]*string{
			"example.com/enabled":  nodeMetadataValue(""),
			"example.com/obsolete": nil,
		},
		map[string]*string{
			"example.com/notes": nodeMetadataValue("first line\nsecond line"),
			"example.com/empty": nodeMetadataValue(""),
			"example.com/old":   nil,
		},
	)
	if err != nil {
		t.Fatalf("build metadata patch: %v", err)
	}
	var decoded struct {
		Metadata struct {
			Labels      map[string]*string `json:"labels"`
			Annotations map[string]*string `json:"annotations"`
		} `json:"metadata"`
	}
	if err = json.Unmarshal(patch, &decoded); err != nil {
		t.Fatalf("decode metadata patch: %v", err)
	}
	if value := decoded.Metadata.Labels["example.com/enabled"]; value == nil || *value != "" {
		t.Fatalf("empty label value was not preserved: %#v", value)
	}
	if value, exists := decoded.Metadata.Labels["example.com/obsolete"]; !exists || value != nil {
		t.Fatalf("label deletion was not encoded as null: %#v", decoded.Metadata.Labels)
	}
	if value := decoded.Metadata.Annotations["example.com/notes"]; value == nil || *value != "first line\nsecond line" {
		t.Fatalf("multiline annotation was not preserved: %#v", value)
	}
	if value, exists := decoded.Metadata.Annotations["example.com/old"]; !exists || value != nil {
		t.Fatalf("annotation deletion was not encoded as null: %#v", decoded.Metadata.Annotations)
	}
}

func TestBuildNodeMetadataPatchValidatesKubernetesMetadata(t *testing.T) {
	if _, err := buildNodeMetadataPatch(map[string]*string{"example.com/key": nodeMetadataValue("with space")}, nil); err == nil || !strings.Contains(err.Error(), "标签值无效") {
		t.Fatalf("expected invalid label value error, got %v", err)
	}
	if _, err := buildNodeMetadataPatch(nil, map[string]*string{"Bad_Prefix/key": nodeMetadataValue("")}); err == nil || !strings.Contains(err.Error(), "注解键无效") {
		t.Fatalf("expected invalid annotation key error, got %v", err)
	}
	if _, err := buildNodeMetadataPatch(nil, nil); err == nil {
		t.Fatal("expected empty metadata patch to fail")
	}
}
