package pcvm_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"pcvm/internal/pcvm"
)

type apiClient struct {
	t      *testing.T
	server *httptest.Server
}

func newAPIClient(t *testing.T, mgr *pcvm.Manager) *apiClient {
	t.Helper()
	server := httptest.NewServer(pcvm.NewMux(mgr))
	t.Cleanup(server.Close)
	return &apiClient{t: t, server: server}
}

func (c *apiClient) do(method, path string, body any) (int, map[string]any) {
	c.t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			c.t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, c.server.URL+path, reader)
	if err != nil {
		c.t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		c.t.Fatalf("do %s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var decoded map[string]any
	_ = json.Unmarshal(raw, &decoded)
	return resp.StatusCode, decoded
}

func (c *apiClient) getPages(query url.Values) (int, map[string]any) {
	return c.do(http.MethodGet, "/api/pages?"+query.Encode(), nil)
}

func asMap(t *testing.T, value any) map[string]any {
	t.Helper()
	result, ok := value.(map[string]any)
	if !ok {
		t.Fatalf("expected object, got %T (%v)", value, value)
	}
	return result
}

func asSlice(t *testing.T, value any) []any {
	t.Helper()
	result, ok := value.([]any)
	if !ok {
		t.Fatalf("expected array, got %T", value)
	}
	return result
}

func fieldString(t *testing.T, record map[string]any, field string) string {
	t.Helper()
	fields := asMap(t, record["fields"])
	value, _ := fields[field].(string)
	return value
}

func TestEmbeddedSamplesLoadAndPaginate(t *testing.T) {
	source, err := pcvm.LoadEmbeddedSampleSource()
	if err != nil {
		t.Fatalf("load embedded samples: %v", err)
	}
	summaries := source.List()
	if len(summaries) != 3 {
		t.Fatalf("expected 3 business samples, got %d", len(summaries))
	}
	bizIDs := map[string]bool{}
	for _, summary := range summaries {
		bizIDs[summary.BizID] = true
	}
	for _, want := range []string{"order-page", "invoice-page", "ticket-page"} {
		if !bizIDs[want] {
			t.Fatalf("missing sample %s", want)
		}
	}

	page, err := source.Fetch(t.Context(), pcvm.FetchRequest{
		BizID: "order-page", Page: 1, PageSize: 5, DataVersion: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 12 || len(page.Records) != 5 || page.Records[0].ID != "O-1001" {
		t.Fatalf("unexpected v1 page1: total=%d records=%d first=%s", page.Total, len(page.Records), page.Records[0].ID)
	}
	last, err := source.Fetch(t.Context(), pcvm.FetchRequest{
		BizID: "order-page", Page: 3, PageSize: 5, DataVersion: 3,
	})
	if err != nil {
		t.Fatal(err)
	}
	if last.Total != 15 || len(last.Records) != 5 || last.Records[0].ID != "O-1011" || last.Records[4].ID != "O-1015" {
		t.Fatalf("unexpected v3 page3: %+v", last)
	}
	paid, err := source.Fetch(t.Context(), pcvm.FetchRequest{
		BizID: "order-page", Page: 1, PageSize: 5, DataVersion: 1,
		Filter: pcvm.Filter{Conditions: map[string]string{"status": "paid"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if paid.Total != 4 || len(paid.Records) != 4 {
		t.Fatalf("v1 paid filter should match 4 records, got total=%d n=%d", paid.Total, len(paid.Records))
	}
}

// TestHTTPReplayNarrative drives the full requirement story through the
// HTTP service keyed by business identifier.
func TestHTTPReplayNarrative(t *testing.T) {
	source, err := pcvm.LoadEmbeddedSampleSource()
	if err != nil {
		t.Fatal(err)
	}
	mgr := pcvm.NewManager(source, pcvm.Options{TTL: time.Hour})
	client := newAPIClient(t, mgr)

	if status, body := client.do(http.MethodGet, "/healthz", nil); status != http.StatusOK || body["ok"] != true {
		t.Fatalf("healthz failed: %d %v", status, body)
	}
	status, bizBody := client.do(http.MethodGet, "/api/biz", nil)
	if status != http.StatusOK {
		t.Fatalf("list biz: %d", status)
	}
	foundOrder := false
	for _, item := range asSlice(t, bizBody["biz"]) {
		if asMap(t, item)["bizId"] == "order-page" {
			foundOrder = true
		}
	}
	if !foundOrder {
		t.Fatalf("order-page missing from /api/biz")
	}

	status, sample := client.do(http.MethodGet, "/api/samples/order-page", nil)
	if status != http.StatusOK || sample["bizId"] != "order-page" || sample["currentVersion"] != float64(3) {
		t.Fatalf("sample fetch failed: %d %v", status, sample)
	}
	if status, _ = client.do(http.MethodGet, "/api/samples/missing-biz", nil); status != http.StatusNotFound {
		t.Fatalf("unknown biz should 404, got %d", status)
	}

	// Replay starts from data version 1.
	if status, body := client.do(http.MethodPost, "/api/versions/reset",
		map[string]any{"bizId": "order-page", "version": 1}); status != http.StatusOK {
		t.Fatalf("reset: %d %v", status, body)
	}

	pageQuery := func(extra url.Values) url.Values {
		q := url.Values{}
		q.Set("biz", "order-page")
		q.Set("page", "1")
		q.Set("page_size", "5")
		for key, values := range extra {
			q[key] = values
		}
		return q
	}

	status, first := client.getPages(pageQuery(nil))
	if status != http.StatusOK {
		t.Fatalf("first page visit: %d %v", status, first)
	}
	firstCache := asMap(t, first["cache"])
	if firstCache["hit"] != false || firstCache["servedFrom"] != "origin" {
		t.Fatalf("first visit should be origin miss: %+v", firstCache)
	}
	firstPage := asMap(t, first["page"])
	if firstPage["dataVersion"] != float64(1) {
		t.Fatalf("replay start should serve v1, got %v", firstPage["dataVersion"])
	}
	firstRecords := asSlice(t, firstPage["records"])
	if fieldString(t, asMap(t, firstRecords[0]), "status") != "paid" {
		t.Fatalf("v1 O-1001 should be paid")
	}

	status, second := client.getPages(pageQuery(nil))
	if status != http.StatusOK {
		t.Fatalf("second page visit: %d", status)
	}
	secondCache := asMap(t, second["cache"])
	if secondCache["hit"] != true || secondCache["servedFrom"] != "cache" || secondCache["state"] != "fresh" {
		t.Fatalf("repeat visit should be fresh cache hit: %+v", secondCache)
	}

	// Data version 2 changes only page 1 in the fixture.
	status, advance := client.do(http.MethodPost, "/api/versions/advance", map[string]any{
		"bizId":    "order-page",
		"version":  2,
		"affected": []any{map[string]any{"page": 1, "pageSize": 5}},
	})
	if status != http.StatusOK || asMap(t, advance)["markedPages"] != float64(1) {
		t.Fatalf("advance should mark exactly page 1: %d %v", status, advance)
	}

	// Back navigation: cache first, old v1 page intact, new-version hint.
	status, back := client.getPages(pageQuery(nil))
	if status != http.StatusOK {
		t.Fatalf("back visit: %d %v", status, back)
	}
	backCache := asMap(t, back["cache"])
	if backCache["hit"] != true || backCache["updateAvailable"] != true {
		t.Fatalf("back visit must show cache with update hint: %+v", backCache)
	}
	backPage := asMap(t, back["page"])
	if backPage["dataVersion"] != float64(1) {
		t.Fatalf("first paint after change must remain v1 cache, got %v", backPage["dataVersion"])
	}
	backRecords := asSlice(t, backPage["records"])
	if fieldString(t, asMap(t, backRecords[0]), "status") != "paid" {
		t.Fatalf("old cached page must keep v1 O-1001=paid, no mixing")
	}

	// Explicit revalidation stores the v2 revision without touching v1.
	revalidateQuery := pageQuery(url.Values{"revalidate": {"1"}})
	status, refreshed := client.getPages(revalidateQuery)
	if status != http.StatusOK {
		t.Fatalf("revalidate: %d %v", status, refreshed)
	}
	refreshedPage := asMap(t, refreshed["page"])
	if refreshedPage["dataVersion"] != float64(2) {
		t.Fatalf("revalidate should serve v2, got %v", refreshedPage["dataVersion"])
	}
	refreshedRecords := asSlice(t, refreshedPage["records"])
	if fieldString(t, asMap(t, refreshedRecords[0]), "status") != "shipped" {
		t.Fatalf("v2 O-1001 should be shipped")
	}

	status, afterRefresh := client.getPages(pageQuery(nil))
	afterCache := asMap(t, afterRefresh["cache"])
	if afterCache["revision"] != float64(2) || afterCache["updateAvailable"] != false {
		t.Fatalf("current cache should be revision 2 fresh: %+v", afterCache)
	}

	// Filter scope isolation: paid filter at v2 has exactly 5 records.
	filteredQuery := pageQuery(url.Values{"filter": {`{"status":"paid"}`}})
	status, filtered := client.getPages(filteredQuery)
	if status != http.StatusOK {
		t.Fatalf("filtered page: %d %v", status, filtered)
	}
	filteredPage := asMap(t, filtered["page"])
	if filteredPage["total"] != float64(5) || len(asSlice(t, filteredPage["records"])) != 5 {
		t.Fatalf("v2 paid filter should return 5 records, got %v", filteredPage)
	}

	// Checkpoint rollback masks non-matching records using the pinned v1
	// revision; the cache itself keeps the full page.
	status, cpBody := client.do(http.MethodPost, "/api/checkpoints", map[string]any{
		"bizId":       "order-page",
		"name":        "HTTP 旧检查点·已支付 v1",
		"conditions":  map[string]string{"status": "paid"},
		"dataVersion": 1,
	})
	if status != http.StatusCreated {
		t.Fatalf("create checkpoint: %d %v", status, cpBody)
	}
	cpID := asMap(t, cpBody["checkpoint"])["id"].(string)
	if status, rollback := client.do(http.MethodPost, "/api/checkpoints/"+cpID+"/rollback", nil); status != http.StatusOK {
		t.Fatalf("rollback: %d %v", status, rollback)
	}
	status, rolled := client.getPages(pageQuery(nil))
	if status != http.StatusOK {
		t.Fatalf("rollback visit: %d %v", status, rolled)
	}
	view := asMap(t, rolled["view"])
	if view["visibleCount"] != float64(2) || view["hiddenCount"] != float64(3) {
		t.Fatalf("checkpoint view should hide 3 of 5, got %+v", view)
	}
	rolledPage := asMap(t, rolled["page"])
	rolledIDs := []string{}
	for _, record := range asSlice(t, rolledPage["records"]) {
		rolledIDs = append(rolledIDs, asMap(t, record)["id"].(string))
	}
	if len(rolledIDs) != 2 || rolledIDs[0] != "O-1001" || rolledIDs[1] != "O-1003" {
		t.Fatalf("masked visible ids should be O-1001,O-1003, got %v", rolledIDs)
	}

	// Preset sample checkpoint is seeded and listable.
	status, cpList := client.do(http.MethodGet, "/api/checkpoints?biz=order-page", nil)
	if status != http.StatusOK {
		t.Fatalf("list checkpoints: %d", status)
	}
	seeded := false
	for _, cp := range asSlice(t, cpList["checkpoints"]) {
		if asMap(t, cp)["id"] == "cp-order-paid-v1" {
			seeded = true
		}
	}
	if !seeded {
		t.Fatalf("preset checkpoint cp-order-paid-v1 should be seeded")
	}

	// Draft survives cache clear.
	status, draftBody := client.do(http.MethodPut, "/api/drafts", map[string]any{
		"bizId": "order-page", "page": 2, "content": "HTTP 草稿内容",
	})
	if status != http.StatusOK {
		t.Fatalf("save draft: %d %v", status, draftBody)
	}
	status, clearBody := client.do(http.MethodPost, "/api/cache/clear", map[string]any{"bizId": "order-page"})
	if status != http.StatusOK {
		t.Fatalf("clear cache: %d %v", status, clearBody)
	}
	clearResult := asMap(t, asMap(t, clearBody)["result"])
	if clearResult["removedSlots"].(float64) < 1 || clearResult["draftsPreserved"].(float64) < 1 {
		t.Fatalf("clear should remove slots and preserve draft count: %+v", clearResult)
	}
	status, draftGet := client.do(http.MethodGet, "/api/drafts?biz=order-page&page=2", nil)
	draft := draftGet["draft"]
	if draft == nil || asMap(t, draft)["content"] != "HTTP 草稿内容" {
		t.Fatalf("draft must survive clear: %d %v", status, draftGet)
	}

	// Batch versions stay pending until the receipt arrives.
	status, batchBody := client.do(http.MethodPost, "/api/batches", map[string]any{
		"bizId": "order-page",
		"records": []any{
			map[string]any{"id": "CV-HTTP-1", "page": 1, "dataVersion": 2},
			map[string]any{"id": "CV-HTTP-2", "page": 2, "dataVersion": 2},
		},
	})
	if status != http.StatusCreated {
		t.Fatalf("create batch: %d %v", status, batchBody)
	}
	batch := asMap(t, batchBody["batch"])
	batchID := batch["id"].(string)
	batchItems := asSlice(t, batch["items"])
	pendingItems := 0
	for _, item := range batchItems {
		if asMap(t, item)["status"] == pcvm.BatchPending {
			pendingItems++
		}
	}
	if batch["status"] != "pending" || len(batchItems) != 2 || pendingItems != 2 {
		t.Fatalf("batch should be pending with 2 items: %+v", batch)
	}
	status, gotBatch := client.do(http.MethodGet, "/api/batches/"+batchID, nil)
	if status != http.StatusOK || asMap(t, gotBatch["batch"])["status"] != "pending" {
		t.Fatalf("batch should remain pending before receipt: %d %v", status, gotBatch)
	}
	status, receiptBody := client.do(http.MethodPost, "/api/batches/"+batchID+"/receipt",
		map[string]any{"receiptId": "receipt-http-001"})
	if status != http.StatusOK {
		t.Fatalf("deliver receipt: %d %v", status, receiptBody)
	}
	confirmed := asMap(t, receiptBody["batch"])
	if confirmed["status"] != "confirmed" || confirmed["receiptId"] != "receipt-http-001" {
		t.Fatalf("batch should be confirmed by receipt: %+v", confirmed)
	}

	// Error handling.
	if status, _ = client.do(http.MethodGet, "/api/pages", nil); status != http.StatusBadRequest {
		t.Fatalf("missing biz should 400, got %d", status)
	}
	if status, _ = client.do(http.MethodPost, "/api/batches/no-such-batch/receipt",
		map[string]any{"receiptId": "r"}); status != http.StatusNotFound {
		t.Fatalf("unknown batch receipt should 404, got %d", status)
	}
}
