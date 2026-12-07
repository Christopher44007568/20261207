package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHealthAndOrderedFeedRoutes(t *testing.T) {
	srv := httptest.NewServer(Handler())
	defer srv.Close()

	response, err := http.Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("health status = %d", response.StatusCode)
	}

	response, err = http.Get(srv.URL + "/api/feed?target=following&request_id=req-http")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("feed status = %d", response.StatusCode)
	}
	var payload struct {
		RequestID string `json:"requestId"`
		Sequence  int64  `json:"sequence"`
		Target    string `json:"target"`
		Items     []any  `json:"items"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if payload.RequestID != "req-http" || payload.Target != "following" || payload.Sequence < 1 {
		t.Fatalf("unexpected envelope: %+v", payload)
	}
	if len(payload.Items) != 8 {
		t.Fatalf("items = %d, want 8", len(payload.Items))
	}
}

func TestFeedRouteDoesNotInventPrerequisites(t *testing.T) {
	srv := httptest.NewServer(Handler())
	defer srv.Close()

	response, err := http.Get(srv.URL + "/api/feed?target=following")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("missing request ID status = %d", response.StatusCode)
	}

	response, err = http.Get(srv.URL + "/api/feed?target=invented&request_id=req")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("unknown target status = %d", response.StatusCode)
	}
}

func TestFrontendIsEmbedded(t *testing.T) {
	srv := httptest.NewServer(Handler())
	defer srv.Close()

	response, err := http.Get(srv.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body := make([]byte, 4096)
	n, _ := response.Body.Read(body)
	page := string(body[:n])
	if !strings.Contains(page, "下拉刷新协调器") {
		t.Fatalf("index page not embedded: %q", page)
	}
	if response.Header.Get("Content-Security-Policy") == "" {
		t.Fatal("security headers missing")
	}
}
