package offlinepack

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func newTestServer(t *testing.T) (*Server, *Engine, *httptest.Server) {
	t.Helper()
	engine := newSeededEngine(t)
	server := NewServer(engine)
	httpServer := httptest.NewServer(server)
	t.Cleanup(httpServer.Close)
	return server, engine, httpServer
}

func httpJSON(t *testing.T, method, url string, body any) (int, map[string]any) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request: %v", err)
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("do request %s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	var decoded map[string]any
	if len(bytes.TrimSpace(data)) > 0 {
		if err := json.Unmarshal(data, &decoded); err != nil {
			t.Fatalf("decode response %s: %v body=%s", url, err, string(data))
		}
	}
	return resp.StatusCode, decoded
}

func waitJob(t *testing.T, server *Server, jobID string) Job {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		job, ok := server.Jobs.Get(jobID)
		if !ok {
			t.Fatalf("job %s missing", jobID)
		}
		if job.Status != JobRunning {
			return job
		}
		time.Sleep(5 * time.Millisecond)
	}
	job, _ := server.Jobs.Get(jobID)
	t.Fatalf("job %s did not finish; status=%s error=%s", jobID, job.Status, job.Error)
	return job
}

func TestHTTPOfflineReviewMockAndReorder(t *testing.T) {
	_, engine, httpServer := newTestServer(t)
	status, payload := httpJSON(t, http.MethodGet, httpServer.URL+"/api/offline-review", nil)
	if status != http.StatusOK {
		t.Fatalf("offline review status = %d", status)
	}
	if payload["stage"] != "offline-review" || payload["schema"] != "offline-approval-material-queue/v1" {
		t.Fatalf("unexpected mock payload: %#v", payload)
	}
	graph, ok := payload["referenceGraph"].(map[string]any)
	if !ok || graph["ins-request"] == nil {
		t.Fatalf("reference graph missing ins-request: %#v", payload["referenceGraph"])
	}
	faults, _ := payload["simulatedFaults"].([]any)
	if len(faults) == 0 {
		t.Fatal("structured mock should include simulated exception faults")
	}

	state := engine.State()
	reversed := append([]string(nil), state.Queue.Order...)
	for i, j := 0, len(reversed)-1; i < j; i, j = i+1, j-1 {
		reversed[i], reversed[j] = reversed[j], reversed[i]
	}
	status, body := httpJSON(t, http.MethodPost, httpServer.URL+"/api/queue/reorder", map[string]any{"order": reversed})
	if status != http.StatusOK {
		t.Fatalf("reorder status = %d body=%#v", status, body)
	}
	queue, ok := body["queue"].(map[string]any)
	if !ok {
		t.Fatalf("response missing queue: %#v", body)
	}
	order, _ := queue["order"].([]any)
	if len(order) != len(reversed) || order[0] != reversed[0] {
		t.Fatalf("reordered order = %#v, want %v", order, reversed)
	}

	status, _ = httpJSON(t, http.MethodPost, httpServer.URL+"/api/queue/reorder", map[string]any{"order": []string{"unknown"}})
	if status != http.StatusBadRequest {
		t.Fatalf("invalid reorder status = %d, want 400", status)
	}
}
func TestHTTPExportJobDownloadAndLifecycle(t *testing.T) {
	server, engine, httpServer := newTestServer(t)
	status, startedBody := httpJSON(t, http.MethodPost, httpServer.URL+"/api/exports", map[string]any{})
	if status != http.StatusAccepted {
		t.Fatalf("start export status = %d body=%#v", status, startedBody)
	}
	var started struct {
		Job   Job   `json:"job"`
		Build Build `json:"build"`
	}
	raw, _ := json.Marshal(startedBody)
	if err := json.Unmarshal(raw, &started); err != nil {
		t.Fatalf("decode started: %v", err)
	}
	if started.Job.ID == "" || started.Build.ID == "" {
		t.Fatalf("start response missing ids: %#v", startedBody)
	}

	job := waitJob(t, server, started.Job.ID)
	if job.Status != JobSucceeded {
		t.Fatalf("job status = %s error=%s", job.Status, job.Error)
	}
	if job.Result == nil || len(job.Result.Included) != 3 {
		t.Fatalf("job result missing or wrong included count: %#v", job.Result)
	}
	if job.Result.Failed["qi-evidence"] == "" {
		t.Fatalf("job result should preserve isolated failure: %#v", job.Result.Failed)
	}
	if job.Result.Skipped["qi-pending"] == "" || job.Result.Skipped["qi-expired"] == "" {
		t.Fatalf("job result should skip blocked items: %#v", job.Result.Skipped)
	}

	build, err := engine.GetBuild(started.Build.ID)
	if err != nil {
		t.Fatalf("GetBuild: %v", err)
	}
	if build.Status != BuildFinalized || build.ArtifactRel == "" {
		t.Fatalf("build not finalized: %+v", build)
	}
	resp, err := http.Get(httpServer.URL + "/api/builds/" + build.ID + "/download")
	if err != nil {
		t.Fatalf("download: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("download status = %d", resp.StatusCode)
	}
	zipBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read zip: %v", err)
	}
	zipPath := filepath.Join(t.TempDir(), "package.zip")
	if err := writeBytesAtomic(zipPath, zipBytes, 0o644); err != nil {
		t.Fatalf("write downloaded zip: %v", err)
	}
	manifest := readZipManifest(t, zipPath)
	if len(manifest.Items) != 3 || len(manifest.References) != 4 {
		t.Fatalf("downloaded manifest items=%d refs=%d", len(manifest.Items), len(manifest.References))
	}

	status, body := httpJSON(t, http.MethodPost, httpServer.URL+"/api/jobs/missing/cancel", nil)
	if status != http.StatusNotFound {
		t.Fatalf("cancel missing job status = %d body=%#v", status, body)
	}
}

func TestHTTPReplaceAndArchiveAPI(t *testing.T) {
	_, engine, httpServer := newTestServer(t)
	status, body := httpJSON(t, http.MethodPost, httpServer.URL+"/api/materials/att-contract/replace", map[string]any{
		"content":   "replaced via HTTP API v2",
		"fileName":  "contract-v2.txt",
		"mimeType":  "text/plain",
		"confirmed": true,
	})
	if status != http.StatusOK {
		t.Fatalf("replace status = %d body=%#v", status, body)
	}
	affected, _ := body["affectedInstructions"].([]any)
	if len(affected) != 2 {
		t.Fatalf("affected instructions = %#v", body["affectedInstructions"])
	}
	if engine.State().Instructions["ins-request"].References[1].Version != 1 {
		t.Fatal("HTTP replacement changed pinned version reference")
	}

	status, body = httpJSON(t, http.MethodPost, httpServer.URL+"/api/history/archive-expired", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("archive status = %d body=%#v", status, body)
	}
	archived, _ := body["archived"].([]any)
	if len(archived) != 1 {
		t.Fatalf("archived entries = %#v", body["archived"])
	}
	status, historyBody := httpJSON(t, http.MethodGet, httpServer.URL+"/api/history", nil)
	if status != http.StatusOK || len(historyBody["history"].([]any)) != 1 {
		t.Fatalf("history endpoint wrong: %d %#v", status, historyBody)
	}

	status, _ = httpJSON(t, http.MethodPost, httpServer.URL+"/api/validate", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("validate all status = %d", status)
	}
}
