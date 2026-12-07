package mockapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func newTestServer() (*httptest.Server, *Store) {
	store := NewStore()
	mux := NewHandler(store).Routes()
	return httptest.NewServer(mux), store
}

func TestFeedSuccess(t *testing.T) {
	srv, store := newTestServer()
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/api/feed?latencyMs=0&owner=child")
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var feed FeedResponse
	if err := json.NewDecoder(resp.Body).Decode(&feed); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !feed.OK || feed.Owner != "child" || len(feed.Items) != store.SnapshotLen() {
		t.Fatalf("unexpected payload: %+v", feed)
	}
	if feed.Items[0].Title == "" || feed.Items[0].ID == "" {
		t.Fatalf("items must be renderable, got %+v", feed.Items[0])
	}
}

func TestFeedFailureIsStructuredNotEmptyList(t *testing.T) {
	srv, _ := newTestServer()
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/api/feed?latencyMs=0&fail=timeout")
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", resp.StatusCode)
	}
	var feed FeedResponse
	if err := json.NewDecoder(resp.Body).Decode(&feed); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if feed.OK {
		t.Fatal("failure response must report ok=false")
	}
	if feed.Error == nil || feed.Error.Message == "" {
		t.Fatal("failure response must carry a structured error body")
	}
	if len(feed.Items) != 0 {
		t.Fatalf("failure payload must not carry items, got %d", len(feed.Items))
	}
}

func TestMarkEchoesOwner(t *testing.T) {
	srv, _ := newTestServer()
	defer srv.Close()

	resp, err := http.Post(srv.URL+"/api/items/item-01/mark?latencyMs=0", "application/json",
		reader(`{"owner":"child"}`))
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	defer resp.Body.Close()

	var action ActionResponse
	if err := json.NewDecoder(resp.Body).Decode(&action); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !action.OK || action.Owner != "child" || action.Item == nil || action.Item.ID != "item-01" {
		t.Fatalf("unexpected action payload: %+v", action)
	}
}

func TestReorderRenumbersSiblings(t *testing.T) {
	srv, store := newTestServer()
	defer srv.Close()

	resp, err := http.Post(srv.URL+"/api/items/item-01/reorder?latencyMs=0&toOrder=3",
		"application/json", reader(`{"owner":"parent"}`))
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	defer resp.Body.Close()

	var action ActionResponse
	if err := json.NewDecoder(resp.Body).Decode(&action); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !action.OK || action.FromOrder != 0 || action.ToOrder != 3 {
		t.Fatalf("unexpected reorder payload: %+v", action)
	}

	items := store.List()
	if items[3].ID != "item-01" {
		t.Fatalf("item-01 should now be at order 3, got %s at position 3", items[3].ID)
	}
}

func TestReorderMissingOrderRejected(t *testing.T) {
	srv, _ := newTestServer()
	defer srv.Close()

	resp, err := http.Post(srv.URL+"/api/items/item-01/reorder?latencyMs=0",
		"application/json", reader(`{}`))
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", resp.StatusCode)
	}
}

func TestHealth(t *testing.T) {
	srv, _ := newTestServer()
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
}

func reader(body string) *strings.Reader { return strings.NewReader(body) }
