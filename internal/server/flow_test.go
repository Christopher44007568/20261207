package server_test

import (
	"net/http"
	"testing"
)

func TestHTTPFullGuardClauseFlow(t *testing.T) {
	env := newTestEnv(t)

	// Dataset is present and stable.
	status, info := env.request(http.MethodGet, "/api/table/info", nil)
	if status != http.StatusOK || int(info["totalRows"].(float64)) != 10000 {
		t.Fatalf("table info wrong: %d %v", status, info)
	}
	status, rowsBody := env.request(http.MethodGet, "/api/table/rows?from=7&limit=1", nil)
	if status != http.StatusOK {
		t.Fatalf("rows status=%d", status)
	}
	rows := rowsBody["rows"].([]any)
	if len(rows) != 1 || int(rows[0].(map[string]any)["index"].(float64)) != 7 {
		t.Fatalf("row window wrong: %v", rowsBody)
	}

	// Selection is established before degradation.
	status, selBody := env.request(http.MethodPost, "/api/table/selection", map[string]any{"indices": []int{7, 42}})
	if status != http.StatusOK {
		t.Fatalf("selection status=%d body=%v", status, selBody)
	}
	selection := selBody["selection"].([]any)
	if len(selection) != 2 || selection[0].(float64) != 7 || selection[1].(float64) != 42 {
		t.Fatalf("selection wrong: %v", selection)
	}

	// One scroll gesture with several samples settles once.
	status, begin := env.request(http.MethodPost, "/api/guard/scroll/begin", map[string]any{
		"anchor":   map[string]any{"firstVisibleIndex": 120, "scrollTop": 4080, "viewportHeight": 560, "rowHeight": 34},
		"keyboard": map[string]any{"focusedRow": 123, "activeCell": "name"},
	})
	if status != http.StatusOK {
		t.Fatalf("begin status=%d", status)
	}
	scrollID := begin["scrollId"].(string)
	for _, sample := range []map[string]any{
		{"renderCalls": 40, "visibleNodes": 40, "inputLatencyMs": 8},
		{"renderCalls": 90, "visibleNodes": 80, "inputLatencyMs": 20},
		{"renderCalls": 260, "visibleNodes": 120, "inputLatencyMs": 48},
	} {
		payload := map[string]any{"scrollId": scrollID}
		for key, value := range sample {
			payload[key] = value
		}
		status, sampleAck := env.request(http.MethodPost, "/api/guard/scroll/sample", payload)
		if status != http.StatusOK {
			t.Fatalf("sample status=%d body=%v", status, sampleAck)
		}
	}

	status, settled := env.request(http.MethodPost, "/api/guard/scroll/finish", map[string]any{"scrollId": scrollID})
	if status != http.StatusOK {
		t.Fatalf("finish status=%d body=%v", status, settled)
	}
	metric := settled["metric"].(map[string]any)
	if metric["renderCalls"].(float64) != 260 || metric["visibleNodes"].(float64) != 120 || metric["inputLatencyMs"].(float64) != 48 {
		t.Fatalf("settled metric wrong: %v", metric)
	}
	plan := settled["plan"].(map[string]any)
	if plan["active"] != false || plan["mode"] != "full" {
		t.Fatalf("strict off must not degrade: %v", plan)
	}

	// Enabling strict re-evaluates and degrades non-critical draws only.
	status, strictOn := env.request(http.MethodPost, "/api/guard/strict", map[string]any{"enabled": true})
	if status != http.StatusOK {
		t.Fatalf("strict on status=%d", status)
	}
	degradedPlan := strictOn["plan"].(map[string]any)
	if degradedPlan["active"] != true || degradedPlan["mode"] != "degraded" {
		t.Fatalf("strict over budget must degrade: %v", degradedPlan)
	}
	disabled := degradedPlan["disabledDraws"].([]any)
	if len(disabled) == 0 {
		t.Fatal("disabledDraws must be non-empty")
	}
	if int(degradedPlan["dataRows"].(float64)) != 10000 || degradedPlan["dataRetained"] != true {
		t.Fatalf("data must be retained: %v", degradedPlan)
	}
	planSelection := degradedPlan["selection"].([]any)
	if len(planSelection) != 2 || planSelection[0].(float64) != 7 || planSelection[1].(float64) != 42 {
		t.Fatalf("selection must survive degradation: %v", planSelection)
	}

	// Data and selection endpoints still reflect the untouched state.
	status, selAfter := env.request(http.MethodPost, "/api/table/selection", map[string]any{"indices": []int{7, 42}})
	if status != http.StatusOK {
		t.Fatalf("selection after degrade status=%d", status)
	}
	if len(selAfter["selection"].([]any)) != 2 {
		t.Fatalf("selection lost during degradation: %v", selAfter)
	}
	status, row7 := env.request(http.MethodGet, "/api/table/rows?from=7&limit=1", nil)
	if status != http.StatusOK || len(row7["rows"].([]any)) != 1 {
		t.Fatalf("row data unavailable during degradation: %d %v", status, row7)
	}

	// Exiting strict restores anchor/keyboard/selection and starts a new run.
	status, strictOff := env.request(http.MethodPost, "/api/guard/strict", map[string]any{"enabled": false})
	if status != http.StatusOK {
		t.Fatalf("strict off status=%d", status)
	}
	if strictOff["mode"] != "full" {
		t.Fatalf("full interaction not restored: %v", strictOff)
	}
	restore := strictOff["restore"].(map[string]any)
	anchor := restore["anchor"].(map[string]any)
	keyboard := restore["keyboard"].(map[string]any)
	if anchor["firstVisibleIndex"].(float64) != 120 || anchor["scrollTop"].(float64) != 4080 {
		t.Fatalf("anchor not restored: %v", anchor)
	}
	if keyboard["focusedRow"].(float64) != 123 {
		t.Fatalf("keyboard position not restored: %v", keyboard)
	}
	run := strictOff["run"].(map[string]any)
	if int(run["version"].(float64)) != 2 || run["runId"] != "run-2" {
		t.Fatalf("re-measure run wrong: %v", run)
	}

	// Every rerun version-checks results; late results are isolated.
	status, rerun := env.request(http.MethodPost, "/api/guard/rerun", map[string]any{"reason": "test"})
	if status != http.StatusOK || int(rerun["version"].(float64)) != 3 {
		t.Fatalf("rerun wrong: %d %v", status, rerun)
	}
	status, staleAck := env.request(http.MethodPost, "/api/guard/result", map[string]any{"version": 2})
	if status != http.StatusOK || staleAck["isolated"] != true || staleAck["reason"] != "version_mismatch" {
		t.Fatalf("stale result should isolate: %d %v", status, staleAck)
	}
	status, currentAck := env.request(http.MethodPost, "/api/guard/result", map[string]any{"version": 3, "source": "test"})
	if status != http.StatusOK || currentAck["accepted"] != true {
		t.Fatalf("current result should accept: %d %v", status, currentAck)
	}
	status, lateBody := env.request(http.MethodGet, "/api/guard/late", nil)
	if status != http.StatusOK || len(lateBody["late"].([]any)) != 1 {
		t.Fatalf("late bucket wrong: %d %v", status, lateBody)
	}

	// The ordered log contains the key domain events in sequence.
	status, recordsBody := env.request(http.MethodGet, "/api/records?action=scroll.settled", nil)
	if status != http.StatusOK || len(recordsBody["records"].([]any)) != 1 {
		t.Fatalf("exactly one settled record expected: %v", recordsBody)
	}
}

