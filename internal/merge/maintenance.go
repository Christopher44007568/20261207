package merge

import "fmt"

// CachePut stores a payload in the query cache.
func (e *Engine) CachePut(key, payload string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return ErrNoActiveQuery
	}
	e.active.cache[key] = &cacheEntry{payload: payload}
	return nil
}

// CacheAcquire marks a cache entry as in use and returns its payload.
func (e *Engine) CacheAcquire(key string) (string, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return "", false
	}
	ce, ok := e.active.cache[key]
	if !ok {
		return "", false
	}
	ce.inUse++
	return ce.payload, true
}

// CacheRelease drops one use of a cache entry.
func (e *Engine) CacheRelease(key string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return
	}
	if ce, ok := e.active.cache[key]; ok && ce.inUse > 0 {
		ce.inUse--
	}
}

// Cleanup deletes cache entries that are no longer in use. Entries
// still in use are kept.
func (e *Engine) Cleanup() (removed []string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return nil
	}
	for key, ce := range e.active.cache {
		if ce.inUse == 0 {
			delete(e.active.cache, key)
			removed = append(removed, key)
		}
	}
	return removed
}

// CacheKeys lists remaining cache keys (for tests and debugging).
func (e *Engine) CacheKeys() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return nil
	}
	keys := make([]string, 0, len(e.active.cache))
	for k := range e.active.cache {
		keys = append(keys, k)
	}
	return keys
}

// StagePending registers newer, not-yet-merged records for a source.
func (e *Engine) StagePending(source string, records []Record) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return ErrNoActiveQuery
	}
	e.active.pending[source] = append(e.active.pending[source], records...)
	return nil
}

// RemoveSource removes a source object and falls back to merged
// content from other sources. Newer pending (unmerged) records of the
// removed source are protected and survive the fallback.
func (e *Engine) RemoveSource(source string) (protected []Record, err error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return nil, ErrNoActiveQuery
	}
	for id, en := range e.active.entries {
		if en.record.Source != source {
			continue
		}
		// Protect newer unmerged content: if a pending record for the
		// same stable ID is newer than the merged one, keep it instead
		// of dropping the record during fallback.
		if newer := newestPending(e.active.pending[source], id, en.record.Seq); newer != nil {
			en.record = *newer
			protected = append(protected, *newer)
			continue
		}
		delete(e.active.entries, id)
	}
	// Pending records with no merged counterpart stay staged for the
	// next merge cycle; they are reported as protected.
	for _, r := range e.active.pending[source] {
		if _, merged := e.active.entries[r.ID]; !merged {
			protected = append(protected, r)
		}
	}
	return protected, nil
}

func newestPending(pending []Record, id string, seq int64) *Record {
	var best *Record
	for i := range pending {
		r := &pending[i]
		if r.ID != id || r.Seq <= seq {
			continue
		}
		if best == nil || r.Seq > best.Seq {
			best = r
		}
	}
	return best
}

// CompareBatch processes multiple records against an external source
// view. When the merged result and the source view disagree, both
// reasons are reported side by side.
func (e *Engine) CompareBatch(sourceView []Record) ([]CompareItem, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return nil, ErrNoActiveQuery
	}
	items := make([]CompareItem, 0, len(sourceView))
	for _, sv := range sourceView {
		item := CompareItem{RecordID: sv.ID}
		en, ok := e.active.entries[sv.ID]
		switch {
		case !ok:
			item.Consistent = false
			item.MergedReason = "missing in merged results"
			item.SourceReason = fmt.Sprintf("present in source view (seq %d)", sv.Seq)
		case en.record.Payload != sv.Payload || en.record.Seq != sv.Seq:
			item.Consistent = false
			item.MergedReason = fmt.Sprintf("merged has seq %d payload %q", en.record.Seq, en.record.Payload)
			item.SourceReason = fmt.Sprintf("source has seq %d payload %q", sv.Seq, sv.Payload)
		default:
			item.Consistent = true
			item.MergedReason = "match"
			item.SourceReason = "match"
		}
		items = append(items, item)
	}
	return items, nil
}
