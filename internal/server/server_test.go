package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"fluidlab/internal/fluid"
)

func newTestServer(t *testing.T) http.Handler {
	t.Helper()
	return New().Routes(t.TempDir())
}

func TestResponsesCarryAPIVersionMarker(t *testing.T) {
	handler := newTestServer(t)
	req := httptest.NewRequest(http.MethodGet, "/api/experiments/e1", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if got := rec.Header().Get(versionHeader); got != fluid.APIVersion {
		t.Fatalf("version header = %q, want %q", got, fluid.APIVersion)
	}
	var body envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.APIVersion != fluid.APIVersion {
		t.Fatalf("body apiVersion = %q", body.APIVersion)
	}
}

func TestSaveInvalidReturns422(t *testing.T) {
	handler := newTestServer(t)
	cfg := fluid.DefaultConfig("e1")
	cfg.Body.MinRem = 99
	payload, _ := json.Marshal(cfg)

	req := httptest.NewRequest(http.MethodPut, "/api/experiments/e1", bytes.NewReader(payload))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422", rec.Code)
	}
	if rec.Header().Get(versionHeader) != fluid.APIVersion {
		t.Fatal("error responses must still carry the version marker")
	}
}

func TestResetClearsOnlyTarget(t *testing.T) {
	handler := newTestServer(t)

	save := func(id string) {
		payload, _ := json.Marshal(fluid.DefaultConfig(id))
		req := httptest.NewRequest(http.MethodPut, "/api/experiments/"+id, bytes.NewReader(payload))
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("save %s status = %d", id, rec.Code)
		}
	}
	save("alpha")
	save("beta")

	req := httptest.NewRequest(http.MethodDelete, "/api/experiments/alpha", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("reset status = %d", rec.Code)
	}

	get := func(id string) fluid.Stored {
		r := httptest.NewRequest(http.MethodGet, "/api/experiments/"+id, nil)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		var env envelope
		_ = json.Unmarshal(w.Body.Bytes(), &env)
		raw, _ := json.Marshal(env.Data)
		var stored fluid.Stored
		_ = json.Unmarshal(raw, &stored)
		return stored
	}
	if get("alpha").Revision != 0 {
		t.Fatal("alpha should be reset to default (revision 0)")
	}
	if get("beta").Revision != 1 {
		t.Fatal("beta must remain saved after resetting alpha")
	}
}
