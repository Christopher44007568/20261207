package queue_test

import (
	"context"
	"testing"

	"offlinequeue/internal/backend"
	"offlinequeue/internal/domain"
	"offlinequeue/internal/mockbackend"
	"offlinequeue/internal/queue"
)

func TestDependencyOrderPauseGroupDoesNotAffectOtherBranch(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	env.add(queue.AddOperationInput{ID: "a-create", GroupID: "g-a", GroupName: "A", RecordID: "rec-a", Kind: domain.KindCreate})
	env.add(queue.AddOperationInput{ID: "a-edit", GroupID: "g-a", RecordID: "rec-a", Kind: domain.KindUpdate, BaseVersion: 1, Dependencies: []string{"a-create"}})
	env.add(queue.AddOperationInput{ID: "a-delete", GroupID: "g-a", RecordID: "rec-a", Kind: domain.KindDelete, BaseVersion: 2, Dependencies: []string{"a-edit"}})
	env.add(queue.AddOperationInput{ID: "b-create", GroupID: "g-b", GroupName: "B", RecordID: "rec-b", Kind: domain.KindCreate})

	if _, err := env.eng.Pause(queue.ControlSelector{GroupIDs: []string{"g-a"}}); err != nil {
		t.Fatal(err)
	}
	summary, err := env.eng.Run(ctx, queue.ReplayOptions{RetryFailed: true})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Processed != 1 || len(summary.RunOrder) != 1 || summary.RunOrder[0] != "b-create" {
		t.Fatalf("paused group must be skipped while B runs: %+v", summary)
	}
	if got := env.operation("a-create"); got.Status != string(domain.StatusPaused) {
		t.Fatalf("A create status=%s", got.Status)
	}
	if got := env.operation("b-create"); got.Status != string(domain.StatusSucceeded) || got.ReceiptVersion != 1 {
		t.Fatalf("B should succeed: %+v", got)
	}
	if _, err := env.mock.GetRecord(ctx, "rec-a"); err == nil {
		t.Fatal("paused branch A must not call backend")
	}

	if _, err := env.eng.Resume(queue.ControlSelector{GroupIDs: []string{"g-a"}}); err != nil {
		t.Fatal(err)
	}
	summary, err = env.eng.Run(ctx, queue.ReplayOptions{RetryFailed: true})
	if err != nil {
		t.Fatal(err)
	}
	wantOrder := []string{"a-create", "a-edit", "a-delete"}
	if len(summary.RunOrder) != len(wantOrder) {
		t.Fatalf("A replay order=%v want %v", summary.RunOrder, wantOrder)
	}
	for i, id := range wantOrder {
		if summary.RunOrder[i] != id {
			t.Fatalf("order=%v want %v", summary.RunOrder, wantOrder)
		}
	}
	for _, id := range wantOrder {
		if got := env.operation(id); got.Status != string(domain.StatusSucceeded) {
			t.Fatalf("%s status=%s", id, got.Status)
		}
	}
	recA, err := env.mock.GetRecord(ctx, "rec-a")
	if err != nil || !recA.Deleted || recA.Version != 3 {
		t.Fatalf("rec-a final=%+v err=%v", recA, err)
	}
	recB, err := env.mock.GetRecord(ctx, "rec-b")
	if err != nil || recB.Version != 1 {
		t.Fatalf("rec-b should remain untouched by A: %+v err=%v", recB, err)
	}
}

