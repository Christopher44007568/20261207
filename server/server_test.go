package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/example/phasecoordinator/samples"
)

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	return httptest.NewServer(NewHandler("", ""))
}

func TestListAndGetSamples(t *testing.T) {
	server := newTestServer(t)
	t.Cleanup(server.Close)

	resp, err := http.Get(server.URL + "/api/samples")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list status = %d", resp.StatusCode)
	}
	var got []samples.Sample
	if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if len(got) != len(samples.All())+len(samples.Extra()) {
		t.Fatalf("sample count = %d", len(got))
	}

	resp2, err := http.Get(server.URL + "/api/samples/interrupt-enter")
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("get status = %d", resp2.StatusCode)
	}

	resp3, err := http.Get(server.URL + "/api/samples/unknown")
	if err != nil {
		t.Fatal(err)
	}
	defer resp3.Body.Close()
	if resp3.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", resp3.StatusCode)
	}
}

func TestDraftEndpointsAreRejected(t *testing.T) {
	server := newTestServer(t)
	t.Cleanup(server.Close)

	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		req, _ := http.NewRequest(method, server.URL+"/api/drafts/anything", nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotImplemented {
			t.Fatalf("%s drafts: expected 501, got %d", method, resp.StatusCode)
		}
	}
}

func TestCORSHeaders(t *testing.T) {
	server := newTestServer(t)
	t.Cleanup(server.Close)

	req, _ := http.NewRequest(http.MethodOptions, server.URL+"/api/samples", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("preflight status = %d", resp.StatusCode)
	}
	if resp.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatal("missing CORS allow-origin header")
	}
}
