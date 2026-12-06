package stage

import (
	"errors"
	"testing"
)

func TestModifyAfterSourceRemovalRecordsConflict(t *testing.T) {
	store := NewStore()
	rec := store.CreateRecord("fluid-type", "src-1", EntryPanel)

	if _, err := store.RemoveSource(rec.ID); err != nil {
		t.Fatal(err)
	}

	// Same entry still records evidence (source object is gone).
	updated, evidence, err := store.Modify(rec.ID, EntryPanel, map[string]any{"k": "v"})
	if err != nil {
		t.Fatal(err)
	}
	if evidence == nil || evidence.Reason != ReasonSourceRemovedSameEntry {
		t.Fatalf("expected same-entry conflict evidence, got %+v", evidence)
	}
	if evidence.PriorSnapshot == nil || evidence.PriorSnapshot.Status != StatusOpen {
		t.Fatal("conflict evidence must carry the prior state snapshot")
	}
	if !updated.Conflicted || updated.Payload["k"] != "v" {
		t.Fatal("the modification should still be applied and flag conflict")
	}

	// A different entry point records cross-entry evidence.
	_, cross, err := store.Modify(rec.ID, EntryAPI, map[string]any{"k": "v2"})
	if err != nil {
		t.Fatal(err)
	}
	if cross == nil || cross.Reason != ReasonSourceRemovedCrossEntry {
		t.Fatalf("expected cross-entry evidence, got %+v", cross)
	}
	if cross.PreviousEntry != EntryPanel {
		t.Fatalf("previous entry = %q, want panel", cross.PreviousEntry)
	}

	conflicts := store.Conflicts()
	if len(conflicts) != 2 {
		t.Fatalf("expected 2 conflict records, got %d", len(conflicts))
	}
}

func TestModifyWithoutRemovedSourceHasNoConflict(t *testing.T) {
	store := NewStore()
	rec := store.CreateRecord("fluid-type", "src-1", EntryPanel)
	updated, evidence, err := store.Modify(rec.ID, EntryAPI, map[string]any{"a": 1})
	if err != nil {
		t.Fatal(err)
	}
	if evidence != nil {
		t.Fatal("no conflict expected while source is still present")
	}
	if updated.Conflicted {
		t.Fatal("record must not be flagged conflicted")
	}
}

func TestEndedRecordCannotBeRewritten(t *testing.T) {
	store := NewStore()
	rec := store.CreateRecord("fluid-type", "src-1", EntryPanel)
	if _, err := store.End(rec.ID); err != nil {
		t.Fatal(err)
	}

	_, _, err := store.Modify(rec.ID, EntryPanel, map[string]any{"x": 1})
	if !errors.Is(err, ErrStageEnded) {
		t.Fatalf("expected ErrStageEnded, got %v", err)
	}
	current := store.List()[0]
	if current.Status != StatusEnded {
		t.Fatal("ended status must be preserved")
	}
	if current.Payload != nil {
		t.Fatal("ended record payload must not be rewritten")
	}
}

func TestBatchSkipsEndedRecordsButAppliesOpenOnes(t *testing.T) {
	store := NewStore()
	openRec := store.CreateRecord("fluid-type", "src-1", EntryPanel)
	endedRec := store.CreateRecord("fluid-type", "src-2", EntryPanel)
	if _, err := store.End(endedRec.ID); err != nil {
		t.Fatal(err)
	}

	results := store.BatchModify([]BatchItem{
		{RecordID: openRec.ID, Entry: EntryAPI, Payload: map[string]any{"ok": true}},
		{RecordID: endedRec.ID, Entry: EntryAPI, Payload: map[string]any{"ok": true}},
	})

	if len(results) != 2 {
		t.Fatalf("expected 2 results, got %d", len(results))
	}
	if !results[0].Applied || results[0].Reason != "" {
		t.Fatalf("open record should apply, got %+v", results[0])
	}
	if results[1].Applied || results[1].Reason != "STAGE_ENDED" {
		t.Fatalf("ended record must be blocked, got %+v", results[1])
	}

	ended := store.List()[1]
	if ended.Payload != nil || ended.Status != StatusEnded {
		t.Fatal("ended record state must remain untouched after batch")
	}
}

func TestUnknownRecordReturnsNotFound(t *testing.T) {
	store := NewStore()
	if _, err := store.End("missing"); !errors.Is(err, ErrRecordNotFound) {
		t.Fatalf("expected ErrRecordNotFound, got %v", err)
	}
}
