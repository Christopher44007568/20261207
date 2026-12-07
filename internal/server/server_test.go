package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func newTestServer(t *testing.T) (*Server, *httptest.Server) {
	t.Helper()
	s, err := New()
	if err != nil {
		t.Fatalf("New server: %v", err)
	}
	ts := httptest.NewServer(s.Handler())
	t.Cleanup(ts.Close)
	return s, ts
}

func doJSON(t *testing.T, method, url string, body any) (int, map[string]any, string) {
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
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request %s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var decoded map[string]any
	_ = json.Unmarshal(raw, &decoded)
	return resp.StatusCode, decoded, string(raw)
}

func TestHealthTargetsAndStaticPages(t *testing.T) {
	_, ts := newTestServer(t)
	code, health, _ := doJSON(t, "GET", ts.URL+"/api/health", nil)
	if code != 200 || health["ok"] != true {
		t.Fatalf("health wrong: %d %v", code, health)
	}
	code, targets, _ := doJSON(t, "GET", ts.URL+"/api/targets", nil)
	if code != 200 {
		t.Fatalf("targets status %d", code)
	}
	cat := targets
	rawTargets, _ := json.Marshal(cat["targets"])
	var list []map[string]any
	if err := json.Unmarshal(rawTargets, &list); err != nil || len(list) != 12 {
		t.Fatalf("catalog should embed 12 targets, got %d err=%v", len(list), err)
	}

	resp, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	idx, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 || !strings.Contains(string(idx), "/js/app.js") {
		t.Fatalf("editor index should reference app.js: status=%d", resp.StatusCode)
	}

	resp2, err := http.Get(ts.URL + "/normal")
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	normal, _ := io.ReadAll(resp2.Body)
	if resp2.StatusCode != 200 || !strings.Contains(string(normal), "/normal.js") || strings.Contains(string(normal), "app.js") {
		t.Fatalf("/normal must be the standalone normal page without editor bundle")
	}

	resp3, err := http.Get(ts.URL + "/styles.css")
	if err != nil {
		t.Fatal(err)
	}
	defer resp3.Body.Close()
	if resp3.StatusCode != 200 {
		t.Fatalf("styles.css status %d", resp3.StatusCode)
	}
}

func TestThemeImportAtomicRollback(t *testing.T) {
	_, ts := newTestServer(t)

	code, before, _ := doJSON(t, "GET", ts.URL+"/api/theme", nil)
	if code != 200 {
		t.Fatal(code)
	}
	beforeTheme := before["theme"].(map[string]any)
	if int(beforeTheme["version"].(float64)) != 1 {
		t.Fatalf("baseline version should be 1, got %v", beforeTheme["version"])
	}

	bad := map[string]any{
		"schema":  "focus-outline-theme/v1",
		"version": 2,
		"outlines": map[string]any{
			"light": map[string]any{"color": "not-color", "width": 3, "style": "solid", "offset": 2},
			"dark":  map[string]any{"color": "#58a6ff", "width": 3, "style": "solid", "offset": 2},
			"hc":    map[string]any{"color": "#ffe500", "width": 3, "style": "solid", "offset": 2},
		},
	}
	code, badResp, _ := doJSON(t, "POST", ts.URL+"/api/theme/import", bad)
	if code != 422 {
		t.Fatalf("invalid import should be 422, got %d", code)
	}
	errBody := badResp["error"].(map[string]any)
	if errBody["code"] != "THEME_VALIDATION_FAILED" || !strings.Contains(errBody["message"].(string), "旧值已恢复") {
		t.Fatalf("error should explain rollback: %v", errBody)
	}
	fieldErrors := badResp["fieldErrors"].([]any)
	if len(fieldErrors) == 0 {
		t.Fatal("expected field errors with coordinates")
	}

	code, after, _ := doJSON(t, "GET", ts.URL+"/api/theme", nil)
	afterTheme := after["theme"].(map[string]any)
	if int(afterTheme["version"].(float64)) != 1 {
		t.Fatalf("failed import must keep old version, got %v", afterTheme["version"])
	}
	light := afterTheme["outlines"].(map[string]any)["light"].(map[string]any)
	if light["color"] != "#0969da" {
		t.Fatalf("old outline color must be restored/untouched, got %v", light["color"])
	}

	good := map[string]any{
		"schema":  "focus-outline-theme/v1",
		"version": 7,
		"outlines": map[string]any{
			"light": map[string]any{"color": "#123456", "width": 4, "style": "dashed", "offset": 3},
			"dark":  map[string]any{"color": "#abcdef", "width": 4, "style": "dashed", "offset": 3},
			"hc":    map[string]any{"color": "#ffff00", "width": 4, "style": "dashed", "offset": 3},
		},
	}
	code, okResp, _ := doJSON(t, "POST", ts.URL+"/api/theme/import", good)
	if code != 200 || okResp["applied"] != true {
		t.Fatalf("valid import should apply: %d %v", code, okResp)
	}
	code, got, _ := doJSON(t, "GET", ts.URL+"/api/theme", nil)
	gotLight := got["theme"].(map[string]any)["outlines"].(map[string]any)["light"].(map[string]any)
	if gotLight["color"] != "#123456" || int(gotLight["width"].(float64)) != 4 {
		t.Fatalf("new theme not stored: %v", gotLight)
	}
}