func TestHTTPTaskCancelStagedIdentityAndResume(t *testing.T) {
	env := newTestEnv(t)

	status, created := env.request(http.MethodPost, "/api/guard/tasks", map[string]any{"kind": "measure", "total": 4})
	if status != http.StatusCreated {
		t.Fatalf("create task status=%d body=%v", status, created)
	}
	taskID := created["taskId"].(string)

	status, advanced := env.request(http.MethodPost, `/api/guard/tasks/`+taskID+`/advance`, map[string]any{"count": 2})
	if status != http.StatusOK {
		t.Fatalf("advance status=%d", status)
	}
	if int(advanced["cursor"].(float64)) != 2 {
		t.Fatalf("cursor wrong: %v", advanced)
	}

	status, canceled := env.request(http.MethodPost, `/api/guard/tasks/`+taskID+`/cancel`, map[string]any{})
	if status != http.StatusOK || canceled["status"] != "canceled" {
		t.Fatalf("cancel wrong: %d %v", status, canceled)
	}

	status, staged := env.request(http.MethodGet, `/api/guard/tasks/`+taskID+`/staged`, nil)
	if status != http.StatusOK {
		t.Fatalf("staged status=%d", status)
	}
	stagedRecords := staged["records"].([]any)
	if len(stagedRecords) != 2 || staged["taskId"] != taskID {
		t.Fatalf("staged view wrong: %v", staged)
	}
	for _, item := range stagedRecords {
		record := item.(map[string]any)
		if record["taskId"] != taskID {
			t.Fatalf("staged record missing task identity: %v", record)
		}
	}

	// Staging into a canceled task conflicts.
	status, conflict := env.request(http.MethodPost, `/api/guard/tasks/`+taskID+`/stage`,
		map[string]any{"kind": "checkpoint", "records": []map[string]any{{"x": 1}}})
	if status != http.StatusConflict {
		t.Fatalf("stage after cancel should 409, got %d body=%v", status, conflict)
	}

	status, resumed := env.request(http.MethodPost, `/api/guard/tasks/`+taskID+`/resume`, map[string]any{})
	if status != http.StatusOK || resumed["status"] != "running" {
		t.Fatalf("resume wrong: %d %v", status, resumed)
	}
	status, done := env.request(http.MethodPost, `/api/guard/tasks/`+taskID+`/advance`, map[string]any{"count": 2})
	if status != http.StatusOK || done["status"] != "completed" || int(done["cursor"].(float64)) != 4 {
		t.Fatalf("complete wrong: %d %v", status, done)
	}

	status, _ = env.request(http.MethodGet, "/api/guard/tasks/task-9999/staged", nil)
	if status != http.StatusNotFound {
		t.Fatalf("unknown task should 404, got %d", status)
	}
}

func TestHTTPBadRequests(t *testing.T) {
	env := newTestEnv(t)
	status, body := env.request(http.MethodPost, "/api/guard/scroll/finish", map[string]any{"scrollId": "scroll-missing"})
	if status != http.StatusNotFound || body["error"] == nil {
		t.Fatalf("missing scroll should 404: %d %v", status, body)
	}
	status, body = env.request(http.MethodPost, "/api/table/selection", map[string]any{"indices": []int{100000}})
	if status != http.StatusBadRequest || body["error"] == nil {
		t.Fatalf("bad selection should 400: %d %v", status, body)
	}
	status, body = env.request(http.MethodPost, "/api/scenario", map[string]string{"name": "unknown"})
	if status != http.StatusBadRequest {
		t.Fatalf("unknown scenario should 400: %d", status)
	}
}
