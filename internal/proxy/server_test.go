package proxy

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func newTestServer(t *testing.T) *Server {
	t.Helper()
	return NewServer(Config{
		MockDir:     "../../testdata",
		FlakyFirstN: 2,
	})
}

func TestVersionHeaderStampedOnEveryResponse(t *testing.T) {
	srv := newTestServer(t)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/mock/alpha.txt", nil)
	srv.Handler().ServeHTTP(rec, req)

	if got := rec.Header().Get(HeaderProxyVersion); got != Version {
		t.Fatalf("proxy version = %q, want %q", got, Version)
	}
	if rec.Header().Get(HeaderResponseVersion) == "" {
		t.Fatal("response version header missing")
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
}

func TestFlakyFailsThenSucceedsForSameIdentity(t *testing.T) {
	srv := newTestServer(t)
	for attempt := 1; attempt <= 2; attempt++ {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/mock/alpha.txt?flaky=job-1", nil)
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("attempt %d status = %d, want 500", attempt, rec.Code)
		}
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/mock/alpha.txt?flaky=job-1", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("third attempt status = %d, want 200", rec.Code)
	}
}

func TestForcedFailureAndTraversal(t *testing.T) {
	srv := newTestServer(t)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/mock/beta.txt?fail=404", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("fail=404 status = %d, want 404", rec.Code)
	}

	rec = httptest.NewRecorder()
	srv.handleMock(rec, httptest.NewRequest(http.MethodGet, "/mock/../go.mod", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("traversal status = %d, want 404", rec.Code)
	}
}

func TestDelayHonoredButBounded(t *testing.T) {
	srv := NewServer(Config{MockDir: "../../testdata", DefaultDelay: 20 * time.Millisecond})
	rec := httptest.NewRecorder()
	start := time.Now()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/mock/alpha.txt", nil))
	if time.Since(start) < 15*time.Millisecond {
		t.Fatal("simulated delay was not applied")
	}
}
