package main

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestClusterHealthRefresh(t *testing.T) {
	c := healthCache{entries: map[string]*healthEntry{}, slots: make(chan struct{}, 1)}
	n := 0
	probe := func() managedClusterInfo { n++; return managedClusterInfo{Nodes: n} }
	for _, step := range []struct {
		version string
		force   bool
		want    int
	}{{"v1", false, 1}, {"v1", false, 1}, {"v1", true, 2}, {"v2", false, 3}} {
		if got := c.get("a", step.version, step.force, probe); got.Nodes != step.want {
			t.Fatal(got)
		}
	}
	c.entries["a"].checked = time.Now().Add(-30 * time.Second)
	release := make(chan struct{})
	slow := func() managedClusterInfo { <-release; return managedClusterInfo{Nodes: 4} }
	if got := c.get("a", "v2", false, slow); got.Nodes != 3 {
		t.Fatal(got)
	}
	c.Lock()
	pending := c.entries["a"].pending
	c.Unlock()
	close(release)
	select {
	case <-pending:
	case <-time.After(time.Second):
		t.Fatal("background refresh timed out")
	}
	if got := c.get("a", "v2", false, probe); got.Nodes != 4 {
		t.Fatal(got)
	}
}
func TestRemoteForwardPluginGate(t *testing.T) {
	withPortForwardSessions(t, forwardSession("remote", "u", "prod", "default"), forwardSession("local", "u", "in-cluster", "default"))
	for _, id := range []string{"remote", "local"} {
		r := httptest.NewRequest("GET", "/forward/"+id+"/", nil)
		if needsRemoteCluster(r) != (id == "remote") {
			t.Fatal(id)
		}
	}
}
