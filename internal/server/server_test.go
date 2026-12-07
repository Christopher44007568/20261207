package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

type testEnvelope struct {
	APIVersion string          `json:"apiVersion"`
	Data       json.RawMessage `json:"data"`
	Error      *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func doRequest(t *testing.T, baseURL, method, path string, body any) (int, testEnvelope, map[string]any) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(payload)
	}
	request, err := http.NewRequest(method, baseURL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	var envelope testEnvelope
	if err := json.Unmarshal(raw, &envelope); err != nil {
		t.Fatalf("invalid JSON %s: %s", path, string(raw))
	}
	data := map[string]any{}
	if len(envelope.Data) > 0 {
		if err := json.Unmarshal(envelope.Data, &data); err != nil {
			t.Fatal(err)
		}
	}
	return response.StatusCode, envelope, data
}

func mapValue(t *testing.T, data map[string]any, key string) map[string]any {
	t.Helper()
	value, ok := data[key].(map[string]any)
	if !ok {
		t.Fatalf("%s is not object: %#v", key, data[key])
	}
	return value
}

func TestHTTPEndToEndReadingMarkerFlow(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "state.json")
	application := New("../../web", statePath)
	server := httptest.NewServer(application.Handler())
	defer server.Close()

	status, envelope, data := doRequest(t, server.URL, http.MethodGet, "/healthz", nil)
	if status != http.StatusOK || envelope.APIVersion != APIVersion || data["ok"] != true {
		t.Fatalf("health status=%d envelope=%+v data=%v", status, envelope, data)
	}

	indexResponse, err := http.Get(server.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	indexBody, _ := io.ReadAll(indexResponse.Body)
	indexResponse.Body.Close()
	if indexResponse.StatusCode != http.StatusOK || !strings.Contains(string(indexBody), "data-testid=\"doc-view\"") {
		t.Fatalf("index status=%d body missing console", indexResponse.StatusCode)
	}
	appJS, err := http.Get(server.URL + "/js/app.js")
	if err != nil {
		t.Fatal(err)
	}
	appJS.Body.Close()
	if appJS.StatusCode != http.StatusOK {
		t.Fatalf("app.js status = %d", appJS.StatusCode)
	}

	_, _, state := doRequest(t, server.URL, http.MethodGet, "/api/state", nil)
	document := mapValue(t, state, "document")
	paragraphs := document["paragraphs"].([]any)
	if len(paragraphs) != 25 {
		t.Fatalf("paragraphs = %d", len(paragraphs))
	}

	_, _, sessionData := doRequest(t, server.URL, http.MethodPost, "/api/markers/sessions", map[string]any{})
	session := mapValue(t, sessionData, "session")
	sessionID := session["id"].(string)
	_, _, draftData := doRequest(t, server.URL, http.MethodPost,
		"/api/markers/sessions/"+sessionID+"/drafts/p-ch1-02",
		map[string]any{"status": "review", "note": "我的编辑"})
	if mapValue(t, draftData, "session")["drafts"].(map[string]any)["p-ch1-02"] == nil {
		t.Fatal("draft not stored in session")
	}

	_, _, runData := doRequest(t, server.URL, http.MethodPost, "/api/simulator/run", map[string]any{})
	run := mapValue(t, runData, "run")
	runID := run["id"].(string)
	if len(runData["successBranches"].([]any)) != 2 || len(runData["failedBranches"].([]any)) != 2 {
		t.Fatalf("initial classes = %#v", runData)
	}

	_, _, retryData := doRequest(t, server.URL, http.MethodPost, "/api/simulator/runs/"+runID+"/retry", map[string]any{})
	retryRun := mapValue(t, retryData, "run")
	retryResults := retryRun["results"].([]any)
	if len(retryResults) != 2 {
		t.Fatalf("retry results = %d", len(retryResults))
	}
	for _, rawResult := range retryResults {
		result := rawResult.(map[string]any)
		if result["state"] != "success" {
			t.Fatalf("retry branch state = %v", result["state"])
		}
	}
	if len(retryData["failedBranches"].([]any)) != 0 {
		t.Fatal("retry response still has failed branches")
	}

	_, _, mergeData := doRequest(t, server.URL, http.MethodPost, "/api/markers/merge/probe", map[string]any{
		"sessionId":   sessionID,
		"paragraphId": "p-ch1-02",
		"editor":      map[string]any{"status": "review", "note": "我的编辑"},
		"incoming":    map[string]any{"status": "skipped", "note": "后台值"},
	})
	conflict := mapValue(t, mergeData, "conflict")
	conflictID := conflict["id"].(string)
	if conflict["paragraphId"] != "p-ch1-02" || !strings.Contains(conflict["reason"].(string), "status") {
		t.Fatalf("conflict = %+v", conflict)
	}
	_, _, resolvedData := doRequest(t, server.URL, http.MethodPost,
		"/api/markers/conflicts/"+conflictID+"/resolve", map[string]any{"choice": "editor"})
	if mapValue(t, resolvedData, "conflict")["resolution"] != "editor" {
		t.Fatal("conflict not resolved as editor")
	}

	_, _, commitData := doRequest(t, server.URL, http.MethodPost,
		"/api/markers/sessions/"+sessionID+"/commit", map[string]any{})
	if commitData["committed"].(float64) != 1 {
		t.Fatalf("committed = %v", commitData["committed"])
	}
	_, _, stateAfterCommit := doRequest(t, server.URL, http.MethodGet, "/api/state", nil)
	marks := stateAfterCommit["marks"].([]any)
	var p102 map[string]any
	for _, rawMark := range marks {
		mark := rawMark.(map[string]any)
		if mark["paragraphId"] == "p-ch1-02" {
			p102 = mark
		}
	}
	if p102 == nil || p102["status"] != "review" || p102["note"] != "我的编辑" {
		t.Fatalf("p-ch1-02 after commit = %+v", p102)
	}

	_, _, checkpointData := doRequest(t, server.URL, http.MethodPost, "/api/checkpoints", map[string]any{"label": "HTTP 检查点"})
	checkpoint := mapValue(t, checkpointData, "checkpoint")
	checkpointID := checkpoint["id"].(string)
	_, _, rollbackData := doRequest(t, server.URL, http.MethodPost,
		"/api/checkpoints/"+checkpointID+"/rollback", map[string]any{})
	if mapValue(t, rollbackData, "rollback")["checkpointId"] != checkpointID {
		t.Fatalf("rollback data = %+v", rollbackData)
	}

	_, _, importData := doRequest(t, server.URL, http.MethodPost, "/api/markers/legacy-import", map[string]any{})
	report := mapValue(t, importData, "report")
	if report["remapped"].(float64) != 1 || report["orphaned"].(float64) != 1 {
		t.Fatalf("legacy report = %+v", report)
	}
	pending := importData["pending"].([]any)
	if len(pending) != 1 || pending[0].(map[string]any)["paragraphId"] != "legacy:lost-9001" {
		t.Fatalf("import pending = %+v", pending)
	}

	status, _, deleteData := doRequest(t, server.URL, http.MethodDelete, "/api/document/paragraphs/p-ch1-03", nil)
	if status != http.StatusOK {
		t.Fatalf("delete status = %d", status)
	}
	deletedPending := deleteData["pending"].([]any)
	pendingIDs := map[string]bool{}
	for _, rawItem := range deletedPending {
		pendingIDs[rawItem.(map[string]any)["paragraphId"].(string)] = true
	}
	if !pendingIDs["legacy:lost-9001"] || !pendingIDs["p-ch1-03"] {
		t.Fatalf("pending ids = %v", pendingIDs)
	}

	missingStatus, missingEnvelope, _ := doRequest(t, server.URL, http.MethodGet, "/api/simulator/runs/run-missing", nil)
	if missingStatus != http.StatusNotFound || missingEnvelope.Error == nil || missingEnvelope.Error.Code != "NOT_FOUND" {
		t.Fatalf("missing run status=%d envelope=%+v", missingStatus, missingEnvelope)
	}

	reloaded := New("", statePath)
	reloadedMark, ok := reloaded.store.Mark("p-ch1-02")
	if !ok || reloadedMark.Status != "review" {
		t.Fatalf("persisted p-ch1-02 = %+v ok=%v", reloadedMark, ok)
	}
	if len(reloaded.store.Pending()) != 2 {
		t.Fatalf("persisted pending = %d, want 2", len(reloaded.store.Pending()))
	}
}
