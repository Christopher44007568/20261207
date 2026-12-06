package merge

import "testing"

func recIDs(recs []Record) []string {
	ids := make([]string, len(recs))
	for i, r := range recs {
		ids[i] = r.ID
	}
	return ids
}

func TestLateBatchKeepsStableOrder(t *testing.T) {
	e := NewEngine()
	e.StartQuery("q1", 1)
	// Page 2 arrives before page 1.
	if err := e.SubmitBatch(Batch{BatchID: "b2", QueryID: "q1", QueryVersion: 1, Page: 2, Status: StatusOK,
		Records: []Record{{ID: "c", Source: "s1", Seq: 1}, {ID: "d", Source: "s1", Seq: 1}}}); err != nil {
		t.Fatal(err)
	}
	if err := e.SubmitBatch(Batch{BatchID: "b1", QueryID: "q1", QueryVersion: 1, Page: 1, Status: StatusOK,
		Records: []Record{{ID: "a", Source: "s1", Seq: 1}, {ID: "b", Source: "s1", Seq: 1}}}); err != nil {
		t.Fatal(err)
	}
	recs, err := e.Results()
	if err != nil {
		t.Fatal(err)
	}
	got := recIDs(recs)
	want := []string{"a", "b", "c", "d"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("order = %v, want %v", got, want)
		}
	}
}

func TestDedupByStableIDKeepsNewer(t *testing.T) {
	e := NewEngine()
	e.StartQuery("q1", 1)
	e.SubmitBatch(Batch{BatchID: "b1", QueryID: "q1", QueryVersion: 1, Page: 1, Status: StatusOK,
		Records: []Record{{ID: "a", Source: "s1", Payload: "old", Seq: 1}}})
	e.SubmitBatch(Batch{BatchID: "b2", QueryID: "q1", QueryVersion: 1, Page: 2, Status: StatusOK,
		Records: []Record{{ID: "a", Source: "s1", Payload: "new", Seq: 2}}})
	recs, _ := e.Results()
	if len(recs) != 1 {
		t.Fatalf("expected 1 record after dedup, got %d", len(recs))
	}
	if recs[0].Payload != "new" {
		t.Fatalf("newer record should win, got %q", recs[0].Payload)
	}
	// An older duplicate must not downgrade the merged record.
	e.SubmitBatch(Batch{BatchID: "b3", QueryID: "q1", QueryVersion: 1, Page: 3, Status: StatusOK,
		Records: []Record{{ID: "a", Source: "s1", Payload: "older", Seq: 1}}})
	recs, _ = e.Results()
	if recs[0].Payload != "new" {
		t.Fatalf("stale duplicate downgraded record: %q", recs[0].Payload)
	}
}

func TestStaleQueryAndVersionQuarantined(t *testing.T) {
	e := NewEngine()
	e.StartQuery("q1", 1)
	e.SubmitBatch(Batch{BatchID: "ok", QueryID: "q1", QueryVersion: 1, Page: 1, Status: StatusOK,
		Records: []Record{{ID: "a", Source: "s1", Seq: 1}}})
	// User changes the query: old batches must be invalidated.
	e.StartQuery("q2", 1)
	e.SubmitBatch(Batch{BatchID: "old-q", QueryID: "q1", QueryVersion: 1, Page: 2, Status: StatusOK,
		Records: []Record{{ID: "z", Source: "s1", Seq: 1}}})
	e.SubmitBatch(Batch{BatchID: "old-v", QueryID: "q2", QueryVersion: 0, Page: 2, Status: StatusOK,
		Records: []Record{{ID: "y", Source: "s1", Seq: 1}}})
	recs, _ := e.Results()
	if len(recs) != 0 {
		t.Fatalf("stale batches leaked into results: %v", recIDs(recs))
	}
	q := e.Quarantine()
	if len(q) != 2 {
		t.Fatalf("expected 2 quarantined batches, got %d", len(q))
	}
	if q[0].Reason != "stale query" || q[1].Reason != "stale query version" {
		t.Fatalf("unexpected quarantine reasons: %+v", q)
	}
}

func TestErrorBatchDoesNotReplaceSuccess(t *testing.T) {
	e := NewEngine()
	e.StartQuery("q1", 1)
	e.SubmitBatch(Batch{BatchID: "ok", QueryID: "q1", QueryVersion: 1, Page: 1, Status: StatusOK,
		Records: []Record{{ID: "a", Source: "s1", Payload: "good", Seq: 5}}})
	e.SubmitBatch(Batch{BatchID: "err", QueryID: "q1", QueryVersion: 1, Page: 1, Status: StatusError,
		Records: []Record{{ID: "a", Source: "s1", Payload: "broken", Seq: 9}}})
	recs, _ := e.Results()
	if len(recs) != 1 || recs[0].Payload != "good" {
		t.Fatalf("error batch replaced successful content: %+v", recs)
	}
}

func TestSingleScrollAnchor(t *testing.T) {
	e := NewEngine()
	e.StartQuery("q1", 1)
	if err := e.SetAnchor(Anchor{QueryID: "q1", RecordID: "a", Offset: 0}); err != nil {
		t.Fatal(err)
	}
	// Scrolling to a new position keeps only one anchor.
	if err := e.SetAnchor(Anchor{QueryID: "q1", RecordID: "k", Offset: 10}); err != nil {
		t.Fatal(err)
	}
	a := e.GetAnchor()
	if a == nil || a.RecordID != "k" || a.Offset != 10 {
		t.Fatalf("expected only the latest anchor, got %+v", a)
	}
	if err := e.SetAnchor(Anchor{QueryID: "other", RecordID: "x"}); err == nil {
		t.Fatal("anchor for inactive query should be rejected")
	}
}
