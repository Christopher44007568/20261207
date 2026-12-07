package offline

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPageSampleOfflineDegradesExternalModules(t *testing.T) {
	online := BuildPageSample(false)
	if len(online.Degraded) != 0 {
		t.Fatalf("online mode should degrade nothing, got %v", online.Degraded)
	}
	if online.Banner != "" {
		t.Fatalf("online mode should have no banner, got %q", online.Banner)
	}

	offline := BuildPageSample(true)
	if offline.Banner == "" {
		t.Fatal("offline mode must show a banner")
	}
	for _, id := range []string{"feed", "search"} {
		if !contains(offline.Degraded, id) {
			t.Fatalf("external module %q must be degraded offline", id)
		}
	}
	for _, id := range []string{"drafts", "history", "views"} {
		if !contains(offline.Available, id) {
			t.Fatalf("local module %q must stay available offline", id)
		}
	}
	for _, m := range offline.Modules {
		if m.External && (!m.Degraded || m.Available || m.DegradeTip == "") {
			t.Fatalf("external module %q not marked degraded: %+v", m.ID, m)
		}
	}
}

func TestRestoreOfflineDraftsWinOverOldCache(t *testing.T) {
	s := NewStore()
	s.Seed([]Draft{
		{ID: "a", Title: "旧缓存", UpdatedAt: 100, Origin: "server"},
		{ID: "b", Title: "旧缓存B", UpdatedAt: 100, Origin: "server"},
	})
	resp := s.Restore(RestoreRequest{
		OfflineDrafts: []Draft{
			{ID: "a", Title: "离线新草稿", UpdatedAt: 200, Origin: "offline"},
			{ID: "c", Title: "离线新增", UpdatedAt: 200, Origin: "offline"},
		},
		KnownRevs: map[string]int64{"a": 100, "b": 100},
	})
	if got := s.Drafts(); len(got) != 3 {
		t.Fatalf("expected 3 drafts after restore, got %d", len(got))
	}
	for _, d := range s.Drafts() {
		if d.ID == "a" && d.Title != "离线新草稿" {
			t.Fatalf("offline draft must override old cache, got %q", d.Title)
		}
	}
	// Only the necessary delta is returned: "c" is new to the client,
	// "a" changed; "b" was already known at rev 100.
	if len(resp.Delta) != 2 {
		t.Fatalf("expected delta of 2, got %d: %+v", len(resp.Delta), resp.Delta)
	}
	for _, d := range resp.Delta {
		if d.ID == "b" {
			t.Fatal("unchanged draft b must not be re-sent")
		}
	}
}

func TestRestoreNeverOverwritesNewerOfflineDraft(t *testing.T) {
	s := NewStore()
	s.Seed([]Draft{{ID: "a", Title: "离线期间的新草稿", UpdatedAt: 300, Origin: "offline"}})
	// A stale client replays an older version of the same draft.
	s.Restore(RestoreRequest{
		OfflineDrafts: []Draft{{ID: "a", Title: "旧版本", UpdatedAt: 100, Origin: "offline"}},
	})
	if got := s.Drafts()[0]; got.Title != "离线期间的新草稿" {
		t.Fatalf("newer offline draft must not be overwritten, got %q", got.Title)
	}
}

func TestImportedHistoryIsReadOnlyAndLiveOpsContinue(t *testing.T) {
	s := NewStore()
	s.Seed([]Draft{{ID: "live", Title: "当前草稿", UpdatedAt: 1, Origin: "server"}})
	n := s.ImportHistory([]Draft{{ID: "old-1", Title: "历史快照", UpdatedAt: 50}})
	if n != 1 || len(s.History()) != 1 {
		t.Fatal("import must append to history")
	}
	if err := s.MutateHistory(Draft{ID: "old-1"}); err != ErrHistoryReadOnly {
		t.Fatalf("history mutation must fail with ErrHistoryReadOnly, got %v", err)
	}
	// Current operations continue against the live cache, untouched by import.
	resp := s.Restore(RestoreRequest{
		OfflineDrafts: []Draft{{ID: "live", Title: "当前草稿 v2", UpdatedAt: 2, Origin: "offline"}},
	})
	if len(resp.Merged) != 1 || s.Drafts()[0].Title != "当前草稿 v2" {
		t.Fatal("live draft operations must continue after history import")
	}
	if s.History()[0].Origin != "history" {
		t.Fatal("imported records must be tagged as history")
	}
}

func TestSyncViewsUpdatesInsteadOfDuplicating(t *testing.T) {
	dst := NewView("board")
	initial := []ViewObject{{ID: "1", Title: "卡片", State: "todo", Rev: 1}}
	_, inserted := SyncViews(dst, nil, initial)
	if inserted != 1 || len(dst.Objects) != 1 {
		t.Fatalf("first sync must insert, got inserted=%d total=%d", inserted, len(dst.Objects))
	}
	// Sync the same object again with a newer revision.
	updated, inserted := SyncViews(dst, nil, []ViewObject{{ID: "1", Title: "卡片", State: "done", Rev: 2}})
	if updated != 1 || inserted != 0 {
		t.Fatalf("existing object must be updated not duplicated, updated=%d inserted=%d", updated, inserted)
	}
	if len(dst.Objects) != 1 {
		t.Fatalf("sync must not duplicate existing objects, total=%d", len(dst.Objects))
	}
	if dst.Objects["1"].State != "done" {
		t.Fatalf("existing object must be updated in place, got %+v", dst.Objects["1"])
	}
}

func TestHTTPStubs(t *testing.T) {
	srv := NewServer()
	mux := http.NewServeMux()
	srv.Routes(mux)

	// Page sample honours the offline toggle field, repeatably.
	for _, want := range []bool{false, true, true, false} {
		url := "/api/page?offline=false"
		if want {
			url = "/api/page?offline=true"
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", url, nil))
		var page PageSample
		if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
			t.Fatal(err)
		}
		if page.Offline != want {
			t.Fatalf("page sample offline=%v, want %v", page.Offline, want)
		}
	}

	// External feed is paused offline, available online.
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/external/feed?offline=1", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("feed must be paused offline, got %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/external/feed", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("feed must work online, got %d", rec.Code)
	}

	// Simulated restore failure lets the client keep its local version.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("POST", "/api/restore?fail=1", bytes.NewReader([]byte(`{}`))))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("simulated restore failure must return 502, got %d", rec.Code)
	}

	// History mutation is rejected.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("PUT", "/api/history", nil))
	if rec.Code != http.StatusConflict {
		t.Fatalf("history must be read-only, got %d", rec.Code)
	}
}

func contains(list []string, id string) bool {
	for _, v := range list {
		if v == id {
			return true
		}
	}
	return false
}
