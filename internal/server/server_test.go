package server_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"snapreader/internal/server"
)

func newTester(t *testing.T) http.Handler {
	t.Helper()
	handler, err := server.New()
	if err != nil {
		t.Fatalf("server.New: %v", err)
	}
	return handler
}

func TestVersionsEndpoint(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/versions", nil)
	rec := httptest.NewRecorder()
	newTester(t).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	versions, _ := body["versions"].([]any)
	if len(versions) != 2 {
		t.Fatalf("versions = %v", body["versions"])
	}
}

func TestBoundariesVersioned(t *testing.T) {
	handler := newTester(t)
	for _, path := range []string{
		"/api/boundaries?version=v1&count=4",
		"/api/boundaries?version=v2&count=4",
	} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s -> %d: %s", path, rec.Code, rec.Body.String())
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body["version"] == nil || body["schema"] == nil {
			t.Fatalf("missing version fields in %s", path)
		}
	}
}

func TestUnknownVersionRejected(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/boundaries?version=v9", nil)
	rec := httptest.NewRecorder()
	newTester(t).ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}

func TestServesIndex(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	rec := httptest.NewRecorder()
	newTester(t).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("index status = %d", rec.Code)
	}
}
