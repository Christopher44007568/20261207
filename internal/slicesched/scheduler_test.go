package slicesched

import (
	"context"
	"errors"
	"sort"
	"sync"
	"testing"

	"longlist/internal/catalog"
)

func TestSchedulerAssignsOrderedCallSequence(t *testing.T) {
	cat := catalog.New()
	scheduler := New(cat)
	const calls = 24
	results := make([]Result, calls)
	errs := make([]error, calls)
	var wait sync.WaitGroup
	start := make(chan struct{})

	for i := 0; i < calls; i++ {
		wait.Add(1)
		go func(index int) {
			defer wait.Done()
			<-start
			results[index], errs[index] = scheduler.Submit(context.Background(), Request{
				RequestID: "test-" + string(rune('a'+index)),
				Source:    "concurrency-test",
				Page:      "audit",
				Start:     index * 10,
				Limit:     10,
			})
		}(i)
	}
	close(start)
	wait.Wait()

	orders := make([]int64, 0, calls)
	resultByOrder := make(map[int64]Result, calls)
	for i := range results {
		if errs[i] != nil {
			t.Fatalf("call %d failed: %v", i, errs[i])
		}
		orders = append(orders, results[i].CallOrder)
		resultByOrder[results[i].CallOrder] = results[i]
	}
	sort.Slice(orders, func(i, j int) bool { return orders[i] < orders[j] })
	for i, order := range orders {
		if order != int64(i+1) {
			t.Fatalf("call sequence[%d] = %d, want %d", i, order, i+1)
		}
	}

	snapshot := scheduler.Snapshot()
	if snapshot.CompletedCalls != calls || snapshot.NextCallOrder != calls+1 {
		t.Fatalf("snapshot counters: completed=%d next=%d", snapshot.CompletedCalls, snapshot.NextCallOrder)
	}
	for i, call := range snapshot.Calls {
		if call.CallOrder != int64(i+1) {
			t.Fatalf("journal order[%d] = %d", i, call.CallOrder)
		}
		result := resultByOrder[call.CallOrder]
		if len(result.Records) != call.RecordCount {
			t.Fatalf("call %d returned %d records, journal %d", call.CallOrder, len(result.Records), call.RecordCount)
		}
		if result.Records[0].Index != call.Coordinate.Start+1 {
			t.Fatalf("call %d result does not match coordinate: index=%d start=%d",
				call.CallOrder, result.Records[0].Index, call.Coordinate.Start)
		}
	}
}

func TestSchedulerReportsFailureReasonAndTodoCoordinate(t *testing.T) {
	cat := catalog.New()
	scheduler := New(cat)
	_, err := scheduler.Submit(context.Background(), Request{
		RequestID: "bad-page",
		Source:    "recovery",
		Page:      "not-real",
		Start:     0,
		Limit:     12,
	})
	if err == nil {
		t.Fatal("expected error")
	}
	var schedulerErr *Error
	if !errors.As(err, &schedulerErr) {
		t.Fatalf("error type = %T", err)
	}
	if schedulerErr.Code != "slice_failed" {
		t.Fatalf("code = %q", schedulerErr.Code)
	}
	if schedulerErr.Reason == "" || !contains(schedulerErr.Reason, "未知页") {
		t.Fatalf("reason = %q", schedulerErr.Reason)
	}

	snapshot := scheduler.Snapshot()
	if snapshot.FailedCalls != 1 || len(snapshot.Differences) != 1 {
		t.Fatalf("failure counters: failed=%d differences=%d", snapshot.FailedCalls, len(snapshot.Differences))
	}
	difference := snapshot.Differences[0]
	if difference.Source != "recovery" {
		t.Fatalf("source = %q", difference.Source)
	}
	if difference.TodoCoordinate != difference.Coordinate {
		t.Fatalf("todo coordinate = %#v, coordinate = %#v", difference.TodoCoordinate, difference.Coordinate)
	}
	if difference.Coordinate.Page != "not-real" {
		t.Fatalf("page coordinate = %q", difference.Coordinate.Page)
	}
}

func TestSchedulerMarksCallCanceledBeforeExecution(t *testing.T) {
	cat := catalog.New()
	scheduler := New(cat)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	result, err := scheduler.Submit(ctx, Request{
		RequestID: "canceled",
		Source:    "input-priority",
		Page:      "orders",
		Start:     240,
		Limit:     120,
	})
	var schedulerErr *Error
	if !errors.As(err, &schedulerErr) {
		t.Fatalf("error type = %T, err=%v", err, err)
	}
	if schedulerErr.Code != "call_canceled" || result.CallOrder == 0 {
		t.Fatalf("result=%#v err=%#v", result, schedulerErr)
	}
	snapshot := scheduler.Snapshot()
	if snapshot.CanceledCalls != 1 {
		t.Fatalf("canceled calls = %d", snapshot.CanceledCalls)
	}
	if len(snapshot.Differences) != 1 || snapshot.Differences[0].Source != "input-priority" {
		t.Fatalf("differences = %#v", snapshot.Differences)
	}
}

func contains(value, substring string) bool {
	for i := 0; i+len(substring) <= len(value); i++ {
		if value[i:i+len(substring)] == substring {
			return true
		}
	}
	return false
}
