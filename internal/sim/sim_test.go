package sim

import (
	"sync"
	"testing"

	"readingmarker/internal/document"
	"readingmarker/internal/marker"
)

func TestDispatchDefaultBranchesProducesTwoClassesAndDiff(t *testing.T) {
	doc := document.SeedDocument()
	run := Dispatch(doc, DefaultBranches(), Options{})
	if len(run.Results) != 4 {
		t.Fatalf("results = %d, want 4", len(run.Results))
	}
	var success, failed int
	for _, result := range run.Results {
		switch result.State {
		case "success":
			success++
			if len(result.Items) != 8 {
				t.Fatalf("%s items = %d, want 8", result.BranchID, len(result.Items))
			}
		case "failed":
			failed++
			if result.ErrorCode == "" {
				t.Fatalf("%s missing error code", result.BranchID)
			}
		default:
			t.Fatalf("unexpected state %q", result.State)
		}
	}
	if success != 2 || failed != 2 {
		t.Fatalf("classes success=%d failed=%d", success, failed)
	}
	if len(run.Differences) < 5 {
		t.Fatalf("differences = %d, want at least 6", len(run.Differences))
	}
	for _, difference := range run.Differences {
		distinct := map[marker.Status]struct{}{}
		for _, value := range difference.Values {
			distinct[value.Status] = struct{}{}
		}
		if len(distinct) < 2 {
			t.Fatalf("difference %s has no disagreement", difference.ParagraphID)
		}
	}
}

func TestDispatchDeterministicAndConcurrentSafe(t *testing.T) {
	doc := document.SeedDocument()
	first := Dispatch(doc, DefaultBranches(), Options{})
	second := Dispatch(doc, DefaultBranches(), Options{})
	if len(first.Differences) != len(second.Differences) {
		t.Fatalf("difference count changed: %d vs %d", len(first.Differences), len(second.Differences))
	}
	for index := range first.Differences {
		left := first.Differences[index]
		right := second.Differences[index]
		if left.ParagraphID != right.ParagraphID || len(left.Values) != len(right.Values) {
			t.Fatalf("nondeterministic difference at %d: %+v vs %+v", index, left, right)
		}
		for valueIndex := range left.Values {
			if left.Values[valueIndex] != right.Values[valueIndex] {
				t.Fatalf("nondeterministic value: %+v vs %+v", left.Values[valueIndex], right.Values[valueIndex])
			}
		}
	}

	const goroutines = 12
	var waitGroup sync.WaitGroup
	errs := make(chan error, goroutines)
	for range goroutines {
		waitGroup.Add(1)
		go func() {
			defer waitGroup.Done()
			run := Dispatch(doc, DefaultBranches(), Options{Concurrency: 4})
			if len(run.Results) != 4 || len(run.Differences) < 5 {
				errs <- nil
			}
		}()
	}
	waitGroup.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
}

func TestRetryTasksOnlyFailedBranchesSucceed(t *testing.T) {
	doc := document.SeedDocument()
	initial := Dispatch(doc, DefaultBranches(), Options{})
	tasks := RetryTasks(initial)
	if len(tasks) != 2 {
		t.Fatalf("retry tasks = %d, want 2", len(tasks))
	}
	for _, task := range tasks {
		if task.FailCode != "" {
			t.Fatalf("retry task %s still has failure %s", task.ID, task.FailCode)
		}
	}
	retry := Dispatch(doc, tasks, Options{Attempt: 2})
	for _, result := range retry.Results {
		if result.State != "success" {
			t.Fatalf("retry branch %s state = %s", result.BranchID, result.State)
		}
	}
	if ids := marker.FailedBranchIDs(retry); len(ids) != 0 {
		t.Fatalf("retry still failed: %v", ids)
	}
}
