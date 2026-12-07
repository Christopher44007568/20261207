package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"dsdswitch"
	"dsdswitch/internal/content"
)

func newTestHandler(t *testing.T) http.Handler {
	t.Helper()
	handler, err := New(content.New(), dsdswitch.WebFS())
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return handler
}

func TestJSONEndpointPreservesRequestIdentity(t *testing.T) {
	handler := newTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/api/content", nil)
	req.Header.Set("X-Request-Id", "req-123")
	req.Header.Set("X-User-Id", "user-9")
	req.Header.Set("X-Session-Id", "session-7")
	req.Header.Set("User-Agent", "go-test-agent")

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	var payload content.Payload
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if payload.Mode != "script" {
		t.Errorf("mode = %q, want script", payload.Mode)
	}
	if payload.Identity.RequestID != "req-123" {
		t.Errorf("requestId = %q", payload.Identity.RequestID)
	}
	if payload.Identity.UserID != "user-9" || payload.Identity.SessionID != "session-7" {
		t.Errorf("identity not preserved: %+v", payload.Identity)
	}
	if payload.Identity.UserAgent != "go-test-agent" {
		t.Errorf("userAgent = %q", payload.Identity.UserAgent)
	}
	if payload.Sample.ID != "sample-001" {
		t.Errorf("sample id = %q", payload.Sample.ID)
	}
}

func TestDeclarativeEndpointReturnsRecoverableFragment(t *testing.T) {
	handler := newTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/api/content/declarative", nil)
	req.Header.Set("X-Request-Id", "req-456")
	req.Header.Set("X-User-Id", "user-2")

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	body := rec.Body.String()
	for _, want := range []string{
		`<template shadowrootmode="open">`,
		`data-part="recoverable-payload"`,
		`"requestId":"req-456"`,
		`"userId":"user-2"`,
		`"mode":"declarative"`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("fragment missing %q", want)
		}
	}
	if got := rec.Header().Get("X-Content-Mode"); got != "declarative" {
		t.Errorf("X-Content-Mode = %q", got)
	}
}

func TestMissingIdentityHeadersRemainEmpty(t *testing.T) {
	handler := newTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/api/content", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	var payload content.Payload
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if payload.Identity.RequestID != "" || payload.Identity.UserID != "" {
		t.Errorf("service must not mint identity: %+v", payload.Identity)
	}
}

func TestStaticIndexServed(t *testing.T) {
	handler := newTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	body, _ := io.ReadAll(rec.Result().Body)
	if !strings.Contains(string(body), "<!doctype html>") {
		t.Errorf("index not served")
	}
}

func TestDeclarativeFragmentEscapesScriptClosingTag(t *testing.T) {
	handler := newTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/api/content/declarative", nil)
	req.Header.Set("X-Request-Id", `</script><script>alert(1)</script>`)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	body := rec.Body.String()
	if strings.Contains(body, `</script><script>`) {
		t.Fatalf("raw script closing tag rendered into fragment: %s", body)
	}
	if !strings.Contains(body, `\u003c/script`) && !strings.Contains(body, `<\/script`) {
		t.Fatalf("expected escaped script context, body: %s", body)
	}
}
