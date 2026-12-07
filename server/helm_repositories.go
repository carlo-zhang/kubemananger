package main

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
)

// helmRepositoryEntry is retained for compatibility with clients that still
// read /api/helm-repos. The source of truth is platform_helm_repositories.
type helmRepositoryEntry struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

var helmRepositoryRuntime = struct {
	sync.Mutex
	synced bool
}{}

func storedHelmRepositories() ([]helmRepositoryEntry, error) {
	if platformDB == nil {
		return nil, errors.New("平台数据库不可用")
	}
	repositories, err := listHelmCatalogRepositories(context.Background())
	if err != nil {
		return nil, err
	}
	entries := make([]helmRepositoryEntry, 0, len(repositories))
	for _, repository := range repositories {
		entries = append(entries, helmRepositoryEntry{Name: repository.Name, URL: repository.URL})
	}
	return entries, nil
}

// Compatibility functions no longer persist Kubernetes ConfigMaps. Repository
// definitions have a single source of truth in the platform database.
func saveHelmRepositories(entries []helmRepositoryEntry) commandResult {
	if platformDB == nil {
		return commandResult{Error: "平台数据库不可用"}
	}
	return commandResult{OK: true}
}

func persistCurrentHelmRepositories(r *http.Request) commandResult {
	if platformDB == nil {
		return commandResult{Error: "平台数据库不可用"}
	}
	return commandResult{OK: true}
}

func resetHelmRepositoryRuntime() {
	helmRepositoryRuntime.Lock()
	helmRepositoryRuntime.synced = false
	helmRepositoryRuntime.Unlock()
}

func ensureHelmRepositories() commandResult {
	helmRepositoryRuntime.Lock()
	defer helmRepositoryRuntime.Unlock()
	if helmRepositoryRuntime.synced {
		return commandResult{OK: true}
	}
	if platformDB == nil {
		return commandResult{Error: "平台数据库不可用"}
	}
	repositories, err := listHelmCatalogRepositories(context.Background())
	if err != nil {
		return commandResult{Error: err.Error()}
	}
	for _, listed := range repositories {
		repository, err := getHelmCatalogRepository(context.Background(), listed.ID, true)
		if err != nil {
			return commandResult{Error: err.Error()}
		}
		if !valid(repository.Name) || strings.TrimSpace(repository.URL) == "" {
			return commandResult{Error: "持久化 Helm 仓库配置无效"}
		}
		args := []string{"repo", "add", repository.Name, repository.URL, "--force-update"}
		if repository.Username != "" {
			args = append(args, "--username", repository.Username)
		}
		if repository.PasswordCiphertext != "" {
			password, decryptErr := decryptHelmCredential(repository.PasswordCiphertext)
			if decryptErr != nil {
				return commandResult{Error: decryptErr.Error()}
			}
			args = append(args, "--password", password)
		}
		result := runManagement("helm", args, nil)
		if !result.OK {
			return result
		}
	}
	helmRepositoryRuntime.synced = true
	return commandResult{OK: true}
}

func helmChartUsesRepository(chart string) bool {
	return strings.Contains(chart, "/") && !strings.Contains(chart, "://") && !strings.HasPrefix(chart, ".")
}
