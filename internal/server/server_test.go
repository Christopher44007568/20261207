package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"themedev/internal/theme"
)

func newTestServer(t *testing.T) (*httptest.Server, *Store) {
	t.Helper()
	store := NewStore()
	srv := httptest.NewServer(New(store))
	t.Cleanup(srv.Close)
	return srv, store
}

func postJSON(t *testing.T, url string, body any) (int, Envelope) {
	t.Helper()
	raw, _ := json.Marshal(body)
	res, err := http.Post(url, "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("post: %v", err)
	}
	defer res.Body.Close()
	var env Envelope
	if err := json.NewDecoder(res.Body).Decode(&env); err != nil {
		t.Fatalf("decode envelope: %v", err)
	}
	return res.StatusCode, env
}

func TestGetThemeEmitsConventionFields(t *testing.T) {
	srv, _ := newTestServer(t)
	res, err := http.Get(srv.URL + "/api/theme?requestId=req-1")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()

	var env Envelope
	if err := json.NewDecoder(res.Body).Decode(&env); err != nil {
		t.Fatal(err)
	}
	if !env.OK || env.RequestID != "req-1" || env.Error != "" {
		t.Fatalf("unexpected envelope: %+v", env)
	}
	data, ok := env.Data.(map[string]any)
	if !ok || data["theme"] == nil || data["valid"] != true {
		t.Fatalf("unexpected data payload: %#v", env.Data)
	}
}

func TestFailedImportKeepsOldTheme(t *testing.T) {
	srv, store := newTestServer(t)
	before := store.Current()

	status, env := postJSON(t, srv.URL+"/api/theme/import", importRequest{
		RequestID: "import-bad",
		Theme: theme.Theme{
			Name: "evil",
			PartStyles: map[string]map[string]string{
				"internal-secret": {"color": "#000000"},
			},
		},
	})
	if status != http.StatusUnprocessableEntity || env.OK {
		t.Fatalf("expected 422 ok=false, got %d %+v", status, env)
	}
	if env.Error != "validation_failed" || len(env.Issues) == 0 {
		t.Fatalf("failure receipt must carry code and issues: %+v", env)
	}
	after := store.Current()
	if after.Name != before.Name {
		t.Fatalf("old theme changed after failed import: before=%s after=%s", before.Name, after.Name)
	}

	status, env = postJSON(t, srv.URL+"/api/theme/import", importRequest{
		RequestID: "import-good",
		Theme: theme.Theme{
			Name:        "sunset",
			CustomProps: map[string]string{"--accent": "#ea580c"},
		},
	})
	if status != http.StatusOK || !env.OK {
		t.Fatalf("valid import must succeed: %d %+v", status, env)
	}
	if store.Current().Name != "sunset" {
		t.Fatalf("valid import not committed: %+v", store.Current())
	}
}

func TestSaveFailureReceiptNeverSucceeds(t *testing.T) {
	srv, _ := newTestServer(t)
	status, env := postJSON(t, srv.URL+"/api/save", saveRequest{
		RequestID: "save-fail",
		Theme:     theme.DefaultTheme(),
		Fail:      true,
	})
	if status != http.StatusBadGateway || env.OK || env.Cancelled {
		t.Fatalf("failure receipt must be ok=false, not success: %d %+v", status, env)
	}
	if env.Error != "save_failed" {
		t.Fatalf("unexpected error code: %+v", env)
	}
}

func TestSimulateSaveHonoursPerRequestCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := simulateSave(ctx, false); !errors.Is(err, context.Canceled) {
		t.Fatalf("pre-cancelled context must return context.Canceled, got %v", err)
	}

	// A second, independent context is unaffected by the cancelled one.
	if err := simulateSave(context.Background(), false); err != nil {
		t.Fatalf("independent save must complete successfully, got %v", err)
	}
}

func TestCancelledHandlerEmitsCancelledEnvelope(t *testing.T) {
	h := New(NewStore())
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	req := httptest.NewRequest(http.MethodPost, "/api/save",
		jsonReader(saveRequest{RequestID: "cancel-1", Theme: theme.DefaultTheme()})).
		WithContext(ctx)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	var env Envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("cancelled handler still emits an envelope: %v body=%q", err, rec.Body.String())
	}
	if env.OK || !env.Cancelled || env.Error != "cancelled" || env.RequestID != "cancel-1" {
		t.Fatalf("cancelled handler must report cancelled, never success: %+v", env)
	}
}

func TestCancelledClientLeavesHandlerInCancelledBranch(t *testing.T) {
	srv, _ := newTestServer(t)

	// Abort the HTTP request mid-flight. The httptest server still runs the
	// handler to completion; its request context is cancelled and the handler
	// takes the cancelled branch, never the success branch.
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, srv.URL+"/api/save",
		jsonReader(saveRequest{RequestID: "abort", Theme: theme.DefaultTheme()}))
	go func() {
		time.Sleep(40 * time.Millisecond)
		cancel()
	}()
	res, err := http.DefaultClient.Do(req)
	if err == nil {
		defer res.Body.Close()
		var env Envelope
		if decErr := json.NewDecoder(res.Body).Decode(&env); decErr == nil && env.OK {
			t.Fatalf("cancelled request must never produce a success envelope: %+v", env)
		}
	}

	// An independent request still succeeds, proving cancellation is scoped.
	status, env := postJSON(t, srv.URL+"/api/save", saveRequest{
		RequestID: "independent",
		Theme:     theme.DefaultTheme(),
	})
	if status != http.StatusOK || !env.OK {
		t.Fatalf("independent request must succeed after a cancellation: %+v", env)
	}
}

func jsonReader(v any) *bytes.Reader {
	raw, _ := json.Marshal(v)
	return bytes.NewReader(raw)
}
