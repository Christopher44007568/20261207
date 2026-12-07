package contractapi

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func newTestHTTPServer(t *testing.T, webDir string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(NewServer(webDir).Handler())
}

func decodeResponse(t *testing.T, response *http.Response, destination any) {
	t.Helper()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	if err := json.Unmarshal(body, destination); err != nil {
		t.Fatalf("decode %s: %v; body=%s", response.Request.URL.Path, err, string(body))
	}
}

func TestHealthAndSampleContract(t *testing.T) {
	server := newTestHTTPServer(t, "")
	defer server.Close()

	health, err := http.Get(server.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer health.Body.Close()
	if health.StatusCode != http.StatusOK {
		t.Fatalf("health status = %d", health.StatusCode)
	}

	response, err := http.Get(server.URL + SampleEndpoint + "?componentId=catalog-picker&version=2")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(response.Body)
		t.Fatalf("sample status = %d body=%s", response.StatusCode, string(body))
	}

	var sample SampleResponse
	decodeResponse(t, response, &sample)
	if sample.ContractType != catalogSelectionContract || sample.Version != 2 {
		t.Fatalf("unexpected contract: %s v%d", sample.ContractType, sample.Version)
	}
	if sample.DataStatus != "sample" || sample.Placeholder {
		t.Fatalf("standard sample must be real sample: status=%s placeholder=%v", sample.DataStatus, sample.Placeholder)
	}
	if len(sample.Items) != 3 || sample.ItemCount != 3 {
		t.Fatalf("items = %d count=%d", len(sample.Items), sample.ItemCount)
	}
	if sample.Checksum != CanonicalChecksum(sample.Items) {
		t.Fatalf("checksum mismatch: response=%s local=%s", sample.Checksum, CanonicalChecksum(sample.Items))
	}
	if sample.ChecksumAlgorithm != ChecksumAlgorithm {
		t.Fatalf("unexpected checksum algorithm %q", sample.ChecksumAlgorithm)
	}
	if len(sample.Dependencies) < 2 || sample.Dependencies[0].Status != "available" {
		t.Fatalf("dependencies not available: %+v", sample.Dependencies)
	}
}

func TestSampleScenariosExposePlaceholderAndMissingDependency(t *testing.T) {
	server := newTestHTTPServer(t, "")
	defer server.Close()

	placeholderResponse, err := http.Get(server.URL + SampleEndpoint + "?scenario=placeholder")
	if err != nil {
		t.Fatal(err)
	}
	defer placeholderResponse.Body.Close()
	var placeholder SampleResponse
	decodeResponse(t, placeholderResponse, &placeholder)
	if !placeholder.Placeholder || placeholder.DataStatus != "placeholder" {
		t.Fatalf("placeholder scenario not marked: %+v", placeholder)
	}
	if len(placeholder.Items) != 1 || !strings.HasPrefix(placeholder.Items[0].ID, "PLACEHOLDER-") {
		t.Fatalf("placeholder item unexpected: %+v", placeholder.Items)
	}

	missingResponse, err := http.Get(server.URL + SampleEndpoint + "?scenario=missing-dependency")
	if err != nil {
		t.Fatal(err)
	}
	defer missingResponse.Body.Close()
	var missing SampleResponse
	decodeResponse(t, missingResponse, &missing)
	found := false
	for _, dependency := range missing.Dependencies {
		if dependency.ID == "catalog-search-index" && dependency.Status == "missing" && dependency.Endpoint == "/api/catalog/search" {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing dependency not returned: %+v", missing.Dependencies)
	}
}

func TestModifyConflictAndCheckpointRollbackOverHTTP(t *testing.T) {
	server := newTestHTTPServer(t, "")
	defer server.Close()

	createBody := strings.NewReader(`{"label":"HTTP 检查点"}`)
	createResponse, err := http.Post(server.URL+"/api/self-loop/checkpoints", "application/json", createBody)
	if err != nil {
		t.Fatal(err)
	}
	var created struct {
		Checkpoint Checkpoint `json:"checkpoint"`
	}
	decodeResponse(t, createResponse, &created)
	createResponse.Body.Close()
	if createResponse.StatusCode != http.StatusCreated || created.Checkpoint.ID == "" {
		t.Fatalf("create checkpoint status=%d checkpoint=%+v", createResponse.StatusCode, created.Checkpoint)
	}

	conflictBody := strings.NewReader(`{"kind":"contract","expectedRevision":99,"contract":{"eventContractVersion":9}}`)
	conflictResponse, err := http.Post(server.URL+"/api/self-loop/modify", "application/json", conflictBody)
	if err != nil {
		t.Fatal(err)
	}
	defer conflictResponse.Body.Close()
	if conflictResponse.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409, got %d", conflictResponse.StatusCode)
	}
	var errorResponse ErrorResponse
	decodeResponse(t, conflictResponse, &errorResponse)
	if errorResponse.Code != "VERSION_CONFLICT" {
		t.Fatalf("unexpected error code %q", errorResponse.Code)
	}

	const writers = 12
	var wg sync.WaitGroup
	errCh := make(chan error, writers)
	for i := 0; i < writers; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			body := fmt.Sprintf(`{"kind":"record","source":"http-concurrent","record":{"id":"race-%02d","value":{"index":%d}}}`, index, index)
			response, err := http.Post(server.URL+"/api/self-loop/modify", "application/json", strings.NewReader(body))
			if err != nil {
				errCh <- err
				return
			}
			defer response.Body.Close()
			if response.StatusCode != http.StatusOK {
				payload, _ := io.ReadAll(response.Body)
				errCh <- fmt.Errorf("writer %d status %d: %s", index, response.StatusCode, payload)
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		if err != nil {
			t.Fatal(err)
		}
	}

	rollbackResponse, err := http.Post(server.URL+"/api/self-loop/checkpoints/"+created.Checkpoint.ID+"/rollback", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	defer rollbackResponse.Body.Close()
	if rollbackResponse.StatusCode != http.StatusOK {
		payload, _ := io.ReadAll(rollbackResponse.Body)
		t.Fatalf("rollback status=%d body=%s", rollbackResponse.StatusCode, payload)
	}
	var rollback RollbackResponse
	decodeResponse(t, rollbackResponse, &rollback)
	if !rollback.OK || len(rollback.Preserved) != writers {
		t.Fatalf("rollback preserved=%d want %d; response=%+v", len(rollback.Preserved), writers, rollback)
	}

	stateResponse, err := http.Get(server.URL + "/api/self-loop/state")
	if err != nil {
		t.Fatal(err)
	}
	defer stateResponse.Body.Close()
	var state StateDTO
	decodeResponse(t, stateResponse, &state)
	if len(state.Records) != writers {
		t.Fatalf("state records=%d want %d", len(state.Records), writers)
	}
}

func TestStaticWebDirectoryServed(t *testing.T) {
	webDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<!doctype html><title>ok</title>"), 0o644); err != nil {
		t.Fatal(err)
	}
	server := newTestHTTPServer(t, webDir)
	defer server.Close()

	response, err := http.Get(server.URL + "/index.html")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusOK || !strings.Contains(string(body), "ok") {
		t.Fatalf("static response status=%d body=%s", response.StatusCode, body)
	}

	apiResponse, err := http.Get(server.URL + "/api/missing")
	if err != nil {
		t.Fatal(err)
	}
	defer apiResponse.Body.Close()
	if apiResponse.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown API status=%d want 404", apiResponse.StatusCode)
	}
}
