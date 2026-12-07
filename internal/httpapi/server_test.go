package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"offlinequeue/internal/domain"
	"offlinequeue/internal/httpapi"
	"offlinequeue/internal/mockbackend"
	"offlinequeue/internal/queue"
	"offlinequeue/internal/store"
	"offlinequeue/web"
)

type httpEnv struct {
	base   string
	mock   *mockbackend.Server
	eng    *queue.Engine
	server *httptest.Server
}

func newHTTPEnv(t *testing.T) *httpEnv {
	t.Helper()
	dataStore, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	mock := mockbackend.New()
	eng, err := queue.New(dataStore, mock, queue.WithCallTimeout(time.Second), queue.WithTransientRetries(0))
	if err != nil {
		t.Fatal(err)
	}
	apiServer := httpapi.NewServer(eng, web.FS, mock.Handler())
	server := httptest.NewServer(apiServer.Handler())
	t.Cleanup(server.Close)
	return &httpEnv{base: server.URL, mock: mock, eng: eng, server: server}
}

func (e *httpEnv) do(t *testing.T, method, path string, body any) (int, map[string]any) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, e.base+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	payload, _ := io.ReadAll(resp.Body)
	var decoded map[string]any
	_ = json.Unmarshal(payload, &decoded)
	return resp.StatusCode, decoded
}

func TestHTTPQueueContractConsoleAndMountedMock(t *testing.T) {
	env := newHTTPEnv(t)

	status, health := env.do(t, http.MethodGet, "/healthz", nil)
	if status != http.StatusOK || health["ok"] != true {
		t.Fatalf("health status=%d body=%v", status, health)
	}

	indexResp, err := http.Get(env.base + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer indexResp.Body.Close()
	indexBody, _ := io.ReadAll(indexResp.Body)
	if indexResp.StatusCode != http.StatusOK || !bytes.Contains(indexBody, []byte("离线记录变更队列")) {
		t.Fatalf("embedded index status=%d body=%q", indexResp.StatusCode, indexBody[:min(120, len(indexBody))])
	}
	appResp, err := http.Get(env.base + "/app.js")
	if err != nil {
		t.Fatal(err)
	}
	appBody, _ := io.ReadAll(appResp.Body)
	appResp.Body.Close()
	if appResp.StatusCode != http.StatusOK || !bytes.Contains(appBody, []byte("initStageLab")) {
		t.Fatalf("embedded app.js status=%d", appResp.StatusCode)
	}

	status, created := env.do(t, http.MethodPost, "/api/operations", map[string]any{
		"id": "http-create-1", "groupId": "g-http", "recordId": "rec-http",
		"kind": "create", "fields": map[string]any{"name": "HTTP"},
	})
	if status != http.StatusCreated || created["ok"] != true {
		t.Fatalf("create operation status=%d body=%v", status, created)
	}

	status, replay := env.do(t, http.MethodPost, "/api/queue/replay", map[string]any{"retryFailed": true})
	if status != http.StatusOK {
		t.Fatalf("replay status=%d body=%v", status, replay)
	}
	data := replay["data"].(map[string]any)
	if data["processed"].(float64) != 1 || data["persisted"] != true || data["settled"] != true {
		t.Fatalf("replay summary wrong: %v", data)
	}
	disk := data["disk"].(map[string]any)
	if disk["synced"] != true || disk["sha256"] == "" {
		t.Fatalf("disk receipt missing: %v", disk)
	}

	status, stateResp := env.do(t, http.MethodGet, "/api/state", nil)
	if status != http.StatusOK {
		t.Fatal(status)
	}
	state := stateResp["data"].(map[string]any)
	ops := state["operations"].([]any)
	if ops[0].(map[string]any)["status"] != string(domain.StatusSucceeded) {
		t.Fatalf("operation not succeeded: %v", ops[0])
	}

	status, mockState := env.do(t, http.MethodGet, "/mock/state", nil)
	if status != http.StatusOK || mockState["ok"] != true {
		t.Fatalf("mounted mock state status=%d body=%v", status, mockState)
	}

	status, audit := env.do(t, http.MethodPost, "/api/audit/events", map[string]any{
		"kind": "stage.late_result", "entryId": "entry-a", "stageId": "stage-unmounted",
		"mounted": false, "message": "late",
	})
	if status != http.StatusCreated || audit["ok"] != true {
		t.Fatalf("audit event status=%d body=%v", status, audit)
	}
	status, auditList := env.do(t, http.MethodGet, "/api/audit?limit=10", nil)
	if status != http.StatusOK || len(auditList["data"].([]any)) == 0 {
		t.Fatalf("audit list status=%d body=%v", status, auditList)
	}

	status, bad := env.do(t, http.MethodPost, "/api/operations", map[string]any{
		"recordId": "rec-bad", "kind": "explode",
	})
	if status != http.StatusBadRequest || bad["ok"] != false {
		t.Fatalf("invalid operation should be 400: %d %v", status, bad)
	}
	status, missing := env.do(t, http.MethodPost, "/api/operations/missing/retry", nil)
	if status != http.StatusNotFound || missing["ok"] != false {
		t.Fatalf("missing retry should be 404: %d %v", status, missing)
	}
}

func TestHTTPGroupPauseResumeAndConcurrentReplay(t *testing.T) {
	env := newHTTPEnv(t)
	if _, body := env.do(t, http.MethodPost, "/api/operations", map[string]any{
		"id": "pause-op", "groupId": "g-pause", "recordId": "rec-pause", "kind": "create",
	}); body["ok"] != true {
		t.Fatal(body)
	}
	if status, body := env.do(t, http.MethodPost, "/api/groups/g-pause/pause", map[string]any{}); status != http.StatusOK || body["ok"] != true {
		t.Fatalf("pause group: %d %v", status, body)
	}
	if status, replay := env.do(t, http.MethodPost, "/api/queue/replay", map[string]any{}); status != http.StatusOK {
		t.Fatalf("replay while paused: %d %v", status, replay)
	} else if replay["data"].(map[string]any)["processed"].(float64) != 0 {
		t.Fatalf("paused group should not process: %v", replay["data"])
	}
	if status, _ := env.do(t, http.MethodPost, "/api/groups/g-pause/resume", map[string]any{}); status != http.StatusOK {
		t.Fatalf("resume group status=%d", status)
	}
	if status, replay := env.do(t, http.MethodPost, "/api/queue/replay", map[string]any{
		"retryFailed": true, "entryId": "parallel-a",
	}); status != http.StatusOK || replay["data"].(map[string]any)["processed"].(float64) != 1 {
		t.Fatalf("resumed replay: %d %v", status, replay)
	}

	// Two entries replay the same now-settled queue concurrently. The engine
	// serializes runs and operation identities prevent duplicate effects.
	var wg sync.WaitGroup
	statuses := make(chan int, 2)
	for i := 0; i < 2; i++ {
		entry := []string{"entry-parallel-a", "entry-parallel-b"}[i]
		wg.Add(1)
		go func() {
			defer wg.Done()
			status, _ := env.do(t, http.MethodPost, "/api/queue/replay", map[string]any{
				"retryFailed": true, "entryId": entry,
			})
			statuses <- status
		}()
	}
	wg.Wait()
	close(statuses)
	for status := range statuses {
		if status != http.StatusOK {
			t.Fatalf("concurrent replay status=%d", status)
		}
	}
	record, err := env.mock.GetRecord(t.Context(), "rec-pause")
	if err != nil || record.Version != 1 {
		t.Fatalf("concurrent replays must not duplicate record: %+v err=%v", record, err)
	}
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
