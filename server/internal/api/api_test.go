package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"tablesummary/internal/table"
)

func newTestServer() http.Handler {
	return New(table.New(120), "").Handler()
}

func TestRequestIDPreservedAndMinted(t *testing.T) {
	handler := newTestServer()

	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	req.Header.Set(RequestIDHeader, "trace-abc-123")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if got := rec.Header().Get(RequestIDHeader); got != "trace-abc-123" {
		t.Fatalf("inbound identity not preserved: %q", got)
	}

	req = httptest.NewRequest(http.MethodGet, "/health", nil)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if got := rec.Header().Get(RequestIDHeader); got == "" || !strings.HasPrefix(got, "req-") {
		t.Fatalf("missing identity should be minted, got %q", got)
	}
}

func TestWindowEnforcesBoundary(t *testing.T) {
	handler := newTestServer()
	req := httptest.NewRequest(http.MethodGet, "/api/table/window?start=1&limit=9999", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var window table.Window
	if err := json.Unmarshal(rec.Body.Bytes(), &window); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(window.Rows) != table.MaxWindowSize {
		t.Fatalf("returned %d rows, want capped %d", len(window.Rows), table.MaxWindowSize)
	}
}

func TestSummaryRoundTrip(t *testing.T) {
	handler := newTestServer()
	body := bytes.NewBufferString(`{"currentRow":7,"currentColumn":"name","viewStart":1,"viewEnd":10}`)
	req := httptest.NewRequest(http.MethodPost, "/api/table/summary", body)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var summary table.Summary
	if err := json.Unmarshal(rec.Body.Bytes(), &summary); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if summary.Current.Row != 7 || summary.Revision == 0 {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	if rec.Header().Get(RequestIDHeader) == "" {
		t.Fatal("response lost request identity")
	}
}

func TestInvalidJSONIsHonestError(t *testing.T) {
	handler := newTestServer()
	req := httptest.NewRequest(http.MethodPost,
		"/api/table/summary", strings.NewReader("{not-json"))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if _, hasAnnouncement := payload["announcement"]; hasAnnouncement {
		t.Fatal("failure must not masquerade as a complete summary")
	}
	if payload["error"] == nil || payload["requestId"] == nil {
		t.Fatalf("error response must explain failure and keep identity: %v", payload)
	}
}

func TestSelectionLimitRejected(t *testing.T) {
	handler := newTestServer()
	ids := strings.Repeat("1,", 10001)
	ids = strings.TrimSuffix(ids, ",")
	req := httptest.NewRequest(http.MethodPost,
		"/api/table/selection",
		strings.NewReader(`{"selectedRows":[`+ids+`]}`))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}

func TestConcurrentMutationsStayConsistent(t *testing.T) {
	store := table.New(300)
	handler := New(store, "").Handler()

	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 50 {
				store.SetSort([]table.Sort{{Column: "id", Order: "desc"}})
				store.SetSelection([]int{1, 2, 3})

				req := httptest.NewRequest(http.MethodGet, "/api/table/window?start=1&limit=20", nil)
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, req)
				if rec.Code != http.StatusOK {
					t.Errorf("window status = %d", rec.Code)
					return
				}
			}
		}()
	}
	wg.Wait()

	snap := store.Snapshot()
	if len(snap.Order) != 300 || len(snap.Selected) != 3 {
		t.Fatalf("state corrupted under concurrency: order=%d selected=%d",
			len(snap.Order), len(snap.Selected))
	}
}
