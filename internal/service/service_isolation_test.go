package service

import (
	"path/filepath"
	"testing"

	"github.com/local/multitab-audit/internal/store"
)

func TestOfflineKeepsLastConfirmedAndReconnectChecksNewRecords(t *testing.T) {
	svc, _ := newTestService(t)
	batch := seedBatch(t, svc)
	w1, _ := registerTwoWindows(t, svc, batch.ID)
	classify(t, svc, w1, store.Classification{RecordID: "r1", Category: "bug"})

	if _, err := svc.MarkOffline(w1); err != nil {
		t.Fatalf("offline: %v", err)
	}

	// While offline, the last confirmed classification is still auditable.
	items, _ := svc.Audit(batch.ID, AuditFilter{})
	found := false
	for _, item := range items {
		if item.RecordID == "r1" {
			found = true
			if len(item.Choices) != 1 || item.Choices[0].Category != "bug" {
				t.Fatalf("offline window evidence must be retained: %+v", item.Choices)
			}
			if item.Choices[0].Online {
				t.Fatal("choice should report the window offline")
			}
		}
	}
	if !found {
		t.Fatal("r1 missing from audit while window offline")
	}

	// A new record arrives while the window is away.
	if _, err := svc.AddRecords(batch.ID, []RecordInput{{ID: "r4", Content: "crash on save", Category: "bug"}}); err != nil {
		t.Fatalf("add records: %v", err)
	}

	report, err := svc.Reconnect(w1)
	if err != nil {
		t.Fatalf("reconnect: %v", err)
	}
	if !report.Window.Online {
		t.Fatal("reconnect should mark window online")
	}
	wantNew := map[string]bool{"r2": true, "r3": true, "r4": true}
	if len(report.NewRecords) != len(wantNew) {
		t.Fatalf("expected %d pending records, got %+v", len(wantNew), report.NewRecords)
	}
	for _, rec := range report.NewRecords {
		if !wantNew[rec.ID] {
			t.Fatalf("unexpected new record %s", rec.ID)
		}
	}
}

func TestAdjudicationsDoNotLeakAcrossBatches(t *testing.T) {
	svc, _ := newTestService(t)
	batchA := seedBatch(t, svc)
	batchB, err := svc.CreateBatch(CreateBatchInput{
		Name:    "feedback-batch-b",
		Records: []RecordInput{{ID: "r1", Content: "other batch", Category: "question"}},
	})
	if err != nil {
		t.Fatalf("create batch b: %v", err)
	}
	w1, w2 := registerTwoWindows(t, svc, batchA.ID)
	classify(t, svc, w1, store.Classification{RecordID: "r1", Category: "bug"})
	classify(t, svc, w2, store.Classification{RecordID: "r1", Category: "praise"})
	if _, err := svc.Adjudicate(batchA.ID, AdjudicateInput{RecordID: "r1", Action: "accept", Source: w1}); err != nil {
		t.Fatalf("adjudicate a: %v", err)
	}

	itemsB, err := svc.Audit(batchB.ID, AuditFilter{})
	if err != nil {
		t.Fatalf("audit b: %v", err)
	}
	for _, item := range itemsB {
		if item.RecordID == "r1" && item.Adjudication != nil {
			t.Fatalf("batch A adjudication leaked into batch B: %+v", item)
		}
	}
	adjsB, _ := svc.ListAdjudications(batchB.ID)
	if len(adjsB) != 0 {
		t.Fatalf("batch B should have no adjudications, got %+v", adjsB)
	}
}

func TestCategoryFilterOnlyChangesVisibility(t *testing.T) {
	svc, _ := newTestService(t)
	batch := seedBatch(t, svc)
	w1, w2 := registerTwoWindows(t, svc, batch.ID)
	classify(t, svc, w1,
		store.Classification{RecordID: "r1", Category: "bug"},
		store.Classification{RecordID: "r2", Category: "praise"},
	)
	classify(t, svc, w2,
		store.Classification{RecordID: "r1", Category: "feature-request"},
		store.Classification{RecordID: "r2", Category: "praise"},
	)
	// Ruling exists on a record that will be hidden by the filter.
	if _, err := svc.Adjudicate(batch.ID, AdjudicateInput{RecordID: "r1", Action: "reject"}); err != nil {
		t.Fatalf("adjudicate: %v", err)
	}

	filtered, err := svc.Audit(batch.ID, AuditFilter{Category: "praise"})
	if err != nil {
		t.Fatalf("filtered audit: %v", err)
	}
	if len(filtered) != 1 || filtered[0].RecordID != "r2" {
		t.Fatalf("filter should show only r2, got %+v", filtered)
	}

	// Removing the filter restores the full disagreement and ruling; nothing
	// was auto-merged or accepted while hidden.
	full, _ := svc.Audit(batch.ID, AuditFilter{})
	if len(full) != 3 {
		t.Fatalf("full audit should contain all 3 records, got %d", len(full))
	}
	for _, item := range full {
		if item.RecordID == "r1" {
			if !item.Disagreement || item.Adjudication == nil || item.Adjudication.Action != "reject" {
				t.Fatalf("hidden item lost state: %+v", item)
			}
		}
	}
}

func TestStateSnapshotReplaysAfterRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	st, err := store.New(path)
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	svc := New(st)
	batch := seedBatch(t, svc)
	w1, w2 := registerTwoWindows(t, svc, batch.ID)
	classify(t, svc, w1, store.Classification{RecordID: "r1", Category: "bug"})
	classify(t, svc, w2, store.Classification{RecordID: "r1", Category: "praise"})

	reopened, err := store.New(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	svc2 := New(reopened)
	items, err := svc2.Audit(batch.ID, AuditFilter{})
	if err != nil {
		t.Fatalf("audit after restart: %v", err)
	}
	for _, item := range items {
		if item.RecordID == "r1" && (!item.Disagreement || len(item.Choices) != 2) {
			t.Fatalf("state did not replay correctly: %+v", item)
		}
	}
	// Re-sending after restart still replays instead of creating a version.
	_, replayed, err := svc2.Submit(w1, SubmissionInput{Classifications: []store.Classification{
		{RecordID: "r1", Category: "bug"},
	}})
	if err != nil {
		t.Fatalf("retry after restart: %v", err)
	}
	if !replayed {
		t.Fatal("submission retry after restart should replay")
	}
}
