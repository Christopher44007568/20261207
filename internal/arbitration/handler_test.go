package arbitration

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func newTestServer(t *testing.T) (*httptest.Server, *Store) {
	t.Helper()
	store, err := NewStore(filepath.Join(t.TempDir(), "journal.jsonl"), "go-local-media-service")
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	mux := http.NewServeMux()
	(&Handler{Store: store}).Register(mux)
	return httptest.NewServer(mux), store
}

func TestCreateAndDedupOverHTTP(t *testing.T) {
	srv, _ := newTestServer(t)
	defer srv.Close()

	body := `{"id":"c1","trackId":"t1","trackVersion":1,"command":"play",` +
		`"source":"page","verdict":"accepted","dedupKey":"v1:play"}`

	res, err := http.Post(srv.URL+"/api/arbitrations", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatalf("post: %v", err)
	}
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("first status = %d, want 201", res.StatusCode)
	}
	var first Response
	if err := json.NewDecoder(res.Body).Decode(&first); err != nil {
		t.Fatalf("decode: %v", err)
	}
	res.Body.Close()
	if first.Record.Version != 1 || first.ServiceName == "" || first.ResponseTime.IsZero() {
		t.Fatalf("unexpected first response: %+v", first)
	}

	repeat := bytes.NewBufferString(strings.Replace(body, `"c1"`, `"c2"`, 1))
	res2, err := http.Post(srv.URL+"/api/arbitrations", "application/json", repeat)
	if err != nil {
		t.Fatalf("repeat post: %v", err)
	}
	defer res2.Body.Close()
	if res2.StatusCode != http.StatusOK {
		t.Fatalf("repeat status = %d, want 200", res2.StatusCode)
	}
	var again Response
	if err := json.NewDecoder(res2.Body).Decode(&again); err != nil {
		t.Fatalf("decode repeat: %v", err)
	}
	if again.Record.ID != "c1" || again.Record.Version != 1 {
		t.Fatalf("dedup failed over HTTP: %+v", again.Record)
	}
}

func TestValidationAndConflictOverHTTP(t *testing.T) {
	srv, _ := newTestServer(t)
	defer srv.Close()

	res, err := http.Post(srv.URL+"/api/arbitrations", "application/json",
		strings.NewReader(`{"id":"","command":"play"}`))
	if err != nil {
		t.Fatalf("post: %v", err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("validation status = %d, want 400", res.StatusCode)
	}

	res2, err := http.Get(srv.URL + "/api/arbitrations?after=42")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	res2.Body.Close()
	if res2.StatusCode != http.StatusConflict {
		t.Fatalf("conflict status = %d, want 409", res2.StatusCode)
	}
}

func TestVersionEndpoint(t *testing.T) {
	srv, _ := newTestServer(t)
	defer srv.Close()

	res, err := http.Get(srv.URL + "/api/arbitrations/version")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", res.StatusCode)
	}
	var body map[string]any
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body["latest"].(float64) != 0 || body["service"] == nil || body["responseTime"] == nil {
		t.Fatalf("unexpected version body: %+v", body)
	}
}
