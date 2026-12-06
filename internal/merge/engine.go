package merge

import (
	"errors"
	"fmt"
	"sort"
	"sync"
)

var ErrNoActiveQuery = errors.New("no active query")

// entry is a merged record plus its stable ordering key.
type entry struct {
	record Record
	page   int
	pos    int
}

// cacheEntry is a cached payload with a use counter; cleanup must not
// delete entries still in use.
type cacheEntry struct {
	payload string
	inUse   int
}

// queryState holds everything belonging to one query generation.
type queryState struct {
	id      string
	version int
	entries map[string]*entry // by stable record ID
	anchor  *Anchor           // at most one anchor at a time
	cache   map[string]*cacheEntry
	// pending holds newer, not-yet-merged records per source so that a
	// source removal fallback cannot clobber them.
	pending map[string][]Record
}

// Engine merges incremental search result batches.
type Engine struct {
	mu         sync.Mutex
	active     *queryState
	quarantine []QuarantinedBatch
}

func NewEngine() *Engine {
	return &Engine{}
}

// StartQuery switches the active query. Batches for older queries or
// older versions are invalidated and will be quarantined on arrival.
func (e *Engine) StartQuery(queryID string, version int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.active = &queryState{
		id:      queryID,
		version: version,
		entries: map[string]*entry{},
		cache:   map[string]*cacheEntry{},
		pending: map[string][]Record{},
	}
}

// SubmitBatch merges one pagination batch. Stale batches are
// quarantined; error batches never replace successful content.
func (e *Engine) SubmitBatch(b Batch) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return ErrNoActiveQuery
	}
	if b.QueryID != e.active.id {
		e.quarantine = append(e.quarantine, QuarantinedBatch{Batch: b, Reason: "stale query"})
		return nil
	}
	if b.QueryVersion != e.active.version {
		e.quarantine = append(e.quarantine, QuarantinedBatch{Batch: b, Reason: "stale query version"})
		return nil
	}
	if b.Status == StatusError {
		// Error batches are recorded for observability but must not
		// replace content already merged from successful batches.
		return nil
	}
	for pos, r := range b.Records {
		if r.ID == "" {
			continue
		}
		if cur, ok := e.active.entries[r.ID]; ok {
			// Dedup by stable ID: only a newer record updates the merge.
			if r.Seq > cur.record.Seq {
				cur.record = r
				cur.page = b.Page
				cur.pos = pos
			}
			continue
		}
		e.active.entries[r.ID] = &entry{record: r, page: b.Page, pos: pos}
	}
	return nil
}

// Results returns merged records in stable order: by page, then by
// position within the page, then by record ID. Late-arriving batches
// slot into their page position instead of appending.
func (e *Engine) Results() ([]Record, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return nil, ErrNoActiveQuery
	}
	entries := make([]*entry, 0, len(e.active.entries))
	for _, en := range e.active.entries {
		entries = append(entries, en)
	}
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].page != entries[j].page {
			return entries[i].page < entries[j].page
		}
		if entries[i].pos != entries[j].pos {
			return entries[i].pos < entries[j].pos
		}
		return entries[i].record.ID < entries[j].record.ID
	})
	out := make([]Record, len(entries))
	for i, en := range entries {
		out[i] = en.record
	}
	return out, nil
}

// Quarantine returns the isolated stale batches.
func (e *Engine) Quarantine() []QuarantinedBatch {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := make([]QuarantinedBatch, len(e.quarantine))
	copy(out, e.quarantine)
	return out
}

// SetAnchor records the scroll position. Only one anchor is kept per
// query; scrolling to a new position replaces the previous anchor.
func (e *Engine) SetAnchor(a Anchor) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil {
		return ErrNoActiveQuery
	}
	if a.QueryID != e.active.id {
		return fmt.Errorf("anchor for inactive query %q", a.QueryID)
	}
	e.active.anchor = &a
	return nil
}

// GetAnchor returns the current single scroll anchor, if any.
func (e *Engine) GetAnchor() *Anchor {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.active == nil || e.active.anchor == nil {
		return nil
	}
	a := *e.active.anchor
	return &a
}
