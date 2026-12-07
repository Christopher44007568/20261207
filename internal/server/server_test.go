package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"hcdiff/internal/store"
)

func newTestServer(t *testing.T) (*Server, *httptest.Server) {
	t.Helper()
	s := New(store.New(), "")
	ts := httptest.NewServer(s.Mux)
	t.Cleanup(ts.Close)
	return s, ts
}

func postImport(t *testing.T, ts *httptest.Server, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/highcontrast/imports", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func TestVersionNegotiation(t *testing.T) {
	_, ts := newTestServer(t)

	resp, err := http.Get(ts.URL + "/api/v9/highcontrast/imports")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("unsupported version must be rejected, got %d", resp.StatusCode)
	}

	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/highcontrast/imports", nil)
	req.Header.Set("Accept-Version", "v9")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("header version conflict must be rejected, got %d", resp.StatusCode)
	}
}

func TestImportReplayAndHandledFlow(t *testing.T) {
	_, ts := newTestServer(t)
	payload := `{"importId":"imp-1","session":"s1","file":"f.txt","leftRev":"r1","rightRev":"r2","leftText":"a\nb\n","rightText":"a\nB\n"}`

	status, first := postImport(t, ts, payload)
	if status != http.StatusCreated {
		t.Fatalf("first import status = %d body=%v", status, first)
	}
	if first["stage"] != StageName || first["apiVersion"] != "v1" {
		t.Fatalf("envelope metadata missing: %v", first)
	}
	if first["reused"] != nil {
		t.Fatalf("first import must not be marked reused: %v", first["reused"])
	}
	if num(first, "totalHunks") != 1 || num(first, "unhandledCount") != 1 {
		t.Fatalf("unexpected hunk counts: %v", first)
	}

	// Replay the identical high-contrast step: proxy must reuse the result.
	status, second := postImport(t, ts, payload)
	if status != http.StatusOK || second["reused"] != true {
		t.Fatalf("replay must return 200 with reused=true, got %d %v", status, second)
	}
	if second["checksum"] != first["checksum"] {
		t.Fatal("reused business result must keep the same checksum")
	}

	data := second["data"].(map[string]any)
	hunks := data["hunks"].([]any)
	hunkID := hunks[0].(map[string]any)["id"].(string)

	patchBody, _ := json.Marshal(map[string]bool{"handled": true})
	req, _ := http.NewRequest(http.MethodPatch,
		ts.URL+"/api/v1/highcontrast/imports/imp-1/hunks/"+hunkID,
		bytes.NewReader(patchBody))
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var patched map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&patched)
	if resp.StatusCode != http.StatusOK || num(patched, "unhandledCount") != 0 {
		t.Fatalf("handled patch failed: %d %v", resp.StatusCode, patched)
	}

	// Re-import again: the handled state survives because the original
	// business result is reused.
	_, third := postImport(t, ts, payload)
	if third["reused"] != true || num(third, "unhandledCount") != 0 {
		t.Fatalf("state lost on replay: %v", third)
	}
}

func TestGetMissingImport(t *testing.T) {
	_, ts := newTestServer(t)
	resp, err := http.Get(ts.URL + "/api/v1/highcontrast/imports/ghost")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("want 404, got %d", resp.StatusCode)
	}
}

func num(m map[string]any, key string) int {
	v, ok := m[key].(float64)
	if !ok {
		return -1
	}
	return int(v)
}
