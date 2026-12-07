package pcvm

import (
	"sort"
	"sync"
	"time"
)

// Entry is one immutable revision of a cached page. A page key keeps an
// ordered revision history so an old version can still be shown when the
// user goes back, while a newer revision never mutates an older snapshot.
type Entry struct {
	Key           string     `json:"key"`
	BizID         string     `json:"bizId"`
	FilterKey     string     `json:"filterKey"`
	Page          int        `json:"page"`
	PageSize      int        `json:"pageSize"`
	Revision      int64      `json:"revision"`
	DataVersion   int64      `json:"dataVersion"`
	Payload       PageData   `json:"payload"`
	CachedAt      time.Time  `json:"cachedAt"`
	ExpiresAt     time.Time  `json:"expiresAt"`
	Stale         bool       `json:"stale"`
	StaleReason   string     `json:"staleReason,omitempty"`
	InvalidatedAt *time.Time `json:"invalidatedAt,omitempty"`
	Superseded    bool       `json:"superseded"`
}

// EntrySummary is the compact cache inspection view.
type EntrySummary struct {
	Key           string    `json:"key"`
	BizID         string    `json:"bizId"`
	FilterKey     string    `json:"filterKey"`
	Page          int       `json:"page"`
	PageSize      int       `json:"pageSize"`
	Revision      int64     `json:"revision"`
	DataVersion   int64     `json:"dataVersion"`
	CachedAt      time.Time `json:"cachedAt"`
	ExpiresAt     time.Time `json:"expiresAt"`
	Stale         bool      `json:"stale"`
	StaleReason   string    `json:"staleReason,omitempty"`
	Superseded    bool      `json:"superseded"`
	RevisionCount int       `json:"revisionCount"`
}

type pageSlot struct {
	key       string
	revisions []*Entry
}

// PageCache is a goroutine-safe local pagination cache.
type PageCache struct {
	mu    sync.RWMutex
	slots map[string]*pageSlot
	clock Clock
}

// NewPageCache creates an empty cache.
func NewPageCache(clock Clock) *PageCache {
	if clock == nil {
		clock = SystemClock{}
	}
	return &PageCache{slots: make(map[string]*pageSlot), clock: clock}
}

// Put stores data as a new revision of its page key. The previous current
// revision is marked superseded but retained; old pages are never merged
// with or overwritten by the new version.
func (c *PageCache) Put(data PageData, ttl time.Duration) *Entry {
	now := c.clock.Now()
	key := CacheKeyOf(BizID(data.BizID), data.FilterKey, data.Page, data.PageSize)
	c.mu.Lock()
	defer c.mu.Unlock()
	slot := c.slots[key]
	if slot == nil {
		slot = &pageSlot{key: key}
		c.slots[key] = slot
	}
	if n := len(slot.revisions); n > 0 {
		slot.revisions[n-1].Superseded = true
	}
	entry := &Entry{
		Key:         key,
		BizID:       data.BizID,
		FilterKey:   data.FilterKey,
		Page:        data.Page,
		PageSize:    data.PageSize,
		Revision:    int64(len(slot.revisions) + 1),
		DataVersion: data.DataVersion,
		Payload:     data,
		CachedAt:    now,
		ExpiresAt:   now.Add(ttl),
	}
	slot.revisions = append(slot.revisions, entry)
	return cloneEntry(entry)
}

// Get returns a copy of the current (latest) revision for key, or nil.
// Expired and invalidated entries are still returned: callers implement
// stale-while-revalidate semantics and surface update hints.
func (c *PageCache) Get(key string) *Entry {
	c.mu.RLock()
	defer c.mu.RUnlock()
	slot := c.slots[key]
	if slot == nil || len(slot.revisions) == 0 {
		return nil
	}
	return cloneEntry(slot.revisions[len(slot.revisions)-1])
}

// RevisionAt returns the revision whose recorded data version equals
// version, or nil. Used to pin a back-navigation/checkpoint view.
func (c *PageCache) RevisionAt(key string, version int64) *Entry {
	c.mu.RLock()
	defer c.mu.RUnlock()
	slot := c.slots[key]
	if slot == nil {
		return nil
	}
	for _, entry := range slot.revisions {
		if entry.DataVersion == version {
			return cloneEntry(entry)
		}
	}
	return nil
}

