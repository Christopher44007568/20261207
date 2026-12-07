package server_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"testing"

	"slot-bubble-debugger/internal/server"
	"slot-bubble-debugger/internal/store"
)

func newTestServer(t *testing.T) (*server.Server, *httptest.Server) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	srv := server.New(st, nil, "127.0.0.1:0")
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return srv, ts
}

func doJSON(t *testing.T, method, url string, body any) (int, map[string]any) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var data map[string]any
	_ = json.Unmarshal(raw, &data)
	return res.StatusCode, data
}

func TestHealthAndVersionCompare(t *testing.T) {
	_, ts := newTestServer(t)
	status, health := doJSON(t, "GET", ts.URL+"/api/health", nil)
	if status != 200 || health["ok"] != true || health["localOnly"] != true {
		t.Fatalf("health wrong: %d %v", status, health)
	}
	status, vc := doJSON(t, "GET", ts.URL+"/api/version/compare?a=1&b=2", nil)
	if status != 200 || vc["relation"] != "older" || vc["compatible"] != true {
		t.Fatalf("compare wrong: %d %v", status, vc)
	}
	status, _ = doJSON(t, "GET", ts.URL+"/api/version/compare?a=abc&b=2", nil)
	if status != 400 {
		t.Fatalf("expected 400 for bad version, got %d", status)
	}
}

func TestLoopbackGuard(t *testing.T) {
	srv, _ := newTestServer(t)
	h := srv.Handler()
	for _, tc := range []struct {
		remote string
		want   int
	}{
		{"127.0.0.1:51234", 200},
		{"[::1]:51234", 200},
		{"203.0.113.9:51234", 403},
	} {
		req := httptest.NewRequest("GET", "/api/health", nil)
		req.RemoteAddr = tc.remote
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("RemoteAddr %s: expected %d, got %d body=%s", tc.remote, tc.want, rec.Code, rec.Body.String())
		}
	}
}

func TestImportGateRerunAndRun(t *testing.T) {
	_, ts := newTestServer(t)
	fixture, err := os.ReadFile(filepath.Join("testdata", "old-session-v1.json"))
	if err != nil {
		t.Fatal(err)
	}

	// Fixture endpoint serves the legacy v1 sample.
	res, err := http.Get(ts.URL + "/api/fixtures/old-v1")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("fixture status %d", res.StatusCode)
	}

	// Import the old data: version comparison + migration.
	req, _ := http.NewRequest("POST", ts.URL+"/api/imports", bytes.NewReader(fixture))
	req.Header.Set("Content-Type", "application/json")
	impRes, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	impRaw, _ := io.ReadAll(impRes.Body)
	impRes.Body.Close()
	if impRes.StatusCode != 201 {
		t.Fatalf("import status %d body %s", impRes.StatusCode, impRaw)
	}
	var imp struct {
		Import struct {
			ImportID      string `json:"importId"`
			SourceVersion int    `json:"sourceVersion"`
			Migrated      bool   `json:"migrated"`
		} `json:"import"`
		VersionCheck map[string]any `json:"versionCheck"`
		Bundle       map[string]any `json:"bundle"`
	}
	if err := json.Unmarshal(impRaw, &imp); err != nil {
		t.Fatal(err)
	}
	if imp.Import.ImportID != "IMP-0001" || imp.Import.SourceVersion != 1 || !imp.Import.Migrated {
		t.Fatalf("import record wrong: %+v", imp.Import)
	}
	if imp.VersionCheck["relation"] != "older" || imp.VersionCheck["migrated"] != true {
		t.Fatalf("version check wrong: %v", imp.VersionCheck)
	}
	if imp.Bundle["schemaVersion"] != float64(2) || imp.Bundle["sourceTaskNo"] != "OLD-SBD-20261120-007" {
		t.Fatalf("migrated bundle wrong: %v", imp.Bundle)
	}

	// Rerun gate: must verify version and allocate a NEW task number.
	status, gate := doJSON(t, "POST", ts.URL+"/api/tasks/prepare-rerun", map[string]any{
		"importId": imp.Import.ImportID,
	})
	if status != 201 {
		t.Fatalf("prepare-rerun status %d %v", status, gate)
	}
	taskNo, _ := gate["taskNo"].(string)
	if !regexp.MustCompile(`^SBD-\d{8}-\d{4}$`).MatchString(taskNo) {
		t.Fatalf("bad new task number %q", taskNo)
	}
	if gate["gate"] != "new_task_number_and_version_verified" {
		t.Fatalf("gate marker missing: %v", gate["gate"])
	}
	vc := gate["versionCheck"].(map[string]any)
	if vc["from"] != float64(1) || vc["to"] != float64(2) || vc["compatible"] != true {
		t.Fatalf("gate version check wrong: %v", vc)
	}
	task := gate["task"].(map[string]any)
	if task["kind"] != "rerun" || task["sourceTaskNo"] != "OLD-SBD-20261120-007" || task["importId"] != "IMP-0001" {
		t.Fatalf("rerun task linkage wrong: %v", task)
	}

	// Attach the replay result to the new task.
	status, runResp := doJSON(t, "POST", ts.URL+"/api/tasks/"+taskNo+"/runs", map[string]any{
		"replay": map[string]any{
			"order":    []string{"L-host", "L-slot", "L-target"},
			"steps":    9,
			"executed": 7,
			"skipped":  0,
			"summary":  "reordered replay",
		},
	})
	if status != 201 {
		t.Fatalf("add run status %d %v", status, runResp)
	}
	run := runResp["run"].(map[string]any)
	if run["runId"] != "RUN-0001" || run["taskNo"] != taskNo {
		t.Fatalf("run wrong: %v", run)
	}

	// Task detail shows completed status and the run.
	status, detail := doJSON(t, "GET", ts.URL+"/api/tasks/"+taskNo, nil)
	if status != 200 {
		t.Fatalf("get task status %d", status)
	}
	detailTask := detail["task"].(map[string]any)
	if detailTask["status"] != "completed" {
		t.Fatalf("task status = %v", detailTask["status"])
	}
	runs := detailTask["runs"].([]any)
	if len(runs) != 1 {
		t.Fatalf("expected one run, got %d", len(runs))
	}

	// State snapshot lists the import and task.
	status, state := doJSON(t, "GET", ts.URL+"/api/state", nil)
	if status != 200 {
		t.Fatalf("state status %d", status)
	}
	if len(state["tasks"].([]any)) != 1 || len(state["imports"].([]any)) != 1 {
		t.Fatalf("state counts wrong: %v", state)
	}
}

