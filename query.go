package offlineindex

import "sort"

// Query runs a read against one immutable snapshot. Records changed by
// concurrent writers land in newer snapshots and only affect the final
// results of later queries; this query's result set is fixed, contains
// each record at most once, and old versions are never written back.
func (idx *Index) Query(q string) ([]Record, error) {
	snap := idx.current.Load()
	if !snap.valid() {
		return nil, ErrIndexCorrupted
	}
	terms := tokenize(q)
	if len(terms) == 0 {
		return nil, nil
	}
	ids := append([]string(nil), snap.postings[terms[0]]...)
	for _, term := range terms[1:] {
		ids = intersect(ids, snap.postings[term])
	}
	out := make([]Record, 0, len(ids))
	for _, id := range ids {
		out = append(out, Record{ID: id, Body: snap.bodies[id]})
	}
	return out, nil
}

// intersect merges two sorted unique ID lists; output stays unique, so a
// record matching several terms still appears exactly once.
func intersect(a, b []string) []string {
	out := a[:0]
	i, j := 0, 0
	for i < len(a) && j < len(b) {
		switch {
		case a[i] == b[j]:
			out = append(out, a[i])
			i++
			j++
		case a[i] < b[j]:
			i++
		default:
			j++
		}
	}
	return out
}

// Rebuild reconstructs the index from the preserved raw records. On
// failure it restores the last good snapshot so the original query
// capability keeps working, and marks the gap: raw records that the
// restored index version does not cover.
func (idx *Index) Rebuild() error {
	idx.mu.Lock()
	defer idx.mu.Unlock()

	raw := idx.store.All() // preserve raw data first, then rebuild

	if idx.RebuildFailPoint != nil {
		if err := idx.RebuildFailPoint(); err != nil {
			restored := idx.latestValidLocked()
			idx.current.Store(restored) // restore original query capability
			idx.status = StatusOK
			idx.gaps = computeGaps(raw, restored)
			return err
		}
	}

	idx.version++
	snap := buildSnapshot(idx.version, raw)
	idx.current.Store(snap)
	idx.history = append(idx.history, snap)
	if len(idx.history) > 4 {
		idx.history = idx.history[len(idx.history)-4:]
	}
	idx.status = StatusOK
	idx.gaps = nil
	return nil
}

// computeGaps lists raw record IDs not covered by the restored snapshot,
// sorted for deterministic reconciliation.
func computeGaps(raw []Record, snap *snapshot) []string {
	var gaps []string
	for _, r := range raw {
		if _, ok := snap.bodies[r.ID]; !ok {
			gaps = append(gaps, r.ID)
		}
	}
	sort.Strings(gaps)
	return gaps
}
