package merge

import "testing"

func TestCleanupKeepsInUseCache(t *testing.T) {
	e := NewEngine()
	e.StartQuery("q1", 1)
	e.CachePut("idle", "x")
	e.CachePut("busy", "y")
	if _, ok := e.CacheAcquire("busy"); !ok {
		t.Fatal("expected cache hit")
	}
	removed := e.Cleanup()
	if len(removed) != 1 || removed[0] != "idle" {
		t.Fatalf("cleanup removed %v, want [idle]", removed)
	}
	keys := e.CacheKeys()
	if len(keys) != 1 || keys[0] != "busy" {
		t.Fatalf("in-use cache was deleted, remaining: %v", keys)
	}
	// After release, cleanup may reclaim it.
	e.CacheRelease("busy")
	if removed := e.Cleanup(); len(removed) != 1 || removed[0] != "busy" {
		t.Fatalf("cleanup after release removed %v, want [busy]", removed)
	}
}

func TestRemoveSourceProtectsNewerPending(t *testing.T) {
	e := NewEngine()
	e.StartQuery("q1", 1)
	e.SubmitBatch(Batch{BatchID: "b1", QueryID: "q1", QueryVersion: 1, Page: 1, Status: StatusOK,
		Records: []Record{
			{ID: "a", Source: "s1", Payload: "merged-a", Seq: 1},
			{ID: "b", Source: "s1", Payload: "merged-b", Seq: 1},
			{ID: "c", Source: "s2", Payload: "merged-c", Seq: 1},
		}})
	// Newer, not-yet-merged content for record a from the same source.
	e.StagePending("s1", []Record{{ID: "a", Source: "s1", Payload: "pending-a", Seq: 7}})
	protected, err := e.RemoveSource("s1")
	if err != nil {
		t.Fatal(err)
	}
	recs, _ := e.Results()
	byID := map[string]Record{}
	for _, r := range recs {
		byID[r.ID] = r
	}
	if _, gone := byID["b"]; gone {
		t.Fatal("record b should fall back (removed) with no newer pending content")
	}
	if byID["a"].Payload != "pending-a" {
		t.Fatalf("newer unmerged content not protected: %+v", byID["a"])
	}
	if byID["c"].Payload != "merged-c" {
		t.Fatal("other sources must be untouched")
	}
	if len(protected) != 1 || protected[0].ID != "a" {
		t.Fatalf("protected = %+v, want only record a", protected)
	}
}

func TestCompareBatchSideBySideReasons(t *testing.T) {
	e := NewEngine()
	e.StartQuery("q1", 1)
	e.SubmitBatch(Batch{BatchID: "b1", QueryID: "q1", QueryVersion: 1, Page: 1, Status: StatusOK,
		Records: []Record{
			{ID: "same", Source: "s1", Payload: "p", Seq: 1},
			{ID: "diff", Source: "s1", Payload: "merged-payload", Seq: 3},
		}})
	items, err := e.CompareBatch([]Record{
		{ID: "same", Source: "s1", Payload: "p", Seq: 1},
		{ID: "diff", Source: "s1", Payload: "source-payload", Seq: 2},
		{ID: "missing", Source: "s1", Payload: "x", Seq: 1},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 3 {
		t.Fatalf("expected 3 compare items, got %d", len(items))
	}
	if !items[0].Consistent {
		t.Fatal("identical record should be consistent")
	}
	if items[1].Consistent {
		t.Fatal("diverging record should be inconsistent")
	}
	if items[1].MergedReason == "" || items[1].SourceReason == "" {
		t.Fatalf("both reasons must be shown side by side: %+v", items[1])
	}
	if items[2].Consistent || items[2].MergedReason != "missing in merged results" {
		t.Fatalf("missing record should report both sides: %+v", items[2])
	}
}