func TestPrepareRerunRejectsNewerVersionWithoutTask(t *testing.T) {
	_, ts := newTestServer(t)
	status, resp := doJSON(t, "POST", ts.URL+"/api/imports", map[string]any{
		"format": "slot-bubble-debug", "version": 99,
	})
	if status != 422 || resp["error"] != "version_mismatch" {
		t.Fatalf("expected 422 version_mismatch, got %d %v", status, resp)
	}
	status, gate := doJSON(t, "POST", ts.URL+"/api/tasks/prepare-rerun", map[string]any{
		"bundle": map[string]any{"format": "slot-bubble-debug", "version": 99},
	})
	if status != 422 {
		t.Fatalf("gate should reject newer version, got %d %v", status, gate)
	}
	status, state := doJSON(t, "GET", ts.URL+"/api/state", nil)
	if status != 200 || len(state["tasks"].([]any)) != 0 {
		t.Fatalf("no task number should be allocated on version failure: %v", state)
	}
}

func TestCompareRecords(t *testing.T) {
	_, ts := newTestServer(t)
	oldBundle := map[string]any{
		"format": "slot-bubble-debug", "version": 1,
		"event":     map[string]any{"type": "click"},
		"nodes":     []any{map[string]any{"id": "n0"}, map[string]any{"id": "n1"}},
		"listeners": []any{map[string]any{"id": "L1"}},
		"trace":     []any{map[string]any{"seq": 1}},
	}
	v2Bundle := map[string]any{
		"format": "slot-bubble-debug", "schemaVersion": 2,
		"event":     map[string]any{"type": "click"},
		"path":      []any{1, 2, 3},
		"listeners": []any{1, 2, 3, 4},
		"trace":     []any{1, 2, 3, 4, 5},
	}
	status, resp := doJSON(t, "POST", ts.URL+"/api/records/compare", map[string]any{
		"a": map[string]any{"bundle": oldBundle},
		"b": map[string]any{"bundle": v2Bundle},
	})
	if status != 200 {
		t.Fatalf("compare status %d %v", status, resp)
	}
	if resp["versionRelation"] != "a_older_than_b" {
		t.Fatalf("relation wrong: %v", resp["versionRelation"])
	}
	diff := resp["structureDiff"].(map[string]any)
	if diff["pathDelta"].(float64) != -1 || diff["listenerDelta"].(float64) != -3 || diff["traceDelta"].(float64) != -4 {
		t.Fatalf("structure diff wrong: %v", diff)
	}
}
