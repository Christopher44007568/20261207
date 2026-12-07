package sim

import (
	"testing"

	"readingmarker/internal/document"
	"readingmarker/internal/marker"
)

func TestCheckpointRollbackThenBatchAndRetryFailedOnly(t *testing.T) {
	doc := document.SeedDocument()
	store := marker.NewStore(doc)
	marker.LoadSeed(store)

	checkpoint, err := store.CreateCheckpoint("旧检查点")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.SetMark("p-ch1-01", marker.StatusReview, marker.ManualSource("workflow", "回退前改动"), "temporary"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.RollbackCheckpoint(checkpoint.ID); err != nil {
		t.Fatal(err)
	}
	restored, ok := store.Mark("p-ch1-01")
	if !ok || restored.Status != marker.StatusRead {
		t.Fatalf("checkpoint restore failed: %+v", restored)
	}

	initial := Dispatch(doc, DefaultBranches(), Options{})
	savedInitial, err := store.SaveRun(initial)
	if err != nil {
		t.Fatal(err)
	}
	appliedInitial, err := store.ApplyRun(savedInitial.ID)
	if err != nil {
		t.Fatal(err)
	}
	success, failed := marker.RunSummary(appliedInitial)
	if len(success) != 2 || len(failed) != 2 {
		t.Fatalf("initial classes success=%d failed=%d", len(success), len(failed))
	}

	retryTasks := RetryTasks(appliedInitial)
	if len(retryTasks) != len(failed) {
		t.Fatalf("retry tasks = %d, failed branches = %d", len(retryTasks), len(failed))
	}
	for _, task := range retryTasks {
		if task.ID == "branch-alpha" || task.ID == "branch-beta" {
			t.Fatalf("successful branch %s was included in retry", task.ID)
		}
	}

	retryRun := Dispatch(doc, retryTasks, Options{Attempt: 2})
	retryRun.Kind = "retry"
	retryRun.ParentID = appliedInitial.ID
	retryRun.RetriedBranchIDs = marker.FailedBranchIDs(appliedInitial)
	savedRetry, err := store.SaveRun(retryRun)
	if err != nil {
		t.Fatal(err)
	}
	appliedRetry, err := store.ApplyRun(savedRetry.ID)
	if err != nil {
		t.Fatal(err)
	}
	retrySuccess, retryFailed := marker.RunSummary(appliedRetry)
	if len(retrySuccess) != 2 || len(retryFailed) != 0 {
		t.Fatalf("retry classes success=%d failed=%d", len(retrySuccess), len(retryFailed))
	}
	if len(store.ListRuns()) != 2 {
		t.Fatalf("runs = %d, want initial and retry", len(store.ListRuns()))
	}
}