// Revisions returns copies of all revisions for key, oldest first.
func (c *PageCache) Revisions(key string) []*Entry {
	c.mu.RLock()
	defer c.mu.RUnlock()
	slot := c.slots[key]
	if slot == nil {
		return nil
	}
	out := make([]*Entry, 0, len(slot.revisions))
	for _, entry := range slot.revisions {
		out = append(out, cloneEntry(entry))
	}
	return out
}

// MarkStale invalidates (marks stale) the current revision of every slot
// matched by sel. Only matched pages are touched; historical revisions are
// left untouched so cached back-navigation still works. It returns the
// keys of the current entries that were marked.
func (c *PageCache) MarkStaleKeys(sel Selector, reason string) []string {
	now := c.clock.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	keys := make([]string, 0)
	for _, slot := range c.slots {
		if !selectorMatches(slot, sel) {
			continue
		}
		current := slot.revisions[len(slot.revisions)-1]
		if current.Stale {
			continue
		}
		current.Stale = true
		current.StaleReason = reason
		ts := now
		current.InvalidatedAt = &ts
		keys = append(keys, current.Key)
	}
	return keys
}

// MarkStale is the count-returning wrapper around MarkStaleKeys.
func (c *PageCache) MarkStale(sel Selector, reason string) int {
	return len(c.MarkStaleKeys(sel, reason))
}

// Delete hard-removes every slot matched by sel and returns the number of
// slots removed.
func (c *PageCache) Delete(sel Selector) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	removed := 0
	for key, slot := range c.slots {
		if selectorMatches(slot, sel) {
			delete(c.slots, key)
			removed++
		}
	}
	return removed
}

// Clear removes all cached page slots and returns the number removed.
// Drafts live in a separate store and are never affected.
func (c *PageCache) Clear() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	removed := len(c.slots)
	c.slots = make(map[string]*pageSlot)
	return removed
}

// Len returns the number of page slots (keys) currently cached.
func (c *PageCache) Len() int {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return len(c.slots)
}

// List returns compact summaries of every current revision, sorted by key.
func (c *PageCache) List() []EntrySummary {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]EntrySummary, 0, len(c.slots))
	for _, slot := range c.slots {
		current := slot.revisions[len(slot.revisions)-1]
		out = append(out, EntrySummary{
			Key:           current.Key,
			BizID:         current.BizID,
			FilterKey:     current.FilterKey,
			Page:          current.Page,
			PageSize:      current.PageSize,
			Revision:      current.Revision,
			DataVersion:   current.DataVersion,
			CachedAt:      current.CachedAt,
			ExpiresAt:     current.ExpiresAt,
			Stale:         current.Stale,
			StaleReason:   current.StaleReason,
			Superseded:    current.Superseded,
			RevisionCount: len(slot.revisions),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out
}

func selectorMatches(slot *pageSlot, sel Selector) bool {
	current := slot.revisions[len(slot.revisions)-1]
	if string(sel.BizID) != "" && current.BizID != string(sel.BizID) {
		return false
	}
	if sel.FilterKey != "" && current.FilterKey != sel.FilterKey {
		return false
	}
	if len(sel.Pages) == 0 {
		return true
	}
	for _, ref := range sel.Pages {
		if ref.Page != current.Page {
			continue
		}
		if ref.FilterKey != "" && ref.FilterKey != current.FilterKey {
			continue
		}
		if ref.PageSize != 0 && ref.PageSize != current.PageSize {
			continue
		}
		return true
	}
	return false
}

func cloneEntry(in *Entry) *Entry {
	if in == nil {
		return nil
	}
	out := *in
	out.Payload.Records = append([]Record(nil), in.Payload.Records...)
	if in.InvalidatedAt != nil {
		ts := *in.InvalidatedAt
		out.InvalidatedAt = &ts
	}
	return &out
}
