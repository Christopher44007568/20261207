package mockapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestMissingSampleStaysNull(t *testing.T) {
	server := httptest.NewServer(NewHandler())
	defer server.Close()

	selectScenario(t, server.URL, "missing")
	session := createTestSession(t, server.URL, "catalog")
	started := time.Now()
	raw := sampleRequestJSON(t, server.URL, session, "missing-1")
	if elapsed := time.Since(started); elapsed < 800*time.Millisecond {
		t.Fatalf("expected mock response delay, got %s", elapsed)
	}
	if !strings.Contains(raw, `"sampled":false`) || !strings.Contains(raw, `"value":null`) {
		t.Fatalf("missing sample must serialize as sampled=false and value=null: %s", raw)
	}

	var result Result
	if err := json.Unmarshal([]byte(raw), &result); err != nil {
		t.Fatal(err)
	}
	if result.InputLatency.Sampled || result.InputLatency.Value != nil {
		t.Fatalf("input latency should be unsampled: %+v", result.InputLatency)
	}
	if result.LongTask.DurationMs.Sampled || result.LongTask.DurationMs.Value != nil {
		t.Fatalf("long task should be unsampled: %+v", result.LongTask)
	}
	if !result.Immutable || result.Revision != 1 {
		t.Fatalf("result should be immutable revision 1: %+v", result)
	}
}

func TestZeroSampleStaysZero(t *testing.T) {
	server := httptest.NewServer(NewHandler())
	defer server.Close()

	selectScenario(t, server.URL, "zero")
	session := createTestSession(t, server.URL, "checkout")
	raw := sampleRequestJSON(t, server.URL, session, "zero-1")
	if !strings.Contains(raw, `"sampled":true`) || !strings.Contains(raw, `"value":0`) {
		t.Fatalf("zero sample must preserve numeric zero: %s", raw)
	}

	var result Result
	if err := json.Unmarshal([]byte(raw), &result); err != nil {
		t.Fatal(err)
	}
	if !result.InputLatency.Sampled || *result.InputLatency.Value != 0 {
		t.Fatalf("input latency should be sampled zero: %+v", result.InputLatency)
	}
	if !result.LayoutShift.Score.Sampled || *result.LayoutShift.Score.Value != 0 {
		t.Fatalf("layout shift should be sampled zero: %+v", result.LayoutShift)
	}
}

func TestFixedRecordAndSessionIsolation(t *testing.T) {
	server := httptest.NewServer(NewHandler())
	defer server.Close()

	selectScenario(t, server.URL, "missing")
	session := createTestSession(t, server.URL, "catalog")
	first := sampleRequestJSON(t, server.URL, session, "fixed-1")

	selectScenario(t, server.URL, "zero")
	started := time.Now()
	second := sampleRequestJSON(t, server.URL, session, "fixed-1")
	if elapsed := time.Since(started); elapsed > 150*time.Millisecond {
		t.Fatalf("immutable result should be served from cache, got %s", elapsed)
	}
	if first != second {
		t.Fatalf("repeated sampling overwrote a fixed record")
	}

	response := postJSON(t, server.URL+"/api/interactions", sampleRequest{
		SessionID:     session.ID,
		PageID:        "checkout",
		InteractionID: "stale-page-1",
		Kind:          "pointer",
		Target:        "确认付款",
	})
	defer response.Body.Close()
	if response.StatusCode != http.StatusConflict {
		t.Fatalf("expected page mismatch conflict, got %d", response.StatusCode)
	}
}

func TestCanceledTaskReleasesPendingRequest(t *testing.T) {
	server := httptest.NewServer(NewHandler())
	defer server.Close()

	selectScenario(t, server.URL, "missing")
	session := createTestSession(t, server.URL, "catalog")
	type responseTuple struct {
		status  int
		elapsed time.Duration
	}
	done := make(chan responseTuple, 1)
	started := time.Now()
	go func() {
		response := postJSON(t, server.URL+"/api/interactions", sampleRequest{
			SessionID:     session.ID,
			PageID:        "catalog",
			InteractionID: "cancel-1",
			Kind:          "pointer",
			Target:        "查看详情",
		})
		io.Copy(io.Discard, response.Body)
		response.Body.Close()
		done <- responseTuple{status: response.StatusCode, elapsed: time.Since(started)}
	}()

	time.Sleep(180 * time.Millisecond)
	cancel := postJSON(t, server.URL+"/api/interactions/cancel", map[string]string{
		"sessionId":     session.ID,
		"interactionId": "cancel-1",
	})
	io.Copy(io.Discard, cancel.Body)
	cancel.Body.Close()
	select {
	case result := <-done:
		if result.status != http.StatusConflict {
			t.Fatalf("expected canceled conflict, got %d", result.status)
		}
		if result.elapsed >= 800*time.Millisecond {
			t.Fatalf("cancel did not release the request quickly: %s", result.elapsed)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("sample request did not resolve after cancellation")
	}
}

func selectScenario(t *testing.T, baseURL, scenarioID string) {
	t.Helper()
	response := postJSON(t, baseURL+"/api/scenarios/select", map[string]string{"scenarioId": scenarioID})
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(response.Body)
		t.Fatalf("select scenario failed: %d %s", response.StatusCode, body)
	}
}

func createTestSession(t *testing.T, baseURL, pageID string) Session {
	t.Helper()
	response := postJSON(t, baseURL+"/api/sessions", map[string]string{
		"pageId": pageID,
		"reason": "test",
	})
	defer response.Body.Close()
	if response.StatusCode != http.StatusCreated {
		body, _ := io.ReadAll(response.Body)
		t.Fatalf("create session failed: %d %s", response.StatusCode, body)
	}
	var session Session
	if err := json.NewDecoder(response.Body).Decode(&session); err != nil {
		t.Fatal(err)
	}
	return session
}

func sampleRequestJSON(t *testing.T, baseURL string, session Session, interactionID string) string {
	t.Helper()
	response := postJSON(t, baseURL+"/api/interactions", sampleRequest{
		SessionID:     session.ID,
		PageID:        session.PageID,
		InteractionID: interactionID,
		Kind:          "pointer",
		Target:        "查看详情",
	})
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK {
		t.Fatalf("sample failed: %d %s", response.StatusCode, body)
	}
	return string(body)
}

func postJSON(t *testing.T, url string, value any) *http.Response {
	t.Helper()
	body, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.Post(url, "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	return response
}
