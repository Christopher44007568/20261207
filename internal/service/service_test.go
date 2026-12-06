package service

import (
	"errors"
	"testing"
	"time"

	"github.com/local/multitab-audit/internal/store"
)

func newTestService(t *testing.T) (*Service, *store.Store) {
	t.Helper()
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	clock := func() time.Time { return time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC) }
	return New(st).WithClock(clock), st
}

func seedBatch(t *testing.T, svc *Service) *store.Batch {
	t.Helper()
	batch, err := svc.CreateBatch(CreateBatchInput{
		Name: "feedback-batch-a",
		Records: []RecordInput{
			{ID: "r1", Content: "login broken", Category: "bug"},
			{ID: "r2", Content: "nice feature", Category: "praise"},
			{ID: "r3", Content: "slow export", Category: "bug"},
		},
	})
	if err != nil {
		t.Fatalf("create batch: %v", err)
	}
	return batch
}

func registerTwoWindows(t *testing.T, svc *Service, batchID string) (string, string) {
	t.Helper()
	w1, err := svc.RegisterWindow(RegisterWindowInput{BatchID: batchID, Name: "tab-1"})
	if err != nil {
		t.Fatalf("register w1: %v", err)
	}
	w2, err := svc.RegisterWindow(RegisterWindowInput{BatchID: batchID, Name: "tab-2"})
	if err != nil {
		t.Fatalf("register w2: %v", err)
	}
	return w1.ID, w2.ID
}

func classify(t *testing.T, svc *Service, windowID string, items ...store.Classification) *store.Submission {
	t.Helper()
	sub, _, err := svc.Submit(windowID, SubmissionInput{Classifications: items})
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	return sub
}

func TestAuditShowsBothChoicesAndDisagreement(t *testing.T) {
	svc, _ := newTestService(t)
	batch := seedBatch(t, svc)
	w1, w2 := registerTwoWindows(t, svc, batch.ID)

	classify(t, svc, w1,
		store.Classification{RecordID: "r1", Category: "bug", Evidence: "e1-a"},
		store.Classification{RecordID: "r2", Category: "praise", Evidence: "e2-a"},
	)
	classify(t, svc, w2,
		store.Classification{RecordID: "r1", Category: "feature-request", Evidence: "e1-b"},
		store.Classification{RecordID: "r2", Category: "praise", Evidence: "e2-b"},
	)

	items, err := svc.Audit(batch.ID, AuditFilter{})
	if err != nil {
		t.Fatalf("audit: %v", err)
	}
	byID := map[string]AuditItem{}
	for _, item := range items {
		byID[item.RecordID] = item
	}
	r1 := byID["r1"]
	if !r1.Disagreement || len(r1.Choices) != 2 {
		t.Fatalf("expected disagreement with two choices, got %+v", r1)
	}
	r2 := byID["r2"]
	if r2.Disagreement {
		t.Fatalf("r2 should agree: %+v", r2)
	}
	r3 := byID["r3"]
	if !r3.Pending || len(r3.Choices) != 0 {
		t.Fatalf("r3 should be pending/unprocessed: %+v", r3)
	}

	// Adjudicate one side; the other window's raw evidence must remain visible.
	if _, err := svc.Adjudicate(batch.ID, AdjudicateInput{
		RecordID: "r1", Action: "accept", Source: w1, Reason: "reproducible",
	}); err != nil {
		t.Fatalf("adjudicate: %v", err)
	}
	items, _ = svc.Audit(batch.ID, AuditFilter{})
	for _, item := range items {
		if item.RecordID != "r1" {
			continue
		}
		if item.Adjudication == nil || item.Adjudication.Action != "accept" {
			t.Fatalf("missing adjudication: %+v", item)
		}
		if len(item.Choices) != 2 {
			t.Fatalf("evidence must be retained after adjudication: %+v", item.Choices)
		}
	}
}

func TestRestoreOriginalBringsBackDisagreement(t *testing.T) {
	svc, _ := newTestService(t)
	batch := seedBatch(t, svc)
	w1, w2 := registerTwoWindows(t, svc, batch.ID)
	classify(t, svc, w1, store.Classification{RecordID: "r1", Category: "bug"})
	classify(t, svc, w2, store.Classification{RecordID: "r1", Category: "feature-request"})

	if _, err := svc.Adjudicate(batch.ID, AdjudicateInput{RecordID: "r1", Action: "reject"}); err != nil {
		t.Fatalf("adjudicate: %v", err)
	}
	adj, err := svc.RestoreOriginal(batch.ID, "r1", "user changed mind")
	if err != nil {
		t.Fatalf("restore: %v", err)
	}
	if adj.Action != "restore" || adj.Category != "bug" {
		t.Fatalf("restore should reset to base category bug, got %+v", adj)
	}
	items, _ := svc.Audit(batch.ID, AuditFilter{})
	for _, item := range items {
		if item.RecordID == "r1" && !item.Disagreement {
			t.Fatalf("original disagreement must resurface after restore: %+v", item)
		}
	}
}

