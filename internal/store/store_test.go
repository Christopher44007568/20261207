package store

import (
	"errors"
	"testing"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	return New()
}

func TestFilterChangeKeepsExistingOperation(t *testing.T) {
	st := newTestStore(t)
	first := st.CreateTask(Filter{ObjectID: "doc-1", Condition: "all"})
	second := st.CreateTask(Filter{ObjectID: "doc-2", Condition: "unread"})

	if first.ID == second.ID {
		t.Fatalf("filter update must create a new task, reused id %q", first.ID)
	}
	got, err := st.GetTask(first.ID)
	if err != nil {
		t.Fatalf("original operation must keep running: %v", err)
	}
	if got.Status != StatusRunning {
		t.Fatalf("existing task status = %q, want running", got.Status)
	}
	if history := st.ListHistory(); len(history) != 2 {
		t.Fatalf("want 2 tracked operations, got %d", len(history))
	}
}

func TestStableSnapshotAndEpochInvalidation(t *testing.T) {
	st := newTestStore(t)
	task := st.CreateTask(Filter{ObjectID: "doc-1"})

	snap := Snapshot{Epoch: task.ActiveEpoch, Paragraphs: []Paragraph{{ParagraphID: "p1", Ratio: 0.4}}}
	if _, err := st.AddSnapshot(task.ID, snap); err != nil {
		t.Fatalf("current epoch snapshot rejected: %v", err)
	}

	newEpoch, err := st.BumpEpoch(task.ID)
	if err != nil || newEpoch != task.ActiveEpoch+1 {
		t.Fatalf("bump epoch = %d, err=%v", newEpoch, err)
	}

	if _, err := st.AddSnapshot(task.ID, snap); !errors.Is(err, ErrEpochRejected) {
		t.Fatalf("stale visible set must be rejected, got err=%v", err)
	}

	future := Snapshot{Epoch: newEpoch + 5}
	if _, err := st.AddSnapshot(task.ID, future); !errors.Is(err, ErrEpochFuture) {
		t.Fatalf("future epoch must be rejected, got err=%v", err)
	}

	stable := Snapshot{Epoch: newEpoch, Paragraphs: []Paragraph{{ParagraphID: "p2", Ratio: 0.8}}}
	updated, err := st.AddSnapshot(task.ID, stable)
	if err != nil {
		t.Fatalf("new stable set rejected: %v", err)
	}
	if len(updated.Snapshots) != 2 {
		t.Fatalf("want 2 accepted snapshots, got %d", len(updated.Snapshots))
	}
}

func TestCompletedHistoryIsReadOnly(t *testing.T) {
	st := newTestStore(t)
	task := st.CreateTask(Filter{ObjectID: "doc-1"})
	if _, err := st.CompleteTask(task.ID); err != nil {
		t.Fatalf("complete: %v", err)
	}

	if _, err := st.AddSnapshot(task.ID, Snapshot{Epoch: task.ActiveEpoch}); !errors.Is(err, ErrHistoryLocked) {
		t.Fatalf("snapshot after completion err=%v, want ErrHistoryLocked", err)
	}
	if _, err := st.BumpEpoch(task.ID); !errors.Is(err, ErrHistoryLocked) {
		t.Fatalf("epoch bump after completion err=%v, want ErrHistoryLocked", err)
	}
	if _, err := st.SaveDraft(Draft{TaskID: task.ID, Body: "x"}); !errors.Is(err, ErrHistoryLocked) {
		t.Fatalf("draft after completion err=%v, want ErrHistoryLocked", err)
	}

	got, err := st.GetTask(task.ID)
	if err != nil || got.Status != StatusCompleted || got.CompletedAt == nil {
		t.Fatalf("completed task not retrievable as read-only history: %+v err=%v", got, err)
	}
}

func TestDraftRecoversWithOriginalTask(t *testing.T) {
	st := newTestStore(t)
	task := st.CreateTask(Filter{ObjectID: "doc-7", Condition: "starred"})
	draft := Draft{TaskID: task.ID, Epoch: task.ActiveEpoch, Body: "half-written note", Filter: task.Filter}
	if _, err := st.SaveDraft(draft); err != nil {
		t.Fatalf("save draft: %v", err)
	}

	recoveredTask, recovered, err := st.RecoverDraft(task.ID)
	if err != nil {
		t.Fatalf("recover draft: %v", err)
	}
	if recovered.TaskID != task.ID || recovered.Body != draft.Body {
		t.Fatalf("draft not restored with original task: %+v", recovered)
	}
	if recoveredTask.Filter.ObjectID != "doc-7" {
		t.Fatalf("recovered task filter mismatch: %+v", recoveredTask.Filter)
	}

	other := st.CreateTask(Filter{ObjectID: "doc-8"})
	if _, _, err := st.RecoverDraft(other.ID); err != nil {
		t.Fatalf("task without draft should not error: %v", err)
	}

	if err := st.DeleteDraft(task.ID); err != nil {
		t.Fatalf("delete draft: %v", err)
	}
	if _, d, err := st.RecoverDraft(task.ID); err != nil || d.Body != "" {
		t.Fatalf("draft should be gone, got %+v err=%v", d, err)
	}
}
