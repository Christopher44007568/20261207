package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func newTestServer(t *testing.T) http.Handler {
	t.Helper()
	return New("").Handler()
}

func createTask(t *testing.T, h http.Handler, businessNo string) Task {
	t.Helper()
	body, _ := json.Marshal(createTaskRequest{BusinessNo: businessNo})
	req := httptest.NewRequest(http.MethodPost, "/api/tasks", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("create status = %d, want 202", rec.Code)
	}
	var task Task
	if err := json.Unmarshal(rec.Body.Bytes(), &task); err != nil {
		t.Fatalf("decode task: %v", err)
	}
	return task
}

func getTask(h http.Handler, id string) Task {
	req := httptest.NewRequest(http.MethodGet, "/api/tasks/"+id, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var task Task
	_ = json.Unmarshal(rec.Body.Bytes(), &task)
	return task
}

func TestTaskSucceedsAndReturnsSample(t *testing.T) {
	h := newTestServer(t)
	task := createTask(t, h, "BIZ-1001")

	deadline := time.After(2 * time.Second)
	for {
		current := getTask(h, task.ID)
		if current.Status == StatusSucceeded {
			result, _ := json.Marshal(current.Result)
			if !bytes.Contains(result, []byte("BIZ-1001")) {
				t.Fatalf("result missing business number: %s", result)
			}
			return
		}
		select {
		case <-deadline:
			t.Fatalf("task did not succeed, last status = %s", current.Status)
		case <-time.After(20 * time.Millisecond):
		}
	}
}

func TestCanceledTaskKeepsFailureLocation(t *testing.T) {
	h := newTestServer(t)
	task := createTask(t, h, "BIZ-1001")

	req := httptest.NewRequest(http.MethodPost, "/api/tasks/"+task.ID+"/cancel", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("cancel status = %d, want 200", rec.Code)
	}

	// The runner still annotates the stage that was interrupted.
	deadline := time.After(2 * time.Second)
	for {
		current := getTask(h, task.ID)
		if current.FailedStage != "" {
			if current.Status != StatusCanceled {
				t.Fatalf("status = %s, want canceled", current.Status)
			}
			if current.Error == "" {
				t.Fatal("canceled task should retain the cancellation error")
			}
			return
		}
		select {
		case <-deadline:
			t.Fatalf("failed stage was not recorded, task = %+v", current)
		case <-time.After(10 * time.Millisecond):
		}
	}
}

func TestCancelingOneTaskDoesNotAffectAnother(t *testing.T) {
	h := newTestServer(t)
	first := createTask(t, h, "BIZ-1001")
	second := createTask(t, h, "BIZ-1002")

	req := httptest.NewRequest(http.MethodPost, "/api/tasks/"+first.ID+"/cancel", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	deadline := time.After(2 * time.Second)
	for {
		if getTask(h, second.ID).Status == StatusSucceeded {
			break
		}
		select {
		case <-deadline:
			t.Fatalf("second task = %s, want succeeded", getTask(h, second.ID).Status)
		case <-time.After(20 * time.Millisecond):
		}
	}
	if got := getTask(h, first.ID).Status; got != StatusCanceled {
		t.Fatalf("first task = %s, want canceled", got)
	}
}

func TestUnknownBusinessNumberFails(t *testing.T) {
	h := newTestServer(t)
	task := createTask(t, h, "BIZ-9999")
	deadline := time.After(2 * time.Second)
	for {
		current := getTask(h, task.ID)
		if current.Status == StatusFailed {
			if current.FailedStage == "" {
				t.Fatal("failed task should record the failure stage")
			}
			return
		}
		select {
		case <-deadline:
			t.Fatalf("task = %s, want failed", current.Status)
		case <-time.After(20 * time.Millisecond):
		}
	}
}

func TestCancelUnknownTask(t *testing.T) {
	h := newTestServer(t)
	req := httptest.NewRequest(http.MethodPost, "/api/tasks/does-not-exist/cancel", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
}

func TestLookupSampleRespectsContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, stage, err := LookupSample(ctx, "BIZ-1001", defaultStages)
	if err == nil {
		t.Fatal("expected cancellation error")
	}
	if stage != "validate" {
		t.Fatalf("failed stage = %q, want validate", stage)
	}
}
