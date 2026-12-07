package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/local/record-threeway-merge/internal/engine"
	"github.com/local/record-threeway-merge/internal/store"
)

func newTestServer(t *testing.T) (*httptest.Server, *engine.Engine) {
	t.Helper()
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	eng := engine.New(st)
	return httptest.NewServer(NewServer(eng).Handler()), eng
}

func doJSON(t *testing.T, method, url string, body any) (int, map[string]any) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("http: %v", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	out := map[string]any{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatalf("unmarshal %q: %v", string(raw), err)
		}
	}
	return resp.StatusCode, out
}

func doJSONInto(t *testing.T, method, url string, body any, dst any) int {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	}
	req, _ := http.NewRequest(method, url, reader)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("http: %v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if dst != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, dst); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
	}
	return resp.StatusCode
}

func schemaPayload() map[string]any {
	return map[string]any{
		"fields": []map[string]any{
			{"name": "title", "kind": "scalar"},
			{"name": "unit_price", "kind": "scalar"},
			{"name": "quantity", "kind": "scalar"},
			{"name": "discount", "kind": "scalar"},
			{"name": "amount", "kind": "derived", "formula": "product", "depends_on": []string{"unit_price", "quantity"}},
			{"name": "total", "kind": "derived", "formula": "sum", "depends_on": []string{"amount", "discount"}},
		},
	}
}

func scalars(title string, price, qty, discount float64) []map[string]any {
	return []map[string]any{
		{"name": "title", "value": title},
		{"name": "unit_price", "value": price},
		{"name": "quantity", "value": qty},
		{"name": "discount", "value": discount},
	}
}

func TestHTTPFullMergeFlowWithStableFieldOrder(t *testing.T) {
	srv, _ := newTestServer(t)
	defer srv.Close()
	base := srv.URL

	if status, body := doJSON(t, http.MethodPut, base+"/v1/objects/invoice/schema", schemaPayload()); status != http.StatusOK {
		t.Fatalf("schema status=%d body=%v", status, body)
	}
	saveBody := map[string]any{"expected_version": 0, "fields": scalars("base", 10, 2, -1)}
	if status, body := doJSON(t, http.MethodPut, base+"/v1/objects/invoice/records/inv-1", saveBody); status != http.StatusOK {
		t.Fatalf("save status=%d body=%v", status, body)
	}

	mergeBody := map[string]any{
		"remote_label": "tab-2",
		"local":        scalars("local title", 20, 2, -1),
		"remote":       scalars("remote title", 10, 5, -1),
	}
	var session engine.SessionView
	if status := doJSONInto(t, http.MethodPost, base+"/v1/objects/invoice/records/inv-1/merge-sessions", mergeBody, &session); status != http.StatusCreated {
		t.Fatalf("start merge status=%d", status)
	}

	wantOrder := []string{"title", "unit_price", "quantity", "discount", "amount", "total"}
	if len(session.Fields) != len(wantOrder) {
		t.Fatalf("field count = %d", len(session.Fields))
	}
	for i, name := range wantOrder {
		if session.Fields[i].Name != name {
			t.Fatalf("field order = %v, want %v", fieldNames(session.Fields), wantOrder)
		}
	}
	if session.Status != "open" || session.Conflicts != 1 {
		t.Fatalf("session = %+v", session)
	}
	if session.Fields[0].Status != engine.StatusConflict || !session.Fields[0].Selectable {
		t.Fatalf("title field = %+v", session.Fields[0])
	}

	// Committing with an open conflict is a 409 and the record stays intact.
	if status, body := doJSON(t, http.MethodPost, base+"/v1/objects/invoice/merge-sessions/"+session.ID+"/commit", nil); status != http.StatusConflict {
		t.Fatalf("commit status=%d body=%v", status, body)
	}

	choice := map[string]any{"field_name": "title", "side": "local"}
	var resolved engine.SessionView
	if status := doJSONInto(t, http.MethodPost, base+"/v1/objects/invoice/merge-sessions/"+session.ID+"/choices", choice, &resolved); status != http.StatusOK {
		t.Fatalf("choice status=%d", status)
	}
	if resolved.Status != "resolved" || resolved.Fields[0].Choice != "local" {
		t.Fatalf("resolved session = %+v", resolved)
	}
	// Derived amount follows remote quantity 5 and chosen local price 20.
	var amount, total any
	for _, f := range resolved.Fields {
		if f.Name == "amount" {
			amount = f.Merged
		}
		if f.Name == "total" {
			total = f.Merged
		}
	}
	if amount != float64(100) || total != float64(99) {
		t.Fatalf("derived amount=%v total=%v", amount, total)
	}

	// Undo restores the original three-way value and clears the choice.
	var undone engine.SessionView
	if status := doJSONInto(t, http.MethodPost, base+"/v1/objects/invoice/merge-sessions/"+session.ID+"/undo", nil, &undone); status != http.StatusOK {
		t.Fatalf("undo status=%d", status)
	}
	if undone.Fields[0].Merged != "base" || undone.Fields[0].Choice != "" || undone.Status != "open" {
		t.Fatalf("undo session = %+v", undone)
	}

	// Re-apply and commit; the stored record advances one version atomically.
	doJSONInto(t, http.MethodPost, base+"/v1/objects/invoice/merge-sessions/"+session.ID+"/choices", choice, &resolved)
	if status, body := doJSON(t, http.MethodPost, base+"/v1/objects/invoice/merge-sessions/"+session.ID+"/commit", nil); status != http.StatusOK {
		t.Fatalf("commit status=%d body=%v", status, body)
	}
	var rec store.Record
	if status := doJSONInto(t, http.MethodGet, base+"/v1/objects/invoice/records/inv-1", nil, &rec); status != http.StatusOK {
		t.Fatalf("get record status=%d", status)
	}
	if len(rec.Versions) != 2 {
		t.Fatalf("versions = %d, want 2", len(rec.Versions))
	}
	if names := fieldNamesOfRecord(rec.Current().Fields); !equalStrings(names, wantOrder) {
		t.Fatalf("stored field order = %v, want %v", names, wantOrder)
	}
}

