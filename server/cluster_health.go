package main

import (
	"sync"
	"time"
)

// Cache only node summaries. Permissions and the Secret inventory stay request scoped.
type healthEntry struct {
	version string
	info    managedClusterInfo
	checked time.Time
	pending chan struct{}
}
type healthCache struct {
	sync.Mutex
	entries map[string]*healthEntry
	slots   chan struct{}
}

var clusterHealth = healthCache{entries: make(map[string]*healthEntry), slots: make(chan struct{}, 8)}

func (c *healthCache) invalidate(id string) { c.Lock(); delete(c.entries, id); c.Unlock() }

func (c *healthCache) get(id, version string, force bool, probe func() managedClusterInfo) managedClusterInfo {
	c.Lock()
	entry := c.entries[id]
	if entry == nil || entry.version != version {
		for key, old := range c.entries {
			if old.pending == nil && time.Since(old.checked) > 5*time.Minute {
				delete(c.entries, key)
			}
		}
		entry = &healthEntry{version: version}
		c.entries[id] = entry
	}
	age := time.Since(entry.checked)
	previous := entry.info
	if !force && age < 20*time.Second {
		c.Unlock()
		return previous
	}
	staleOK := !force && age < 90*time.Second
	if pending := entry.pending; pending != nil {
		c.Unlock()
		if staleOK {
			return previous
		}
		<-pending
		c.Lock()
		defer c.Unlock()
		return entry.info
	}
	entry.pending = make(chan struct{})
	c.Unlock()
	refresh := func() managedClusterInfo {
		c.slots <- struct{}{}
		info := probe()
		<-c.slots
		c.Lock()
		entry.info = info
		entry.checked = time.Now()
		close(entry.pending)
		entry.pending = nil
		c.Unlock()
		return info
	}
	if staleOK {
		go refresh()
		return previous
	}
	return refresh()
}
