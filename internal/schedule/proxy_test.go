package schedule

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func newTestServer(t *testing.T) (*Proxy, *httptest.Server) {
	t.Helper()
	proxy := NewProxy()
	server := httptest.NewServer(proxy.Handler())
	t.Cleanup(server.Close)
	return proxy, server
}

func getJSON(t *testing.T, server *httptest.Server, path string) (int, map[string]any, http.Header) {
	t.Helper()
	resp, err := http.Get(server.URL + path)
	if err != nil {
		t.Fatalf("GET %s: %v", path, err)
	}
	defer resp.Body.Close()
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	return resp.StatusCode, body, resp.Header
}

func TestHealthAndDescriptorTriple(t *testing.T) {
	_, server := newTestServer(t)
	status, body, headers := getJSON(t, server, "/api/health")
	if status != http.StatusOK || body["status"] != "ok" {
		t.Fatalf("health status=%d body=%v", status, body)
	}
	if headers.Get("X-Version") != Version {
		t.Fatalf("missing X-Version header: %v", headers)
	}

	status, desc, headers := getJSON(t, server, "/api/stages/multi-density")
	if status != http.StatusOK {
		t.Fatalf("descriptor status=%d", status)
	}
	if headers.Get("X-Stage-Id") != StageID || headers.Get("X-Data-Source") == "" {
		t.Fatalf("stage headers missing: %v", headers)
	}
	source, _ := desc["source"].(map[string]any)
	if source["id"] != PrimarySource().ID {
		t.Fatalf("source = %v", source)
	}
	if desc["version"] != Version || desc["failureNode"] == "" {
		t.Fatalf("identity triple incomplete: %v", desc)
	}
	fields, _ := desc["fieldSet"].([]any)
	if len(fields) != len(FixedFields) {
		t.Fatalf("fieldSet len = %d", len(fields))
	}
}

func TestDescriptorOmitVariantsAreIncomplete(t *testing.T) {
	_, server := newTestServer(t)
	for _, omit := range []string{"source", "version", "failureNode"} {
		status, desc, _ := getJSON(t, server, "/api/stages/multi-density?omit="+omit)
		if status != http.StatusOK {
			t.Fatalf("omit=%s status=%d", omit, status)
		}
		missing := ValidateDescriptor(decodeDescriptor(t, desc))
		if len(missing) != 1 || missing[0] != omit {
			t.Fatalf("omit=%s -> missing=%v", omit, missing)
		}
	}
}

func TestGridReturnsFixedFieldsAndDensityGeometry(t *testing.T) {
	_, server := newTestServer(t)
	for _, density := range []string{"compact", "standard", "loose", "bogus"} {
		path := "/api/stages/multi-density/grid"
		if density != "bogus" {
			path += "?density=" + density
		}
		status, body, headers := getJSON(t, server, path)
		if status != http.StatusOK {
			t.Fatalf("density=%s status=%d body=%v", density, status, body)
		}
		if headers.Get("X-Request-Id") == "" {
			t.Fatalf("density=%s missing X-Request-Id", density)
		}
		events, _ := body["events"].([]any)
		if len(events) != len(FixtureEvents()) {
			t.Fatalf("density=%s events=%d", density, len(events))
		}
		first, _ := events[0].(map[string]any)
		if len(first) != len(FixedFields) {
			t.Fatalf("event field count = %d want %d", len(first), len(FixedFields))
		}
		if body["version"] != Version || body["failureNode"] == "" {
			t.Fatalf("envelope identity incomplete")
		}
	}

	_, compact, _ := getJSON(t, server, "/api/stages/multi-density/grid?density=compact")
	_, loose, _ := getJSON(t, server, "/api/stages/multi-density/grid?density=loose")
	compactLayout := compact["layout"].(map[string]any)
	looseLayout := loose["layout"].(map[string]any)
	compactBlocks := compactLayout["blocks"].([]any)
	looseBlocks := looseLayout["blocks"].([]any)
	if len(compactBlocks) != len(looseBlocks) {
		t.Fatal("block count differs by density")
	}
	compactWidth := blockWidthFromResponse(t, compactBlocks, "evt-12")
	looseWidth := blockWidthFromResponse(t, looseBlocks, "evt-12")
	if compactWidth >= looseWidth {
		t.Fatalf("density scale not reflected: compact=%v loose=%v", compactWidth, looseWidth)
	}
}

