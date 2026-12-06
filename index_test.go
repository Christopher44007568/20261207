package offlineindex

import (
	"errors"
	"fmt"
	"sync"
	"testing"
)

func TestAddUpdateDeleteStableIdentity(t *testing.T) {
	idx := NewIndex(NewStore())
	idx.Add("r1", "hello offline world")
	idx.Add("r2", "hello online world")

	recs, err := idx.Query("hello")
	if err != nil || len(recs) != 2 {
		t.Fatalf("after add: recs=%v err=%v", recs, err)
	}

	idx.Update("r1", "goodbye offline world") // same stable ID
	recs, _ = idx.Query("hello")
	if len(recs) != 1 || recs[0].ID != "r2" {
		t.Fatalf("after update: recs=%v", recs)
	}
	recs, _ = idx.Query("goodbye")
	if len(recs) != 1 || recs[0].ID != "r1" {
		t.Fatalf("updated body not indexed: recs=%v", recs)
	}

	idx.Delete("r1")
	recs, _ = idx.Query("goodbye")
	if len(recs) != 0 {
		t.Fatalf("after delete: recs=%v", recs)
	}
}

func TestQueryDuringMutationNoDuplicates(t *testing.T) {
	idx := NewIndex(NewStore())
	for i := 0; i < 100; i++ {
		idx.Add(fmt.Sprintf("r%03d", i), "common token payload")
	}

	var wg sync.WaitGroup
	stop := make(chan struct{})
	wg.Add(1)
	go func() {
		defer wg.Done()
		i := 100
		for {
			select {
			case <-stop:
				return
			default:
				id := fmt.Sprintf("r%03d", i%200)
				idx.Update(id, "common token payload")
				i++
			}
		}
	}()

	for q := 0; q < 200; q++ {
		recs, err := idx.Query("common token")
		if err != nil {
			t.Fatalf("query: %v", err)
		}
		seen := make(map[string]bool, len(recs))
		for _, r := range recs {
			if seen[r.ID] {
				t.Fatalf("duplicate result %q in one query", r.ID)
			}
			seen[r.ID] = true
		}
	}
	close(stop)
	wg.Wait()
}

func TestOldSnapshotNeverWrittenBack(t *testing.T) {
	store := NewStore()
	idx := NewIndex(store)
	idx.Add("r1", "alpha body")

	before, _ := idx.Query("alpha")
	idx.Update("r1", "omega body") // new version; old snapshot untouched
	after, _ := idx.Query("omega")

	if len(before) != 1 || before[0].Body != "alpha body" {
		t.Fatalf("old snapshot result changed: %+v", before)
	}
	if len(after) != 1 || after[0].Body != "omega body" {
		t.Fatalf("new snapshot missing update: %+v", after)
	}
	if _, v := idx.Status(); v != 2 {
		t.Fatalf("version = %d, want 2", v)
	}
}

func TestCorruptionPreservesRawRecordsThenRebuild(t *testing.T) {
	store := NewStore()
	idx := NewIndex(store)
	idx.Add("r1", "precious raw record")
	idx.Add("r2", "another raw record")

	idx.Corrupt("r1")
	if _, err := idx.Query("precious"); !errors.Is(err, ErrIndexCorrupted) {
		t.Fatalf("query on corrupted index: err=%v", err)
	}
	// Raw records are preserved before any rebuild happens.
	if got := store.Len(); got != 2 {
		t.Fatalf("raw records lost: store len = %d", got)
	}
	if r, ok := store.Get("r1"); !ok || r.Body != "precious raw record" {
		t.Fatalf("raw record damaged: %+v ok=%v", r, ok)
	}

	if err := idx.Rebuild(); err != nil {
		t.Fatalf("rebuild: %v", err)
	}
	recs, err := idx.Query("precious")
	if err != nil || len(recs) != 1 || recs[0].ID != "r1" {
		t.Fatalf("after rebuild: recs=%v err=%v", recs, err)
	}
	if st, _ := idx.Status(); st != StatusOK {
		t.Fatalf("status after rebuild = %s", st)
	}
}

func TestRebuildFailureRestoresQueryAndMarksGaps(t *testing.T) {
	idx := NewIndex(NewStore())
	idx.Add("r1", "stable record one")
	idx.Add("r2", "stable record two")

	// New records arrive after the last good snapshot.
	idx.Add("r3", "stable record three")
	idx.Corrupt("r1")

	boom := errors.New("disk full")
	idx.RebuildFailPoint = func() error { return boom }
	if err := idx.Rebuild(); !errors.Is(err, boom) {
		t.Fatalf("rebuild err = %v", err)
	}
	idx.RebuildFailPoint = nil

	// Original query capability is restored from the last good snapshot.
	recs, err := idx.Query("stable")
	if err != nil {
		t.Fatalf("query after failed rebuild: %v", err)
	}
	if len(recs) == 0 {
		t.Fatal("no query capability after failed rebuild")
	}
	// Gap marks raw records the restored version cannot serve.
	gaps := idx.Gaps()
	if len(gaps) != 1 || gaps[0] != "r3" {
		t.Fatalf("gaps = %v, want [r3]", gaps)
	}

	// A later successful rebuild closes the gap.
	if err := idx.Rebuild(); err != nil {
		t.Fatalf("second rebuild: %v", err)
	}
	if gaps := idx.Gaps(); len(gaps) != 0 {
		t.Fatalf("gaps after successful rebuild = %v", gaps)
	}
	recs, _ = idx.Query("stable")
	if len(recs) != 3 {
		t.Fatalf("after successful rebuild: %d records", len(recs))
	}
}
