package merge

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestServerStampsVersionAndPreservesRequestIdentity(t *testing.T) {
	srv := NewServer(NewEngine())
	req := httptest.NewRequest(http.MethodPost, "/v1/query",
		strings.NewReader(`{"query_id":"q1","version":1}`))
	req.Header.Set("X-Request-ID", "req-abc-123")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if got := rec.Header().Get("X-Response-Version"); got != ResponseVersion {
		t.Fatalf("X-Response-Version = %q, want %q", got, ResponseVersion)
	}
	if got := rec.Header().Get("X-Request-ID"); got != "req-abc-123" {
		t.Fatalf("request identity not preserved, X-Request-ID = %q", got)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
}

func TestServerEndToEnd(t *testing.T) {
	srv := NewServer(NewEngine())
	do := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s -> %d: %s", method, path, rec.Code, rec.Body.String())
		}
		return rec
	}
	do("POST", "/v1/query", `{"query_id":"q1","version":1}`)
	do("POST", "/v1/batches", `{"batch_id":"b2","query_id":"q1","query_version":1,"page":2,"status":"ok","records":[{"id":"c","source":"s1","seq":1}]}`)
	do("POST", "/v1/batches", `{"batch_id":"b1","query_id":"q1","query_version":1,"page":1,"status":"ok","records":[{"id":"a","source":"s1","seq":1}]}`)
	rec := do("GET", "/v1/results", "")
	body := rec.Body.String()
	if strings.Index(body, `"a"`) > strings.Index(body, `"c"`) {
		t.Fatalf("late page 1 batch should sort before page 2: %s", body)
	}
	// Stale batch after query change goes to quarantine.
	do("POST", "/v1/query", `{"query_id":"q2","version":1}`)
	do("POST", "/v1/batches", `{"batch_id":"old","query_id":"q1","query_version":1,"page":3,"status":"ok","records":[{"id":"z","source":"s1","seq":1}]}`)
	rec = do("GET", "/v1/quarantine", "")
	if !strings.Contains(rec.Body.String(), `"old"`) {
		t.Fatalf("stale batch not quarantined: %s", rec.Body.String())
	}
}
