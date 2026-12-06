package offlineindex

import (
	"errors"
	"hash/fnv"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
)

var ErrIndexCorrupted = errors.New("offlineindex: index corrupted, raw records preserved, rebuild required")

// snapshot is an immutable index version. Once published it is never
// mutated: updates build a new snapshot and swap the pointer, so an
// in-flight query always reads one consistent version and can never see
// a record twice, and no writer can write back into an old version.
type snapshot struct {
	version  uint64
	postings map[string][]string // term -> sorted unique record IDs
	bodies   map[string]string   // record ID -> body at this version
	checksum uint64
}

func buildSnapshot(version uint64, records []Record) *snapshot {
	s := &snapshot{
		version:  version,
		postings: make(map[string][]string),
		bodies:   make(map[string]string, len(records)),
	}
	for _, r := range records {
		s.bodies[r.ID] = r.Body
		for _, term := range tokenize(r.Body) {
			s.postings[term] = append(s.postings[term], r.ID)
		}
	}
	for term, ids := range s.postings {
		sort.Strings(ids)
		s.postings[term] = ids
	}
	s.checksum = s.computeChecksum()
	return s
}

func (s *snapshot) computeChecksum() uint64 {
	h := fnv.New64a()
	ids := make([]string, 0, len(s.bodies))
	for id := range s.bodies {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		h.Write([]byte(id))
		h.Write([]byte{0})
		h.Write([]byte(s.bodies[id]))
		h.Write([]byte{0xff})
	}
	return h.Sum64()
}

// valid reports whether the snapshot content still matches its checksum.
func (s *snapshot) valid() bool {
	return s.checksum == s.computeChecksum()
}

func tokenize(body string) []string {
	return strings.Fields(strings.ToLower(body))
}

// IndexStatus describes the health of the published index version.
type IndexStatus string

const (
	StatusOK        IndexStatus = "ok"
	StatusCorrupted IndexStatus = "corrupted"
)

// Index publishes immutable snapshots and coordinates rebuilds.
type Index struct {
	store *Store

	current atomic.Pointer[snapshot]

	mu      sync.Mutex // serializes writers and rebuild
	version uint64
	status  IndexStatus
	history []*snapshot // recent published versions, newest last
	gaps    []string    // record IDs missing from the served index after a failed rebuild

	// RebuildFailPoint, when non-nil, is invoked during Rebuild; returning
	// an error simulates a rebuild failure (used by tests and the backend's
	// exception-flow fallback data).
	RebuildFailPoint func() error
}

func NewIndex(store *Store) *Index {
	idx := &Index{store: store, status: StatusOK}
	snap := buildSnapshot(0, nil)
	idx.current.Store(snap)
	idx.history = []*snapshot{snap}
	return idx
}

// publish swaps in a new immutable snapshot built from the store.
// Callers must hold idx.mu.
func (idx *Index) publishLocked() {
	idx.version++
	snap := buildSnapshot(idx.version, idx.store.All())
	idx.current.Store(snap)
	idx.history = append(idx.history, snap)
	if len(idx.history) > 4 {
		idx.history = idx.history[len(idx.history)-4:]
	}
}

// latestValidLocked returns the newest published snapshot that still
// passes checksum validation, restoring the original query capability.
// Callers must hold idx.mu.
func (idx *Index) latestValidLocked() *snapshot {
	for i := len(idx.history) - 1; i >= 0; i-- {
		if idx.history[i].valid() {
			return idx.history[i]
		}
	}
	return buildSnapshot(0, nil)
}

// Add indexes a new record under its stable ID.
func (idx *Index) Add(id, body string) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	idx.store.Put(id, body)
	idx.publishLocked()
}

// Update re-indexes an existing record under its stable ID.
func (idx *Index) Update(id, body string) {
	idx.Add(id, body) // stable identity: update is a put under the same ID
}

// Delete removes a record from store and index by its stable ID.
func (idx *Index) Delete(id string) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	idx.store.Delete(id)
	idx.publishLocked()
}

// Corrupt damages the published snapshot in place (simulating on-disk
// corruption). Raw records in the Store are untouched and remain the
// source of truth for a later rebuild.
func (idx *Index) Corrupt(id string) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	snap := idx.current.Load()
	if body, ok := snap.bodies[id]; ok {
		snap.bodies[id] = body + "\x00corrupt"
	}
	idx.status = StatusCorrupted
}

// Status reports the index health and the currently served version.
func (idx *Index) Status() (IndexStatus, uint64) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	return idx.status, idx.current.Load().version
}

// Gaps returns the record IDs marked as missing after a failed rebuild.
func (idx *Index) Gaps() []string {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	return append([]string(nil), idx.gaps...)
}
