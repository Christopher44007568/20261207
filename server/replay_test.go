package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func armForTest(t *testing.T, h *Handler, body string) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/timeouts", strings.NewReader(body))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("arm: got status %d, want %d", rec.Code, http.StatusAccepted)
	}
}

func TestReplayTimeoutOnce(t *testing.T) {
	h := NewHandler(NewHub())
	armForTest(t, h, `{"id":"t1","instanceId":"inst-1","pageId":"page-a","delayMs":50}`)

	req := httptest.NewRequest(http.MethodPost, "/api/replay-timeout", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("first replay: got status %d, want %d", rec.Code, http.StatusOK)
	}
	var evt ReplayEvent
	if err := json.Unmarshal(rec.Body.Bytes(), &evt); err != nil {
		t.Fatalf("decode replay event: %v", err)
	}
	if evt.ID != "t1" || evt.InstanceID != "inst-1" {
		t.Fatalf("unexpected event: %+v", evt)
	}

	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, httptest.NewRequest(http.MethodPost, "/api/replay-timeout", nil))
	if rec2.Code != http.StatusConflict {
		t.Fatalf("second replay: got status %d, want %d", rec2.Code, http.StatusConflict)
	}
}

func TestReplayWithoutArmedTimeout(t *testing.T) {
	h := NewHandler(NewHub())
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/replay-timeout", nil))
	if rec.Code != http.StatusConflict {
		t.Fatalf("got status %d, want %d", rec.Code, http.StatusConflict)
	}
}

func TestReplayDoesNotSelectPage(t *testing.T) {
	hub := NewHub()
	h := NewHandler(hub)
	armForTest(t, h, `{"id":"t1","instanceId":"inst-1","pageId":"page-a","delayMs":50}`)
	armForTest(t, h, `{"id":"t2","instanceId":"inst-2","pageId":"page-b","delayMs":50}`)

	ch := hub.Events()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/replay-timeout", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("replay: got status %d, want %d", rec.Code, http.StatusOK)
	}
	select {
	case evt := <-ch:
		if evt.ID != "t2" || evt.PageID != "page-b" {
			t.Fatalf("subscriber got wrong event: %+v", evt)
		}
	default:
		t.Fatal("subscriber did not receive replay event")
	}
}