func TestSubmissionRetryReplaysSameVersion(t *testing.T) {
	svc, _ := newTestService(t)
	batch := seedBatch(t, svc)
	w1, _ := registerTwoWindows(t, svc, batch.ID)
	payload := []store.Classification{{RecordID: "r1", Category: "bug", Evidence: "first"}}

	first := classify(t, svc, w1, payload...)
	second, replayed, err := svc.Submit(w1, SubmissionInput{Classifications: payload})
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	if !replayed || first.Version != second.Version || second.Version != 1 {
		t.Fatalf("retry must replay version 1, got replayed=%v version=%d", replayed, second.Version)
	}

	next := classify(t, svc, w1, store.Classification{RecordID: "r1", Category: "bug", Evidence: "second"})
	if next.Version != 2 {
		t.Fatalf("new payload should create version 2, got %d", next.Version)
	}
}

func TestThirdWindowCannotSilentlyOverwriteMerge(t *testing.T) {
	svc, _ := newTestService(t)
	batch := seedBatch(t, svc)
	w1, w2 := registerTwoWindows(t, svc, batch.ID)
	classify(t, svc, w1, store.Classification{RecordID: "r1", Category: "bug"})
	classify(t, svc, w2, store.Classification{RecordID: "r1", Category: "bug"})

	draft, err := svc.CreateMerge(batch.ID, CreateMergeInput{})
	if err != nil {
		t.Fatalf("create merge: %v", err)
	}

	w3, err := svc.RegisterWindow(RegisterWindowInput{BatchID: batch.ID, Name: "tab-3"})
	if err != nil {
		t.Fatalf("register w3: %v", err)
	}
	classify(t, svc, w3.ID,
		store.Classification{RecordID: "r1", Category: "feature-request"},
		store.Classification{RecordID: "r2", Category: "praise"},
	)

	// The draft still shows the original two-window evidence, untouched.
	stored, err := svc.GetMerge(draft.ID)
	if err != nil {
		t.Fatalf("get merge: %v", err)
	}
	if stored.Choices["r1"].Category != "bug" {
		t.Fatalf("late submission must not overwrite draft: %+v", stored.Choices["r1"])
	}
	if _, err := svc.CommitMerge(draft.ID); !errors.Is(err, ErrMergeStale) {
		t.Fatalf("expected ErrMergeStale, got %v", err)
	}
	window, _ := svc.mustWindow(w3.ID)
	if len(window.StaleNotices) == 0 {
		t.Fatal("third window should carry a stale-merge notice")
	}

	// Cancelling keeps every window's evidence and the unprocessed item r3.
	if _, err := svc.CancelMerge(draft.ID); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	items, _ := svc.Audit(batch.ID, AuditFilter{})
	for _, item := range items {
		switch item.RecordID {
		case "r1":
			if len(item.Choices) != 3 {
				t.Fatalf("all three window choices must survive cancel: %+v", item.Choices)
			}
		case "r3":
			if !item.Pending {
				t.Fatalf("unprocessed item must remain pending: %+v", item)
			}
		}
	}
}

func TestMergeCommitAllowsOriginalConflictButBlocksLateReclassification(t *testing.T) {
	svc, _ := newTestService(t)
	batch := seedBatch(t, svc)
	w1, w2 := registerTwoWindows(t, svc, batch.ID)
	classify(t, svc, w1, store.Classification{RecordID: "r1", Category: "bug"})
	classify(t, svc, w2, store.Classification{RecordID: "r1", Category: "feature"})

	// A draft containing a genuine disagreement is still committable; the
	// user explicitly adjudicates the conflict first.
	draft, err := svc.CreateMerge(batch.ID, CreateMergeInput{})
	if err != nil {
		t.Fatalf("create merge: %v", err)
	}
	if len(draft.Conflicts) != 1 {
		t.Fatalf("expected one captured conflict, got %+v", draft.Conflicts)
	}
	if _, err := svc.Adjudicate(batch.ID, AdjudicateInput{RecordID: "r1", Action: "accept", Source: w1}); err != nil {
		t.Fatalf("adjudicate: %v", err)
	}

	// One of the original windows changes its mind after the draft.
	classify(t, svc, w2, store.Classification{RecordID: "r1", Category: "praise"})
	if _, err := svc.CommitMerge(draft.ID); !errors.Is(err, ErrMergeStale) {
		t.Fatalf("late reclassification must block commit, got %v", err)
	}

	// Cancel and rebuild: with no post-draft submissions the new draft commits.
	if _, err := svc.CancelMerge(draft.ID); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	fresh, err := svc.CreateMerge(batch.ID, CreateMergeInput{})
	if err != nil {
		t.Fatalf("rebuild merge: %v", err)
	}
	committed, err := svc.CommitMerge(fresh.ID)
	if err != nil {
		t.Fatalf("commit rebuilt merge: %v", err)
	}
	if !committed.Committed {
		t.Fatal("rebuilt merge should commit")
	}

	// Committing twice replays the same result instead of erroring.
	again, err := svc.CommitMerge(fresh.ID)
	if err != nil || !again.Committed {
		t.Fatalf("commit retry must replay, got %v %+v", err, again)
	}
}
