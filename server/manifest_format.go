package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"gopkg.in/yaml.v3"
)

func formatManifest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	input, ok := readYAMLDocument(w, r)
	if !ok {
		return
	}
	outputFormat := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("output")))
	if outputFormat != "yaml" && outputFormat != "json" {
		respond(w, http.StatusBadRequest, commandResult{Error: "输出格式只能是 yaml 或 json"})
		return
	}
	output, err := formatManifestDocument(input, outputFormat)
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "清单格式错误：" + err.Error()})
		return
	}
	respond(w, http.StatusOK, commandResult{OK: true, Output: output})
}

func formatManifestDocument(input []byte, outputFormat string) (string, error) {
	documents, err := decodeManifestDocuments(input)
	if err != nil {
		return "", err
	}
	if len(documents) == 0 {
		return "", errors.New("没有可格式化的资源文档")
	}
	if outputFormat == "yaml" {
		var output bytes.Buffer
		encoder := yaml.NewEncoder(&output)
		encoder.SetIndent(2)
		for _, document := range documents {
			useBlockCollections(document)
			if err := encoder.Encode(document); err != nil {
				return "", err
			}
		}
		if err := encoder.Close(); err != nil {
			return "", err
		}
		return output.String(), nil
	}

	values := make([]any, 0, len(documents))
	for _, document := range documents {
		var value any
		if err := document.Decode(&value); err != nil {
			return "", err
		}
		normalized, err := normalizeYAMLValue(value)
		if err != nil {
			return "", err
		}
		values = append(values, normalized)
	}
	var value any = values[0]
	if len(values) > 1 {
		value = values
	}
	formatted, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return "", err
	}
	return string(formatted) + "\n", nil
}

func decodeManifestDocuments(input []byte) ([]*yaml.Node, error) {
	trimmed := bytes.TrimSpace(input)
	if len(trimmed) > 0 && trimmed[0] == '[' {
		var items []json.RawMessage
		if err := json.Unmarshal(trimmed, &items); err == nil {
			if len(items) == 0 {
				return nil, errors.New("JSON 资源列表不能为空")
			}
			documents := make([]*yaml.Node, 0, len(items))
			for index, item := range items {
				var object map[string]any
				if err := json.Unmarshal(item, &object); err != nil {
					return nil, fmt.Errorf("JSON 第 %d 项必须是资源对象", index+1)
				}
				nodes, err := decodeYAMLDocuments(item)
				if err != nil || len(nodes) != 1 {
					return nil, fmt.Errorf("JSON 第 %d 项无法转换", index+1)
				}
				documents = append(documents, nodes[0])
			}
			return documents, nil
		}
	}
	return decodeYAMLDocuments(input)
}

func decodeYAMLDocuments(input []byte) ([]*yaml.Node, error) {
	decoder := yaml.NewDecoder(bytes.NewReader(input))
	documents := make([]*yaml.Node, 0, 1)
	for {
		var document yaml.Node
		err := decoder.Decode(&document)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		if len(document.Content) == 0 {
			continue
		}
		root := document.Content[0]
		if root.Kind == yaml.ScalarNode && root.Tag == "!!null" && root.Value == "" {
			continue
		}
		documents = append(documents, &document)
	}
	return documents, nil
}

func useBlockCollections(node *yaml.Node) {
	if node.Kind == yaml.MappingNode || node.Kind == yaml.SequenceNode {
		node.Style &^= yaml.FlowStyle
	}
	for _, child := range node.Content {
		useBlockCollections(child)
	}
}

func normalizeYAMLValue(value any) (any, error) {
	switch typed := value.(type) {
	case map[string]any:
		result := make(map[string]any, len(typed))
		for key, child := range typed {
			normalized, err := normalizeYAMLValue(child)
			if err != nil {
				return nil, err
			}
			result[key] = normalized
		}
		return result, nil
	case map[any]any:
		result := make(map[string]any, len(typed))
		for key, child := range typed {
			text, ok := key.(string)
			if !ok {
				return nil, fmt.Errorf("JSON 不支持非字符串字段名 %v", key)
			}
			normalized, err := normalizeYAMLValue(child)
			if err != nil {
				return nil, err
			}
			result[text] = normalized
		}
		return result, nil
	case []any:
		result := make([]any, len(typed))
		for index, child := range typed {
			normalized, err := normalizeYAMLValue(child)
			if err != nil {
				return nil, err
			}
			result[index] = normalized
		}
		return result, nil
	default:
		return value, nil
	}
}

func normalizeJSONDocumentList(input []byte) ([]byte, error) {
	trimmed := bytes.TrimSpace(input)
	if len(trimmed) == 0 || trimmed[0] != '[' {
		return input, nil
	}
	var items []json.RawMessage
	if err := json.Unmarshal(trimmed, &items); err != nil {
		return input, nil
	}
	if len(items) == 0 {
		return nil, errors.New("JSON 资源列表不能为空")
	}
	parts := make([][]byte, 0, len(items))
	for index, item := range items {
		var object map[string]any
		if err := json.Unmarshal(item, &object); err != nil {
			return nil, fmt.Errorf("JSON 第 %d 项必须是资源对象", index+1)
		}
		parts = append(parts, bytes.TrimSpace(item))
	}
	return bytes.Join(parts, []byte("\n---\n")), nil
}
