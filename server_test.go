package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newTestRouter(t *testing.T) http.Handler {
	t.Helper()
	webDir := filepath.Join("testdata", "web")
	if err := os.MkdirAll(webDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "index.html"),
		[]byte("<!doctype html><title>auditor</title>"), 0o644); err != nil {
		t.Fatal(err)
	}
	return routes(webDir)
}

func TestVerifyAlwaysFails(t *testing.T) {
	router := newTestRouter(t)

	req := httptest.NewRequest(http.MethodPost, "/api/audit/verify",
		strings.NewReader(`{"runId":"r1","stepId":"s1"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", rec.Code)
	}
	var payload failureResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.OK {
		t.Fatal("failure endpoint must never report ok=true")
	}
	if payload.Code != "audit_verify_failed" {
		t.Fatalf("unexpected code %q", payload.Code)
	}
	if payload.Meta["runId"] != "r1" || payload.Meta["stepId"] != "s1" {
		t.Fatalf("meta not echoed: %+v", payload.Meta)
	}
}

func TestVerifyRejectsWrongMethodAndMalformedBody(t *testing.T) {
	router := newTestRouter(t)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/audit/verify", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET expected 405, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/audit/verify",
		strings.NewReader("{not-json")))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("malformed body expected 400, got %d", rec.Code)
	}
}

func TestHealthAndStaticFallback(t *testing.T) {
	router := newTestRouter(t)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("health expected 200, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/some/route", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("SPA fallback expected 200, got %d", rec.Code)
	}
	body, _ := io.ReadAll(rec.Body)
	if !strings.Contains(string(body), "auditor") {
		t.Fatalf("fallback did not serve index.html: %q", body)
	}

	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/unknown/api", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("unknown route should fall back to SPA, got %d", rec.Code)
	}
}