func TestFocusRoundRecoveryOverHTTP(t *testing.T) {
	_, ts := newTestServer(t)

	cfg := map[string]any{"delayMs": 0, "fault": map[string]any{"mode": "off"}}
	if code, _, _ := doJSON(t, "POST", ts.URL+"/api/focus-rounds/config", cfg); code != 200 {
		t.Fatalf("config set failed")
	}

	create := map[string]any{
		"selection":     map[string]any{"objectId": "cmp-tabs"},
		"filters":       map[string]any{"kinds": []string{"composite"}, "focusableOnly": true},
		"sourceVersion": "v7",
		"mode":          "light",
		"outline":       map[string]any{"color": "#0969da", "width": 3, "style": "solid", "offset": 2},
		"delayMs":       0,
		"fault":         map[string]any{"mode": "fail-once", "atSeq": 2, "code": "FOCUS_RING_OCCLUDED", "reason": "悬浮条遮挡焦点环"},
	}
	code, roundResp, _ := doJSON(t, "POST", ts.URL+"/api/focus-rounds", create)
	if code != 201 {
		t.Fatalf("create round status %d %v", code, roundResp)
	}
	round := roundResp
	id := round["id"].(string)
	planned := round["planned"].([]any)
	if len(planned) != 4 || round["sourceVersion"] != "v7" {
		t.Fatalf("expected 4 composite targets and source v7, got %d %v", len(planned), round["sourceVersion"])
	}

	obs := map[string]any{"focused": true, "outlineColor": "#0969da", "outlineWidth": 3, "outlineStyle": "solid", "outlineOffset": 2, "ratioSurface": 5.9, "occlusionPct": 0}
	opBody := func(seq int, attempt int) map[string]any {
		return map[string]any{"seq": seq, "attempt": attempt, "sourceVersion": "v7", "observation": obs}
	}
	if code, _, raw := doJSON(t, "POST", ts.URL+"/api/focus-rounds/"+id+"/ops", opBody(1, 1)); code != 200 {
		t.Fatalf("op1 should pass: %d %s", code, raw)
	}
	code, failResp, raw := doJSON(t, "POST", ts.URL+"/api/focus-rounds/"+id+"/ops", opBody(2, 1))
	if code != 502 {
		t.Fatalf("fault op should return 502, got %d: %s", code, raw)
	}
	errObj := failResp["error"].(map[string]any)
	if errObj["code"] != "FOCUS_RING_OCCLUDED" || !strings.Contains(errObj["reason"].(string), "遮挡") {
		t.Fatalf("exception must carry reason: %v", errObj)
	}
	ep := errObj["errorPoint"].(map[string]any)
	if ep["coordinate"] == "" || ep["targetId"] == nil {
		t.Fatalf("error point needs coordinate/target: %v", ep)
	}
	failedRound := failResp["round"].(map[string]any)
	if failedRound["status"] != "failed" {
		t.Fatalf("round should be failed: %v", failedRound["status"])
	}

	code, recResp, _ := doJSON(t, "POST", ts.URL+"/api/focus-rounds/"+id+"/recover", map[string]any{"strategy": "retry"})
	if code != 200 || recResp["round"].(map[string]any)["status"] != "running" {
		t.Fatalf("recover should resume: %d %v", code, recResp)
	}
	if code, _, raw := doJSON(t, "POST", ts.URL+"/api/focus-rounds/"+id+"/ops", opBody(2, 2)); code != 200 {
		t.Fatalf("retry op2 should pass after fail-once: %d %s", code, raw)
	}
	for _, seq := range []int{3, 4} {
		if code, _, raw := doJSON(t, "POST", ts.URL+"/api/focus-rounds/"+id+"/ops", opBody(seq, 1)); code != 200 {
			t.Fatalf("op%d should pass: %d %s", seq, code, raw)
		}
	}
	code, finalResp, _ := doJSON(t, "GET", ts.URL+"/api/focus-rounds/"+id, nil)
	final := finalResp
	if final["status"] != "recovered" {
		t.Fatalf("final round status should be recovered, got %v", final["status"])
	}
	ops := final["ops"].([]any)
	if len(ops) != 5 {
		t.Fatalf("ledger should keep 5 op rows (4 seqs + 1 retry), got %d", len(ops))
	}
	for _, o := range ops {
		row := o.(map[string]any)
		if row["sourceVersion"] == "" {
			t.Fatalf("every op row needs sourceVersion: %v", row)
		}
	}
	code, ledgerResp, _ := doJSON(t, "GET", ts.URL+"/api/audit/ledger", nil)
	if code != 200 || len(ledgerResp["ledger"].([]any)) < 5 {
		t.Fatalf("global ledger should contain rows: %d %v", code, ledgerResp)
	}

	code, listResp, _ := doJSON(t, "GET", ts.URL+"/api/focus-rounds", nil)
	if code != 200 || len(listResp["rounds"].([]any)) != 1 {
		t.Fatalf("round list should contain the round: %d", code)
	}
}

func TestRoundRecoverOnHealthyRoundConflicts(t *testing.T) {
	_, ts := newTestServer(t)
	create := map[string]any{"filters": map[string]any{"kinds": []string{"link"}}, "delayMs": 0, "fault": map[string]any{"mode": "off"}}
	_, roundResp, _ := doJSON(t, "POST", ts.URL+"/api/focus-rounds", create)
	id := roundResp["id"].(string)
	code, _, _ := doJSON(t, "POST", ts.URL+"/api/focus-rounds/"+id+"/recover", map[string]any{"strategy": "retry"})
	if code != 409 {
		t.Fatalf("recover without failure should 409, got %d", code)
	}
	code, _, _ = doJSON(t, "GET", ts.URL+"/api/focus-rounds/missing", nil)
	if code != 404 {
		t.Fatalf("missing round should 404, got %d", code)
	}
}