func TestDiscardGroupIsolation(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	env.add(queue.AddOperationInput{ID: "c-create", GroupID: "g-c", RecordID: "rec-c", Kind: domain.KindCreate})
	env.add(queue.AddOperationInput{ID: "d-create", GroupID: "g-d", RecordID: "rec-d", Kind: domain.KindCreate})

	if _, err := env.eng.Discard(queue.ControlSelector{GroupIDs: []string{"g-c"}}); err != nil {
		t.Fatal(err)
	}
	summary, err := env.eng.Run(ctx, queue.ReplayOptions{RetryFailed: true})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Processed != 1 || summary.RunOrder[0] != "d-create" {
		t.Fatalf("only non-discarded branch should run: %+v", summary)
	}
	if got := env.operation("c-create"); got.Status != string(domain.StatusDiscarded) {
		t.Fatalf("c status=%s", got.Status)
	}
	if got := env.operation("d-create"); got.Status != string(domain.StatusSucceeded) {
		t.Fatalf("d status=%s", got.Status)
	}
	if _, err := env.mock.GetRecord(ctx, "rec-c"); err == nil {
		t.Fatal("discarded group must not reach mock")
	}
	if _, err := env.mock.GetRecord(ctx, "rec-d"); err != nil {
		t.Fatalf("independent branch should persist: %v", err)
	}
}

