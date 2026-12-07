package stateapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

func TestVersionedFixtures(t *testing.T) {
	server := httptest.NewServer(NewServer())
	defer server.Close()

	for _, version := range []int{1, 2} {
		response, err := http.Get(
			server.URL + "/api/component-state?version=" +
				strconv.Itoa(version) + "&requestId=version-test-" +
				strconv.Itoa(version),
		)
		if err != nil {
			t.Fatalf("request version %d: %v", version, err)
		}
		var body StateResponse
		err = json.NewDecoder(response.Body).Decode(&body)
		response.Body.Close()
		if err != nil {
			t.Fatalf("decode version %d: %v", version, err)
		}
		if response.StatusCode != http.StatusOK {
			t.Fatalf("version %d status = %d", version, response.StatusCode)
		}
		if body.RequestedVersion != version ||
			body.ComponentVersion != version {
			t.Fatalf(
				"version %d returned requested=%d component=%d",
				version,
				body.RequestedVersion,
				body.ComponentVersion,
			)
		}
		if version == 1 && body.Snapshot["version"] != float64(1) {
			t.Fatalf("v1 snapshot was not the legacy payload")
		}
		if version == 2 && body.Snapshot["componentVersion"] != float64(2) {
			t.Fatalf("v2 snapshot was not the canonical payload")
		}
		if len(body.Data) == 0 || body.Data[0]["id"] == "" {
			t.Fatalf("version %d returned no component data", version)
		}
	}
}

func TestIndependentCancellation(t *testing.T) {
	api := NewServer()
	server := httptest.NewServer(api)
	defer server.Close()

	type result struct {
		id     string
		status int
		err    error
	}
	results := make(chan result, 2)
	fetch := func(id string) {
		response, err := http.Get(
			server.URL + "/api/component-state?version=2&delayMs=600&requestId=" + id,
		)
		if err != nil {
			results <- result{id: id, err: err}
			return
		}
		defer response.Body.Close()
		results <- result{id: id, status: response.StatusCode}
	}

	go fetch("cancel-target")
	go fetch("keep-running")
	waitActive(t, api, "cancel-target")
	waitActive(t, api, "keep-running")

	cancelResponse, err := http.Post(
		server.URL+"/api/component-state/cancel-target/cancel",
		"application/json",
		nil,
	)
	if err != nil {
		t.Fatalf("cancel request: %v", err)
	}
	var cancelled CancelResponse
	err = json.NewDecoder(cancelResponse.Body).Decode(&cancelled)
	cancelResponse.Body.Close()
	if err != nil {
		t.Fatalf("decode cancel response: %v", err)
	}
	if !cancelled.Cancelled {
		t.Fatalf("target request was not marked cancelled")
	}

	got := map[string]result{}
	for range 2 {
		item := <-results
		got[item.id] = item
	}
	if got["cancel-target"].err != nil {
		t.Fatalf("cancel target error: %v", got["cancel-target"].err)
	}
	if got["cancel-target"].status != 499 {
		t.Fatalf("cancel target status = %d, want 499", got["cancel-target"].status)
	}
	if got["keep-running"].status != http.StatusOK {
		t.Fatalf("keep-running status = %d, want 200", got["keep-running"].status)
	}
}

func waitActive(t *testing.T, api *Server, id string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		api.mu.Lock()
		_, ok := api.active[id]
		api.mu.Unlock()
		if ok {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("request %q never became active", id)
}
