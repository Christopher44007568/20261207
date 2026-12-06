package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"multipanel/internal/paneldata"
)

func decodeEnvelope(t *testing.T, response *http.Response) Envelope {
	t.Helper()
	defer response.Body.Close()
	var envelope Envelope
	if err := json.NewDecoder(response.Body).Decode(&envelope); err != nil {
		t.Fatal(err)
	}
	if got := response.Header.Get("X-Request-ID"); got != envelope.RequestID {
		t.Fatalf("header request id %q != body %q", got, envelope.RequestID)
	}
	if envelope.APIVersion != paneldata.APIVersion {
		t.Fatalf("api version = %q", envelope.APIVersion)
	}
	return envelope
}

func doRequest(t *testing.T, ts *httptest.Server, method, path string, body any) *http.Response {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, ts.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return response
}

func TestBootstrapScopesAndRequestIDsArePerRequest(t *testing.T) {
	app := New("")
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()

	const count = 16
	var wait sync.WaitGroup
	wait.Add(count)
	seen := make(chan string, count)
	for index := 0; index < count; index++ {
		index := index
		go func() {
			defer wait.Done()
			breakpoints := []string{"compact", "medium", "wide"}
			devices := []string{"desktop", "tablet", "phone"}
			want := paneldata.Scope{
				Device: devices[index%3], TaskMode: "debug",
				Breakpoint: breakpoints[index%3],
			}
			path := fmt.Sprintf("/api/bootstrap?device=%s&taskMode=debug&breakpoint=%s&filter=all",
				want.Device, want.Breakpoint)
			response, err := http.Get(ts.URL + path)
			if err != nil {
				t.Errorf("request %d: %v", index, err)
				return
			}
			envelope := decodeEnvelope(t, response)
			if envelope.Scope == nil || *envelope.Scope != want {
				t.Errorf("request %d scope = %+v, want %+v", index, envelope.Scope, want)
			}
			if envelope.Error != nil {
				t.Errorf("request %d error = %+v", index, envelope.Error)
			}
			seen <- envelope.RequestID
		}()
	}
	wait.Wait()
	close(seen)
	ids := make(map[string]bool)
	for id := range seen {
		if id == "" || ids[id] {
			t.Fatalf("request id missing or reused: %q", id)
		}
		ids[id] = true
	}
	if len(ids) != count {
		t.Fatalf("got %d unique request ids, want %d", len(ids), count)
	}
}

func TestLayoutHTTPConflictReturnsCurrentAndAttempted(t *testing.T) {
	app := New("")
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()
	scope := paneldata.Scope{Device: "desktop", TaskMode: "review", Breakpoint: "wide"}

	first := paneldata.DefaultLayout(scope, "all")
	first.Panels["canvas"] = paneldata.PanelState{ID: "canvas", Size: 701}
	response := doRequest(t, ts, http.MethodPut, "/api/layouts", ScopeRequest{
		Scope: scope, ExpectedRevision: 0, Layout: first,
	})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("first save status = %d", response.StatusCode)
	}
	decodeEnvelope(t, response)

	attempted := paneldata.DefaultLayout(scope, "all")
	attempted.Panels["canvas"] = paneldata.PanelState{ID: "canvas", Size: 880}
	response = doRequest(t, ts, http.MethodPut, "/api/layouts", ScopeRequest{
		Scope: scope, ExpectedRevision: 0, Layout: attempted,
	})
	if response.StatusCode != http.StatusConflict {
		t.Fatalf("conflict status = %d", response.StatusCode)
	}
	envelope := decodeEnvelope(t, response)
	if envelope.Error == nil || envelope.Error.Code != "LAYOUT_REVISION_CONFLICT" {
		t.Fatalf("error envelope = %+v", envelope.Error)
	}
	if envelope.Scope == nil || *envelope.Scope != scope {
		t.Fatalf("conflict scope = %+v, want %+v", envelope.Scope, scope)
	}
	details, ok := envelope.Error.Details.(map[string]any)
	if !ok {
		t.Fatalf("details type = %T", envelope.Error.Details)
	}
	current, _ := details["current"].(map[string]any)
	if current["revision"] != float64(1) {
		t.Fatalf("current revision detail = %+v", current)
	}
	if _, exists := details["attemptedLayout"]; !exists {
		t.Fatalf("attempted layout missing from conflict: %+v", details)
	}
}

func TestSessionHTTPRejectsLateDataAfterReopen(t *testing.T) {
	app := New("")
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()
	scope := paneldata.Scope{Device: "tablet", TaskMode: "authoring", Breakpoint: "medium"}

	response := doRequest(t, ts, http.MethodPost, "/api/sessions", paneldata.OpenSessionInput{
		Scope: scope, Filter: "pending",
	})
	envelope := decodeEnvelope(t, response)
	var opened paneldata.SessionRecord
	raw, _ := json.Marshal(envelope.Data)
	if err := json.Unmarshal(raw, &opened); err != nil {
		t.Fatal(err)
	}
	oldAttempt := opened.Attempt.ID

	response = doRequest(t, ts, http.MethodPost,
		"/api/sessions/"+opened.ID+"/fail", FailRequest{
			AttemptID: oldAttempt, Step: "apply-layout",
		})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("fail status = %d", response.StatusCode)
	}
	decodeEnvelope(t, response)
	response = doRequest(t, ts, http.MethodPost,
		"/api/sessions/"+opened.ID+"/reopen", map[string]any{})
	envelope = decodeEnvelope(t, response)
	raw, _ = json.Marshal(envelope.Data)
	var reopened paneldata.SessionRecord
	if err := json.Unmarshal(raw, &reopened); err != nil {
		t.Fatal(err)
	}
	if reopened.Attempt.ID == oldAttempt {
		t.Fatal("server did not advance attempt generation")
	}

	response = doRequest(t, ts, http.MethodPost,
		"/api/sessions/"+opened.ID+"/ingest", IngestRequest{
			AttemptID: oldAttempt, DataID: "late-after-reopen",
		})
	envelope = decodeEnvelope(t, response)
	var late paneldata.IngestResult
	raw, _ = json.Marshal(envelope.Data)
	if err := json.Unmarshal(raw, &late); err != nil {
		t.Fatal(err)
	}
	if late.Accepted || late.Reason != "stale-attempt" {
		t.Fatalf("late result = %+v", late)
	}
	if len(late.Session.Accepted) != 0 {
		t.Fatalf("reopened session absorbed late data: %+v", late.Session.Accepted)
	}
}
