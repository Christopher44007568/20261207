package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"readingbudget/internal/budget"
	"readingbudget/internal/store"
)

func newTestServer(t *testing.T, webDir string) (*Server, *httptest.Server) {
	t.Helper()
	s := New(store.New(), webDir)
	return s, httptest.NewServer(s.Mux)
}

func getJSON(t *testing.T, url string, dst any) int {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatalf("GET %s: %v", url, err)
	}
	defer res.Body.Close()
	if dst != nil {
		if err := json.NewDecoder(res.Body).Decode(dst); err != nil {
			t.Fatalf("decode %s: %v", url, err)
		}
	}
	return res.StatusCode
}

func postJSON(t *testing.T, method, url string, body any, dst any) int {
	t.Helper()
	buf, _ := json.Marshal(body)
	req, _ := http.NewRequest(method, url, bytes.NewReader(buf))
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer res.Body.Close()
	if dst != nil && res.StatusCode < 400 {
		if err := json.NewDecoder(res.Body).Decode(dst); err != nil {
			t.Fatalf("decode %s: %v", url, err)
		}
	}
	return res.StatusCode
}

func TestVersionEndpointBoundarySamples(t *testing.T) {
	_, ts := newTestServer(t, "")
	for _, tc := range budget.BoundarySamples().VersionCases {
		t.Run(tc.Name, func(t *testing.T) {
			url := ts.URL + "/api/version?client=" + url.QueryEscape(tc.Client) +
				"&required=" + url.QueryEscape(tc.Required)
			res, err := http.Get(url)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			if tc.ParseError {
				if res.StatusCode != http.StatusBadRequest {
					t.Fatalf("status = %d, want 400", res.StatusCode)
				}
				return
			}
			if res.StatusCode != http.StatusOK {
				t.Fatalf("status = %d, want 200", res.StatusCode)
			}
			var resp struct {
				Compare   *int `json:"compare"`
				Satisfies bool `json:"satisfies"`
			}
			if err := json.NewDecoder(res.Body).Decode(&resp); err != nil {
				t.Fatal(err)
			}
			if tc.WantCompare != nil && (resp.Compare == nil || *resp.Compare != *tc.WantCompare) {
				t.Fatalf("compare = %v, want %d", resp.Compare, *tc.WantCompare)
			}
			if tc.WantSatisfy != nil && resp.Satisfies != *tc.WantSatisfy {
				t.Fatalf("satisfies = %v, want %v", resp.Satisfies, *tc.WantSatisfy)
			}
		})
	}
}

func TestSamplesAndEvaluateEndpoints(t *testing.T) {
	_, ts := newTestServer(t, "")

	var samples budget.SampleSet
	if status := getJSON(t, ts.URL+"/api/samples", &samples); status != http.StatusOK {
		t.Fatalf("samples status = %d", status)
	}
	if len(samples.VersionCases) == 0 || len(samples.BudgetCases) == 0 || len(samples.StaleCases) == 0 {
		t.Fatalf("boundary samples incomplete: %+v", samples)
	}

	for _, tc := range samples.BudgetCases {
		var got budget.EvaluateResult
		status := postJSON(t, http.MethodPost, ts.URL+"/api/budget/evaluate", tc.Req, &got)
		if status != http.StatusOK {
			t.Fatalf("evaluate %q status = %d", tc.Name, status)
		}
		if got.Status != tc.Want.Status || got.Used != tc.Want.Used || got.OverBy != tc.Want.OverBy {
			t.Fatalf("evaluate %q = %+v, want %+v", tc.Name, got, tc.Want)
		}
	}
}

func TestTaskLifecycleAndStaleRejection(t *testing.T) {
	_, ts := newTestServer(t, "")

	var task store.Task
	if status := postJSON(t, http.MethodPost, ts.URL+"/api/tasks",
		store.Filter{ObjectID: "doc-1", Condition: "all"}, &task); status != http.StatusCreated {
		t.Fatalf("create task status = %d", status)
	}

	snap := store.Snapshot{Epoch: task.ActiveEpoch, Paragraphs: []store.Paragraph{{ParagraphID: "p1", Ratio: 0.5}}}
	var accepted store.Task
	if status := postJSON(t, http.MethodPost, ts.URL+"/api/tasks/"+task.ID+"/snapshots", snap, &accepted); status != http.StatusCreated {
		t.Fatalf("snapshot status = %d", status)
	}

	var bumped struct {
		ActiveEpoch int64 `json:"activeEpoch"`
	}
	if status := postJSON(t, http.MethodPost, ts.URL+"/api/tasks/"+task.ID+"/epoch", struct{}{}, &bumped); status != http.StatusOK {
		t.Fatalf("bump epoch status = %d", status)
	}

	if status := postJSON(t, http.MethodPost, ts.URL+"/api/tasks/"+task.ID+"/snapshots", snap, nil); status != http.StatusConflict {
		t.Fatalf("stale snapshot status = %d, want 409", status)
	}

	var draft store.Draft
	draftReq := store.Draft{TaskID: task.ID, Epoch: bumped.ActiveEpoch, Body: "temp note"}
	if status := postJSON(t, http.MethodPut, ts.URL+"/api/tasks/"+task.ID+"/draft", draftReq, &draft); status != http.StatusOK {
		t.Fatalf("save draft status = %d", status)
	}

	var recovered struct {
		Task  store.Task  `json:"task"`
		Draft store.Draft `json:"draft"`
	}
	if status := getJSON(t, ts.URL+"/api/tasks/"+task.ID+"/draft", &recovered); status != http.StatusOK {
		t.Fatalf("recover draft status = %d", status)
	}
	if recovered.Draft.Body != "temp note" || recovered.Task.ID != task.ID {
		t.Fatalf("draft must recover with original task: %+v", recovered)
	}

	if status := postJSON(t, http.MethodPost, ts.URL+"/api/tasks/"+task.ID+"/complete", struct{}{}, nil); status != http.StatusOK {
		t.Fatalf("complete status = %d", status)
	}
	if status := postJSON(t, http.MethodPost, ts.URL+"/api/tasks/"+task.ID+"/snapshots", snap, nil); status != http.StatusConflict {
		t.Fatalf("read-only history must reject writes, status = %d", status)
	}

	var history []store.Task
	if status := getJSON(t, ts.URL+"/api/tasks", &history); status != http.StatusOK || len(history) != 1 {
		t.Fatalf("history status/len unexpected: %d %d", status, len(history))
	}
}

func TestDraftTaskMismatchRejected(t *testing.T) {
	_, ts := newTestServer(t, "")
	var task store.Task
	postJSON(t, http.MethodPost, ts.URL+"/api/tasks", store.Filter{ObjectID: "doc-1"}, &task)

	body := store.Draft{TaskID: "task-other", Body: "wrong"}
	if status := postJSON(t, http.MethodPut, ts.URL+"/api/tasks/"+task.ID+"/draft", body, nil); status != http.StatusBadRequest {
		t.Fatalf("mismatched draft status = %d, want 400", status)
	}
}

func TestStaticUIServed(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>budget</html>"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, ts := newTestServer(t, dir)
	res, err := http.Get(ts.URL + "/index.html")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("static status = %d", res.StatusCode)
	}
}
