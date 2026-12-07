package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"cachepreview/internal/cachepreview"
)

func newTestServer(t *testing.T, failOn string) (*Server, *cachepreview.Store) {
	t.Helper()
	st := cachepreview.NewStore()
	st.Upsert(cachepreview.IndexRecord{ID: "doc-1", Kind: cachepreview.KindDocument,
		SizeBytes: 1000, OfflineFeature: "离线阅读"})
	st.Upsert(cachepreview.IndexRecord{ID: "log-1", Kind: cachepreview.KindLog,
		SizeBytes: 50, OfflineFeature: "诊断日志"})
	st.Upsert(cachepreview.IndexRecord{ID: "shared-1", Kind: cachepreview.KindThumbnail,
		SizeBytes: 70, SharedWith: []string{"a", "b"}, OfflineFeature: "缩略图浏览"})
	st.Upsert(cachepreview.IndexRecord{ID: "inuse-1", Kind: cachepreview.KindDraft,
		SizeBytes: 25, UsedBy: []string{"composer"}, OfflineFeature: "邮件草稿"})
	if failOn != "" {
		st.SetDeleteHook(func(id string) error {
			if id == failOn {
				return errors.New("injected failure")
			}
			return nil
		})
	}
	return NewServer(cachepreview.NewManager(st), t.TempDir()), st
}

func doRequest(t *testing.T, h http.Handler, method, path string, body any) (int, Envelope) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, reader)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var env Envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("response is not JSON envelope: %v", err)
	}
	return rec.Code, env
}

func previewIDFromEnvelope(t *testing.T, env Envelope) string {
	t.Helper()
	raw, err := json.Marshal(env.Data)
	if err != nil {
		t.Fatal(err)
	}
	var preview cachepreview.Preview
	if err := json.Unmarshal(raw, &preview); err != nil {
		t.Fatal(err)
	}
	return preview.PreviewID
}

func TestScanSelectExecuteHappyPath(t *testing.T) {
	srv, _ := newTestServer(t, "")

	code, env := doRequest(t, srv.Mux, http.MethodPost, "/api/previews", nil)
	if code != http.StatusCreated || !env.OK {
		t.Fatalf("scan code=%d env=%+v", code, env)
	}
	id := previewIDFromEnvelope(t, env)

	code, env = doRequest(t, srv.Mux, http.MethodPut, "/api/previews/"+id+"/selection",
		map[string]any{"selection": []string{"doc-1", "log-1", "inuse-1", "shared-1"}})
	if code != http.StatusOK || !env.OK {
		t.Fatalf("select code=%d env=%+v", code, env)
	}
	raw, _ := json.Marshal(env.Data)
	var preview cachepreview.Preview
	if err := json.Unmarshal(raw, &preview); err != nil {
		t.Fatal(err)
	}
	if preview.SelectionSummary.ReclaimableBytes != 1050 || len(preview.SelectionSummary.BlockedIDs) != 2 {
		t.Fatalf("summary = %+v", preview.SelectionSummary)
	}

	code, env = doRequest(t, srv.Mux, http.MethodPost, "/api/previews/"+id+"/execute", nil)
	if code != http.StatusOK || !env.OK || env.Status != "succeeded" {
		t.Fatalf("execute code=%d env=%+v", code, env)
	}
}

func TestExecuteFailureRollbackReturnsConflict(t *testing.T) {
	srv, store := newTestServer(t, "log-1")
	_, env := doRequest(t, srv.Mux, http.MethodPost, "/api/previews", nil)
	id := previewIDFromEnvelope(t, env)
	doRequest(t, srv.Mux, http.MethodPut, "/api/previews/"+id+"/selection",
		map[string]any{"selection": []string{"doc-1", "log-1"}})

	code, env := doRequest(t, srv.Mux, http.MethodPost, "/api/previews/"+id+"/execute", nil)
	if code != http.StatusConflict || env.OK {
		t.Fatalf("code=%d env=%+v, want conflict/not-ok", code, env)
	}
	if env.Status != "rolled_back" {
		t.Fatalf("status = %s, want rolled_back", env.Status)
	}
	if store.DeletedCount() != 0 {
		t.Fatal("cache index must be fully restored after failure")
	}
	records := store.ActiveRecords()
	if len(records) != 4 {
		t.Fatalf("restored record count = %d, want 4", len(records))
	}
}

func TestStalePreviewReturnsGoneAndRejectsLaterWrites(t *testing.T) {
	srv, store := newTestServer(t, "")
	_, env := doRequest(t, srv.Mux, http.MethodPost, "/api/previews", nil)
	id := previewIDFromEnvelope(t, env)

	code, _ := doRequest(t, srv.Mux, http.MethodPost, "/api/previews/"+id+"/stale", nil)
	if code != http.StatusOK {
		t.Fatalf("stale code = %d", code)
	}
	code, env = doRequest(t, srv.Mux, http.MethodGet, "/api/previews/"+id, nil)
	if code != http.StatusGone || env.Error == nil || env.Error.Code != "stale_preview" {
		t.Fatalf("get after stale code=%d env=%+v", code, env)
	}
	code, _ = doRequest(t, srv.Mux, http.MethodPost, "/api/previews/"+id+"/execute", nil)
	if code != http.StatusGone {
		t.Fatalf("execute after stale code = %d, want 410", code)
	}
	if store.DeletedCount() != 0 {
		t.Fatal("stale responses must never mutate cache")
	}
}

func TestImportLegacyV1(t *testing.T) {
	srv, _ := newTestServer(t, "")
	payload := map[string]any{
		"schemaVersion": 1,
		"previewId":     "pv-old",
		"items": []map[string]any{
			{"id": "doc-9", "type": "document", "bytes": 42, "offlineFeature": "离线阅读"},
		},
	}
	code, env := doRequest(t, srv.Mux, http.MethodPost, "/api/imports",
		map[string]any{"payload": payload})
	if code != http.StatusCreated || !env.OK || env.Status != "imported" {
		t.Fatalf("import code=%d env=%+v", code, env)
	}
	body := responseBody(t, srv, "/api/previews/pv-old")
	if !strings.Contains(body, `"rebuildCost":"high"`) {
		t.Fatal("imported preview should expose migrated rebuild cost")
	}
}

func responseBody(t *testing.T, srv *Server, path string) string {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	rec := httptest.NewRecorder()
	srv.Mux.ServeHTTP(rec, req)
	return rec.Body.String()
}
