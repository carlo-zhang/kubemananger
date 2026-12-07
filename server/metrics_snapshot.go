package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"
)

const metricsSnapshotTTL = 8 * time.Second

type metricsSnapshotEntry struct {
	data      []byte
	updatedAt time.Time
}

var metricsSnapshots = struct {
	sync.Mutex
	items map[string]metricsSnapshotEntry
}{items: map[string]metricsSnapshotEntry{}}

func registerMetricsSnapshot(mux *http.ServeMux) {
	mux.HandleFunc("/api/metrics-snapshot", metricsSnapshot)
}

func metricsSnapshot(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	clusterID := clusterIDFromRequest(r)
	identity, _ := r.Context().Value(authContextKey{}).(platformIdentity)
	scoped := hasNamespaceScope(identity)
	metricsSnapshots.Lock()
	cached, fresh := metricsSnapshots.items[clusterID]
	metricsSnapshots.Unlock()
	if !scoped && fresh && time.Since(cached.updatedAt) < metricsSnapshotTTL {
		w.Header().Set("Content-Type", "application/json")
		w.Write(cached.data)
		return
	}

	var nodeResult, podResult commandResult
	if scoped {
		nodeResult = commandResult{OK: true}
		allNamespaces, namespaces := allowedNamespaces(identity, clusterID)
		if allNamespaces {
			podResult = runForRequest(r, "kubectl", []string{"top", "pods", "-A", "--containers", "--no-headers"}, nil)
			if podResult.OK {
				podResult.Output = filterPodMetricsOutput(podResult.Output, identity, clusterID)
			}
		} else {
			podResult.OK = true
			for _, namespace := range namespaces {
				result := runForRequest(r, "kubectl", []string{"top", "pods", "-n", namespace, "--containers", "--no-headers"}, nil)
				if !result.OK {
					podResult = result
					break
				}
				podResult.Output += result.Output
			}
		}
	} else {
		var wait sync.WaitGroup
		wait.Add(2)
		go func() {
			defer wait.Done()
			nodeResult = runForRequest(r, "kubectl", []string{"top", "nodes", "--no-headers"}, nil)
		}()
		go func() {
			defer wait.Done()
			podResult = runForRequest(r, "kubectl", []string{"top", "pods", "-A", "--containers", "--no-headers"}, nil)
		}()
		wait.Wait()
	}
	if !nodeResult.OK || !podResult.OK {
		message := nodeResult.Error
		output := nodeResult.Output
		if !podResult.OK {
			if message == "" {
				message = podResult.Error
			}
			if output == "" {
				output = podResult.Output
			}
		}
		if message == "" {
			message = "Metrics API 暂不可用"
		}
		respond(w, http.StatusServiceUnavailable, commandResult{Error: message, Output: output})
		return
	}
	payload, err := json.Marshal(map[string]any{
		"cluster":     clusterID,
		"generatedAt": time.Now().UTC().Format(time.RFC3339),
		"nodesOutput": nodeResult.Output,
		"podsOutput":  podResult.Output,
	})
	if err != nil {
		respond(w, http.StatusInternalServerError, commandResult{Error: "Metrics 快照编码失败"})
		return
	}
	if !scoped {
		metricsSnapshots.Lock()
		metricsSnapshots.items[clusterID] = metricsSnapshotEntry{data: payload, updatedAt: time.Now()}
		metricsSnapshots.Unlock()
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(payload)
}

// `kubectl top pods -A --no-headers` starts every row with the namespace.
// Wildcard grants still exclude platform-protected namespaces, matching the
// direct resource API authorization policy.
func filterPodMetricsOutput(output string, identity platformIdentity, clusterID string) string {
	lines := strings.Split(output, "\n")
	filtered := make([]string, 0, len(lines))
	for _, line := range lines {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		if namespaceVisibleToIdentity(identity, clusterID, fields[0]) {
			filtered = append(filtered, line)
		}
	}
	if len(filtered) == 0 {
		return ""
	}
	return strings.Join(filtered, "\n") + "\n"
}
