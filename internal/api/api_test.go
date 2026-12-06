package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/local/multitab-audit/internal/service"
	"github.com/local/multitab-audit/internal/store"
)

func newTestServer(t *testing.T) (*httptest.Server, *service.Service) {
	t.Helper()
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	svc := service.New(st)
	srv := NewServer(svc, st)
	return httptest.NewServer(srv.Handler()), svc
}

func doJSON(t *testing.T, method, url, key string, body any) (int, map[string]any, *http.Response) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("http: %v", err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	out := map[string]any{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &out)
	}
	return resp.StatusCode, out, resp
}

func TestIdempotencyKeyReplaysSameResponse(t *testing.T) {
	srv, _ := newTestServer(t)
	defer srv.Close()

	payload := map[string]any{"name": "batch-x", "records": []any{
		map[string]any{"id": "r1", "content": "c", "category": "bug"},
	}}
	status1, body1, _ := doJSON(t, http.MethodPost, srv.URL+"/v1/batches", "key-123", payload)
	if status1 != http.StatusCreated {
		t.Fatalf("first create status = %d body=%v", status1, body1)
	}
	id1 := body1["id"].(string)

	status2, body2, resp2 := doJSON(t, http.MethodPost, srv.URL+"/v1/batches", "key-123", payload)
	if status2 != http.StatusCreated || resp2.Header.Get("Idempotent-Replay") != "true" {
		t.Fatalf("replay failed: status=%d header=%q", status2, resp2.Header.Get("Idempotent-Replay"))
	}
	if body2["id"] != id1 {
		t.Fatalf("replay must return the same resource, got %s vs %s", body2["id"], id1)
	}

	// A different key executes normally and creates a second batch.
	_, body3, _ := doJSON(t, http.MethodPost, srv.URL+"/v1/batches", "key-456", payload)
	if body3["id"] == id1 {
		t.Fatal("different idempotency key should create a new batch")
	}
}

func TestHTTPFilterDoesNotMutateHiddenItems(t *testing.T) {
	srv, _ := newTestServer(t)
	defer srv.Close()

	_, batchBody, _ := doJSON(t, http.MethodPost, srv.URL+"/v1/batches", "", map[string]any{
		"name": "b",
		"records": []any{
			map[string]any{"id": "r1", "content": "a", "category": "bug"},
			map[string]any{"id": "r2", "content": "b", "category": "praise"},
		},
	})
	batchID := batchBody["id"].(string)

	_, winBody, _ := doJSON(t, http.MethodPost, srv.URL+"/v1/windows", "", map[string]any{
		"batch_id": batchID, "name": "tab-1",
	})
	windowID := winBody["id"].(string)
	doJSON(t, http.MethodPost, srv.URL+"/v1/windows/"+windowID+"/submissions", "", map[string]any{
		"classifications": []any{
			map[string]any{"record_id": "r1", "category": "bug", "evidence": "ev"},
			map[string]any{"record_id": "r2", "category": "praise", "evidence": "ev2"},
		},
	})

	status, filtered, _ := doJSON(t, http.MethodGet, srv.URL+"/v1/batches/"+batchID+"/audit?category=praise", "", nil)
	if status != http.StatusOK {
		t.Fatalf("filtered audit status = %d", status)
	}
	items := filtered["items"].([]any)
	if len(items) != 1 {
		t.Fatalf("filter should hide r1, got %d items", len(items))
	}

	status, full, _ := doJSON(t, http.MethodGet, srv.URL+"/v1/batches/"+batchID+"/audit", "", nil)
	if status != http.StatusOK {
		t.Fatalf("full audit status = %d", status)
	}
	if len(full["items"].([]any)) != 2 {
		t.Fatalf("hidden item must reappear with its evidence, got %v", full["items"])
	}
}

func TestSubmitEndpointRetriesWithoutDuplicateVersion(t *testing.T) {
	srv, _ := newTestServer(t)
	defer srv.Close()
	_, batchBody, _ := doJSON(t, http.MethodPost, srv.URL+"/v1/batches", "", map[string]any{
		"name": "b", "records": []any{map[string]any{"id": "r1", "category": "bug"}},
	})
	_, winBody, _ := doJSON(t, http.MethodPost, srv.URL+"/v1/windows", "", map[string]any{
		"batch_id": batchBody["id"].(string),
	})
	url := srv.URL + "/v1/windows/" + winBody["id"].(string) + "/submissions"
	payload := map[string]any{"classifications": []any{
		map[string]any{"record_id": "r1", "category": "bug", "evidence": "x"},
	}}
	status1, body1, _ := doJSON(t, http.MethodPost, url, "", payload)
	status2, body2, _ := doJSON(t, http.MethodPost, url, "", payload)
	if status1 != http.StatusCreated || status2 != http.StatusOK || body2["replayed"] != true {
		t.Fatalf("retry semantics wrong: %d %v / %d %v", status1, body1, status2, body2)
	}
	sub2 := body2["submission"].(map[string]any)
	if sub2["version"].(float64) != 1 {
		t.Fatalf("replayed submission must stay version 1, got %v", sub2["version"])
	}
}