func TestDeletePrecedesStaleTrailingEditAndRestores(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	env.add(queue.AddOperationInput{ID: "d-create", GroupID: "g-life", RecordID: "rec-life", Kind: domain.KindCreate})
	env.add(queue.AddOperationInput{ID: "d-edit", GroupID: "g-life", RecordID: "rec-life", Kind: domain.KindUpdate, BaseVersion: 1, Dependencies: []string{"d-create"}})
	env.add(queue.AddOperationInput{ID: "d-delete", GroupID: "g-life", RecordID: "rec-life", Kind: domain.KindDelete, BaseVersion: 2, Dependencies: []string{"d-edit"}})
	env.add(queue.AddOperationInput{ID: "d-stale-edit", GroupID: "g-life", RecordID: "rec-life", Kind: domain.KindUpdate, BaseVersion: 2, Dependencies: []string{"d-delete"}})

	summary, err := env.eng.Run(ctx, queue.ReplayOptions{RetryFailed: true})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"d-create", "d-edit", "d-delete"}
	if len(summary.RunOrder) != 3 || !equalStrings(summary.RunOrder, want) {
		t.Fatalf("run order=%v want %v", summary.RunOrder, want)
	}
	stale := env.operation("d-stale-edit")
	if stale.Status != string(domain.StatusStale) || stale.LastErrorCode != "stale_after_delete" {
		t.Fatalf("trailing edit should be stale: %+v", stale)
	}
	rec, err := env.mock.GetRecord(ctx, "rec-life")
	if err != nil || !rec.Deleted || rec.Version != 3 {
		t.Fatalf("record=%+v err=%v", rec, err)
	}

	restarted := env.restart()
	restored := restarted.Snapshot()
	byID := make(map[string]*domain.Operation)
	for _, op := range restored.Operations {
		byID[op.ID] = op
	}
	if byID["d-stale-edit"].Status != domain.StatusStale || byID["d-stale-edit"].LastError == nil {
		t.Fatal("stale reason must survive refresh")
	}
	if restored.Checkpoint.Cursors["g-life"].OperationID != "d-delete" ||
		restored.Checkpoint.Cursors["g-life"].Version != 3 {
		t.Fatalf("checkpoint not restored: %+v", restored.Checkpoint.Cursors["g-life"])
	}
	summary, err = restarted.Run(ctx, queue.ReplayOptions{RetryFailed: false})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Processed != 0 {
		t.Fatalf("restart replay must not repeat terminal operations: %+v", summary)
	}

	// Identity replay against the mock returns the first receipt and no new version.
	receipt, err := env.mock.Apply(ctx, backend.Request{
		OperationID: "d-create", RecordID: "rec-life", Kind: domain.KindCreate,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !receipt.Duplicate || receipt.Version != 1 {
		t.Fatalf("identity replay should be duplicate of original receipt: %+v", receipt)
	}
}

func TestDemoNarrativeTimeoutConflictCheckpointAndRebase(t *testing.T) {
	env := newTestEnv(t)
	mockbackend.SeedDemoData(env.mock)
	if err := queue.SeedDemo(env.eng); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	summary, err := env.eng.Run(ctx, queue.ReplayOptions{RetryFailed: true, EntryID: "test-entry"})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Processed != 8 || summary.Succeeded != 7 || summary.Failed != 1 {
		t.Fatalf("unexpected first summary: %+v", summary)
	}
	if summary.Stale != 1 || summary.Paused != 1 || summary.Remaining != 1 || !summary.Persisted {
		t.Fatalf("queue final state wrong: %+v", summary)
	}
	timeoutOp := env.operation(queue.DemoTimeoutEdit)
	if timeoutOp.Status != string(domain.StatusSucceeded) || timeoutOp.Attempts != 2 || timeoutOp.ReceiptVersion != 4 {
		t.Fatalf("timeout operation should retry once and succeed: %+v", timeoutOp)
	}
	invoice := env.operation(queue.DemoStaleVersionEdit)
	if invoice.Status != string(domain.StatusFailed) || invoice.LastErrorCode != "version_conflict" || invoice.CurrentVersion != 3 {
		t.Fatalf("version failure should be persisted: %+v", invoice)
	}
	deleteOp := env.operation(queue.DemoDeleteCustomer)
	if deleteOp.Status != string(domain.StatusSucceeded) || deleteOp.ReceiptVersion != 5 {
		t.Fatalf("delete should confirm v5: %+v", deleteOp)
	}
	attempts := env.mock.SnapshotState()["attempts"].(map[string]int)
	if attempts[queue.DemoTimeoutEdit] != 2 {
		t.Fatalf("timeout attempts=%v", attempts)
	}

	restarted := env.restart()
	restored := restarted.Snapshot()
	byID := make(map[string]*domain.Operation)
	for _, op := range restored.Operations {
		byID[op.ID] = op
	}
	if byID[queue.DemoStaleVersionEdit].LastError == nil ||
		byID[queue.DemoStaleVersionEdit].LastError.Code != "version_conflict" {
		t.Fatal("failure reason must recover after restart")
	}
	cursor := restored.Checkpoint.Cursors[queue.DemoGroupCustomer]
	if cursor.OperationID != queue.DemoDeleteCustomer || cursor.Version != 5 {
		t.Fatalf("last confirmed branch position not restored: %+v", cursor)
	}

	if _, err := restarted.RebaseOperation(ctx, queue.DemoStaleVersionEdit, nil); err != nil {
		t.Fatal(err)
	}
	summary, err = restarted.Run(ctx, queue.ReplayOptions{RetryFailed: true})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Processed != 1 || summary.Succeeded != 1 || summary.Remaining != 0 || !summary.Settled {
		t.Fatalf("rebased invoice should replay successfully: %+v", summary)
	}
	invoiceAfter := env.operation(queue.DemoStaleVersionEdit)
	if invoiceAfter.Status != string(domain.StatusSucceeded) || invoiceAfter.ReceiptVersion != 4 {
		t.Fatalf("invoice after rebase: %+v", invoiceAfter)
	}

	summary, err = restarted.Run(ctx, queue.ReplayOptions{RetryFailed: true})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Processed != 0 {
		t.Fatalf("another replay must not process succeeded identities: %+v", summary)
	}
}

func TestRecordAuditAcceptsUnmountedLateResult(t *testing.T) {
	env := newTestEnv(t)
	ev, err := env.eng.RecordAudit(domain.AuditEvent{
		Kind: "stage.late_result", EntryID: "entry-c", StageID: "stage-unmounted", Mounted: boolPtr(false),
		Message: "after unmount", Details: map[string]any{"operationId": "late"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if ev.ID == "" {
		t.Fatal("audit event id should be assigned")
	}
	events, err := env.eng.AuditEvents(10)
	if err != nil || len(events) != 1 || events[0].Kind != "stage.late_result" {
		t.Fatalf("audit events=%+v err=%v", events, err)
	}
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func boolPtr(v bool) *bool { return &v }