func TestFailureInjectionReturnsFailureNode(t *testing.T) {
	_, server := newTestServer(t)
	status, body, _ := getJSON(t, server, "/api/stages/multi-density/grid?fail=build-layout")
	if status != http.StatusInternalServerError {
		t.Fatalf("fail status = %d want 500", status)
	}
	if body["failureNode"] != "build-layout" || body["atStep"] != "build-layout" {
		t.Fatalf("error body missing failure node: %v", body)
	}
	if body["code"] != "NODE_FAILURE" {
		t.Fatalf("code = %v", body["code"])
	}
}

func TestRemoveSourceArchivesAccessAndResetRestores(t *testing.T) {
	proxy, server := newTestServer(t)

	status, body, _ := getJSON(t, server, "/api/sources")
	if status != http.StatusOK || len(body["sources"].([]any)) != 3 {
		t.Fatalf("initial sources = %v status=%d", body, status)
	}

	req, _ := http.NewRequest(http.MethodPost, server.URL+"/api/sources/src-sched-fixture/remove", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var removedBody map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&removedBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("remove status = %d", resp.StatusCode)
	}
	removed, _ := removedBody["removed"].(map[string]any)
	if removed["id"] != PrimarySource().ID {
		t.Fatalf("removed = %v", removed)
	}
	if len(proxy.Sources()) != 2 {
		t.Fatalf("registry after remove = %d", len(proxy.Sources()))
	}

	status, grid, _ := getJSON(t, server, "/api/stages/multi-density/grid")
	if status != http.StatusGone || grid["code"] != "SOURCE_REMOVED" {
		t.Fatalf("grid after removal status=%d body=%v", status, grid)
	}
	status, desc, _ := getJSON(t, server, "/api/stages/multi-density")
	if status != http.StatusOK {
		t.Fatalf("descriptor after removal status=%d", status)
	}
	source := desc["source"].(map[string]any)
	if source["removed"] != true {
		t.Fatalf("descriptor source should carry removed=true: %v", source)
	}
	if missing := ValidateDescriptor(decodeDescriptor(t, desc)); len(missing) != 0 {
		t.Fatalf("removed source descriptor still must carry triple, missing=%v", missing)
	}

	// Removing again is a 404.
	req, _ = http.NewRequest(http.MethodDelete, server.URL+"/api/sources/src-sched-fixture", nil)
	resp, _ = http.DefaultClient.Do(req)
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("second remove status = %d want 404", resp.StatusCode)
	}

	// Reset restores the fixed source and grid.
	req, _ = http.NewRequest(http.MethodPost, server.URL+"/api/reset", nil)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("reset status = %d", resp.StatusCode)
	}
	status, grid, _ = getJSON(t, server, "/api/stages/multi-density/grid")
	if status != http.StatusOK || len(grid["events"].([]any)) != len(FixtureEvents()) {
		t.Fatalf("grid after reset status=%d events=%v", status, grid["events"])
	}
}

func decodeDescriptor(t *testing.T, body map[string]any) StageDescriptor {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	var desc StageDescriptor
	if err := json.Unmarshal(raw, &desc); err != nil {
		t.Fatal(err)
	}
	return desc
}

func blockWidthFromResponse(t *testing.T, blocks []any, id string) float64 {
	t.Helper()
	for _, item := range blocks {
		block := item.(map[string]any)
		if block["eventId"] == id {
			return block["width"].(float64)
		}
	}
	t.Fatalf("block %s not found", id)
	return 0
}
