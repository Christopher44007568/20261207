package server_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"tableguard/internal/guard"
	"tableguard/internal/server"
	"tableguard/web"
)

type testEnv struct {
	t      *testing.T
	server *httptest.Server
	engine *guard.Engine
	client *http.Client
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	recorder := guard.NewRecorder()
	engine := guard.NewEngine(recorder, guard.NewMemoryTaskStore())
	registry := guard.NewScenarioRegistry()
	player := guard.NewScriptPlayer(registry)
	app := server.New(engine, player, registry, web.FS)
	ts := httptest.NewServer(app.Handler())
	t.Cleanup(ts.Close)
	return &testEnv{t: t, server: ts, engine: engine, client: ts.Client()}
}

func (e *testEnv) request(method, path string, body any) (int, map[string]any) {
	e.t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			e.t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, e.server.URL+path, reader)
	if err != nil {
		e.t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	response, err := e.client.Do(req)
	if err != nil {
		e.t.Fatalf("do request: %v", err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	var decoded map[string]any
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &decoded)
	}
	return response.StatusCode, decoded
}

func (e *testEnv) getRaw(path string) (int, string) {
	e.t.Helper()
	response, err := e.client.Get(e.server.URL + path)
	if err != nil {
		e.t.Fatalf("get %s: %v", path, err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	return response.StatusCode, string(raw)
}

func TestHealthAndEmbeddedWebAssets(t *testing.T) {
	env := newTestEnv(t)
	status, body := env.request(http.MethodGet, "/api/health", nil)
	if status != http.StatusOK || body["ok"] != true || body["feature"] != "大表格滚动性能守卫" {
		t.Fatalf("health wrong: status=%d body=%v", status, body)
	}
	status, html := env.getRaw("/")
	if status != http.StatusOK || !strings.Contains(html, "大表格滚动性能守卫") {
		t.Fatalf("index page wrong: status=%d len=%d", status, len(html))
	}
	for _, asset := range []string{"/styles.css", "/guard-core.js", "/table.js", "/app.js"} {
		status, raw := env.getRaw(asset)
		if status != http.StatusOK || len(raw) < 100 {
			t.Errorf("asset %s: status=%d len=%d", asset, status, len(raw))
		}
	}
}

func TestScenarioSwitchReturnsRecordsInCallOrder(t *testing.T) {
	env := newTestEnv(t)
	status, body := env.request(http.MethodGet, "/api/scenarios", nil)
	if status != http.StatusOK {
		t.Fatalf("list scenarios status=%d", status)
	}
	scenarios, ok := body["scenarios"].([]any)
	if !ok || len(scenarios) != 6 {
		t.Fatalf("scenarios count wrong: %v", body["scenarios"])
	}

	status, switched := env.request(http.MethodPost, "/api/scenario", map[string]string{"name": guard.ScenarioCancelResume})
	if status != http.StatusOK {
		t.Fatalf("switch status=%d body=%v", status, switched)
	}
	scenario := switched["scenario"].(map[string]any)
	if scenario["name"] != guard.ScenarioCancelResume {
		t.Fatalf("active scenario wrong: %v", scenario["name"])
	}
	records := scenario["records"].([]any)
	expectedActions := []string{"task.create", "task.stage", "task.stage", "task.cancel", "task.staged-retained", "task.resume", "task.stage", "task.complete"}
	if len(records) != len(expectedActions) {
		t.Fatalf("script length = %d, want %d", len(records), len(expectedActions))
	}
	for i, expected := range expectedActions {
		record := records[i].(map[string]any)
		if int(record["order"].(float64)) != i+1 || record["action"] != expected {
			t.Fatalf("record %d wrong: %v", i+1, record)
		}
	}

	// The cursor endpoint serves the same script one record per call in order.
	for i := 0; i < len(expectedActions); i++ {
		status, next := env.request(http.MethodPost, "/api/test/records/next", map[string]any{})
		if status != http.StatusOK {
			t.Fatalf("next status=%d", status)
		}
		record := next["record"].(map[string]any)
		if record["action"] != expectedActions[i] {
			t.Fatalf("cursor record %d action=%v want %s", i+1, record["action"], expectedActions[i])
		}
	}
	status, exhausted := env.request(http.MethodPost, "/api/test/records/next", map[string]any{})
	if status != http.StatusOK || exhausted["done"] != true || exhausted["record"] != nil {
		t.Fatalf("script should be exhausted: status=%d body=%v", status, exhausted)
	}

	// Switching scenario rewinds the cursor.
	if status, _ := env.request(http.MethodPost, "/api/scenario", map[string]string{"name": guard.ScenarioNormal}); status != http.StatusOK {
		t.Fatal("switch back to normal failed")
	}
	_, first := env.request(http.MethodPost, "/api/test/records/next", map[string]any{})
	if first["record"].(map[string]any)["action"] != "scenario.start" {
		t.Fatalf("cursor did not reset after switch: %v", first["record"])
	}

	status, bad := env.request(http.MethodPost, "/api/scenario", map[string]string{"name": "nope"})
	if status != http.StatusBadRequest || bad["error"] == nil {
		t.Fatalf("unknown scenario should 400: status=%d body=%v", status, bad)
	}
}

func TestCallRecordsAreOrderedAndInspectionEndpointsNotLogged(t *testing.T) {
	env := newTestEnv(t)
	env.request(http.MethodGet, "/api/health", nil)
	env.request(http.MethodGet, "/api/records", nil)
	env.request(http.MethodPost, "/api/scenario", map[string]string{"name": guard.ScenarioNormal})
	env.request(http.MethodGet, "/api/records", nil)

	status, body := env.request(http.MethodGet, "/api/records?limit=100", nil)
	if status != http.StatusOK {
		t.Fatalf("records status=%d", status)
	}
	records := body["records"].([]any)
	if len(records) < 1 {
		t.Fatal("expected call records")
	}
	var lastSeq float64
	for _, item := range records {
		record := item.(map[string]any)
		seq := record["seq"].(float64)
		if seq <= lastSeq {
			t.Fatalf("records not ordered: seq=%v after %v", seq, lastSeq)
		}
		lastSeq = seq
	}
	for _, item := range records {
		record := item.(map[string]any)
		if record["path"] == "/api/records" || record["path"] == "/api/health" {
			t.Fatalf("inspection call should not be logged: %v", record)
		}
	}
}
