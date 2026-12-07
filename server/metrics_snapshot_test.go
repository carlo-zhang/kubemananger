package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestMetricsSnapshotSeparatesQuerySelectedClusters(t *testing.T) {
	metricsSnapshots.Lock()
	previous := metricsSnapshots.items
	metricsSnapshots.items = map[string]metricsSnapshotEntry{
		"edge-a": {data: []byte(`{"cluster":"edge-a"}`), updatedAt: time.Now()},
	}
	metricsSnapshots.Unlock()
	t.Cleanup(func() {
		metricsSnapshots.Lock()
		metricsSnapshots.items = previous
		metricsSnapshots.Unlock()
	})

	request := httptest.NewRequest(http.MethodGet, "/api/metrics-snapshot?cluster=edge-a", nil)
	response := httptest.NewRecorder()
	metricsSnapshot(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("expected %d, got %d: %s", http.StatusOK, response.Code, response.Body.String())
	}
	if got := strings.TrimSpace(response.Body.String()); got != `{"cluster":"edge-a"}` {
		t.Fatalf("unexpected cached payload: %s", got)
	}
}