func TestHTTPIdenticalChangeAndErrorStatuses(t *testing.T) {
	srv, _ := newTestServer(t)
	defer srv.Close()
	base := srv.URL
	doJSON(t, http.MethodPut, base+"/v1/objects/invoice/schema", schemaPayload())
	doJSON(t, http.MethodPut, base+"/v1/objects/invoice/records/inv-1",
		map[string]any{"expected_version": 0, "fields": scalars("base", 10, 2, 0)})

	edit := scalars("same", 10, 2, 0)
	body := map[string]any{"local": edit, "remote": edit}
	var session engine.SessionView
	if status := doJSONInto(t, http.MethodPost, base+"/v1/objects/invoice/records/inv-1/merge-sessions", body, &session); status != http.StatusCreated {
		t.Fatalf("merge status=%d", status)
	}
	if session.Status != "resolved" {
		t.Fatalf("identical edits status = %q, want resolved", session.Status)
	}

	// Writing a derived field is a 422 validation failure.
	bad := map[string]any{"expected_version": 1, "fields": append(scalars("x", 1, 1, 0),
		map[string]any{"name": "amount", "value": 999})}
	if status, resp := doJSON(t, http.MethodPut, base+"/v1/objects/invoice/records/inv-1", bad); status != http.StatusUnprocessableEntity {
		t.Fatalf("derived write status=%d body=%v", status, resp)
	}
	// Stale expected_version is an explicit 409.
	stale := map[string]any{"expected_version": 99, "fields": scalars("x", 1, 1, 0)}
	if status, resp := doJSON(t, http.MethodPut, base+"/v1/objects/invoice/records/inv-1", stale); status != http.StatusConflict {
		t.Fatalf("stale write status=%d body=%v", status, resp)
	}
	// Unknown session is 404; an existing session reached via another object is 409.
	if status, _ := doJSON(t, http.MethodGet, base+"/v1/objects/invoice/merge-sessions/merge_missing", nil); status != http.StatusNotFound {
		t.Fatalf("missing session status=%d, want 404", status)
	}
}

func TestHTTPRetryAndCrossObjectIsolation(t *testing.T) {
	srv, _ := newTestServer(t)
	defer srv.Close()
	base := srv.URL
	doJSON(t, http.MethodPut, base+"/v1/objects/invoice/schema", schemaPayload())
	doJSON(t, http.MethodPut, base+"/v1/objects/invoice/records/inv-1",
		map[string]any{"expected_version": 0, "fields": scalars("base", 10, 2, 0)})

	body := map[string]any{
		"local":  scalars("local", 10, 2, 0),
		"remote": scalars("remote", 10, 2, 0),
	}
	var session engine.SessionView
	doJSONInto(t, http.MethodPost, base+"/v1/objects/invoice/records/inv-1/merge-sessions", body, &session)

	// Record changes underneath the session.
	doJSON(t, http.MethodPut, base+"/v1/objects/invoice/records/inv-1",
		map[string]any{"expected_version": 1, "fields": scalars("advanced", 10, 2, 0)})
	doJSON(t, http.MethodPost, base+"/v1/objects/invoice/merge-sessions/"+session.ID+"/choices",
		map[string]any{"field_name": "title", "side": "local"})
	if status, resp := doJSON(t, http.MethodPost, base+"/v1/objects/invoice/merge-sessions/"+session.ID+"/commit", nil); status != http.StatusConflict {
		t.Fatalf("stale commit status=%d body=%v", status, resp)
	}

	retryBody := map[string]any{
		"local":  scalars("advanced", 10, 2, 0),
		"remote": scalars("advanced", 12, 2, 0),
	}
	var fresh engine.SessionView
	if status := doJSONInto(t, http.MethodPost, base+"/v1/objects/invoice/merge-sessions/"+session.ID+"/retry", retryBody, &fresh); status != http.StatusCreated {
		t.Fatalf("retry status=%d", status)
	}
	if fresh.ID == session.ID || fresh.BaseVersion != 2 || fresh.Conflicts != 0 {
		t.Fatalf("retry session not rebound: %+v", fresh)
	}

	// The old session cannot be reached as if it belonged to another object.
	if status, _ := doJSON(t, http.MethodGet, base+"/v1/objects/other/merge-sessions/"+session.ID, nil); status != http.StatusConflict {
		t.Fatalf("cross-object read status=%d, want 409", status)
	}
}

func fieldNames(fields []engine.FieldView) []string {
	out := make([]string, len(fields))
	for i, f := range fields {
		out[i] = f.Name
	}
	return out
}

func fieldNamesOfRecord(fields []store.RecordField) []string {
	out := make([]string, len(fields))
	for i, f := range fields {
		out[i] = f.Name
	}
	return out
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
