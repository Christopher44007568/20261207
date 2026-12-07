package pcvm_test

import (
	"context"
	"testing"
	"time"

	"pcvm/internal/pcvm"
)

func demoSample() *pcvm.Sample {
	record := func(id, status string) pcvm.Record {
		return pcvm.Record{ID: id, Fields: map[string]any{"status": status, "tier": "standard"}}
	}
	return &pcvm.Sample{
		BizID:           "demo",
		Title:           "Demo business",
		DefaultPageSize: 3,
		CurrentVersion:  2,
		Versions: []pcvm.SampleVersion{
			{Version: 1, Records: []pcvm.Record{
				record("D-1", "active"), record("D-2", "archived"), record("D-3", "active"),
				record("D-4", "active"), record("D-5", "archived"), record("D-6", "active"),
				record("D-7", "active"),
			}},
			{Version: 2, Records: []pcvm.Record{
				record("D-1", "archived"), record("D-2", "archived"), record("D-3", "active"),
				record("D-4", "active"), record("D-5", "archived"), record("D-6", "archived"),
				record("D-7", "active"), record("D-8", "active"),
			}},
		},
	}
}

func newTestManager(t *testing.T) (*pcvm.Manager, *pcvm.FakeClock) {
	t.Helper()
	clock := pcvm.NewFakeClock(time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC))
	source := pcvm.NewSampleSource(demoSample())
	mgr := pcvm.NewManager(source, pcvm.Options{TTL: time.Hour, Clock: clock})
	mgr.ResetScenario("demo", 1)
	return mgr, clock
}

func demoPageReq(page int, conditions map[string]string) pcvm.PageRequest {
	filter := pcvm.Filter{}
	if len(conditions) > 0 {
		filter.Conditions = conditions
	}
	return pcvm.PageRequest{BizID: "demo", Filter: filter, Page: page}.Normalize(3)
}

func mustVisit(t *testing.T, mgr *pcvm.Manager, req pcvm.PageRequest, opts ...pcvm.VisitOptions) *pcvm.VisitResult {
	t.Helper()
	option := pcvm.VisitOptions{}
	if len(opts) > 0 {
		option = opts[0]
	}
	result, err := mgr.Visit(context.Background(), req, option)
	if err != nil {
		t.Fatalf("Visit(%s): unexpected error: %v", req.CacheKey(), err)
	}
	return result
}

func recordStatus(t *testing.T, result *pcvm.VisitResult, id string) string {
	t.Helper()
	for _, record := range result.Page.Records {
		if record.ID == id {
			status, _ := record.Fields["status"].(string)
			return status
		}
	}
	t.Fatalf("record %s not found in page %v", id, result.Page.Records)
	return ""
}

func keysContain(keys []string, want string) bool {
	for _, key := range keys {
		if key == want {
			return true
		}
	}
	return false
}

// 需求 1+4：缓存条目记录数据版本与过期时间；TTL 过期后仍可缓存优先展示，
// 但状态变为 stale 并提示可能需要更新。
func TestEntryRecordsVersionAndExpiry(t *testing.T) {
	mgr, clock := newTestManager(t)
	req := demoPageReq(1, nil)

	first := mustVisit(t, mgr, req)
	if first.Cache.Hit || first.Cache.ServedFrom != "origin" {
		t.Fatalf("first visit should miss cache and fetch origin, got %+v", first.Cache)
	}
	if first.Cache.CachedDataVersion != 1 || first.Page.DataVersion != 1 {
		t.Fatalf("entry should record data version 1, got cache=%d page=%d", first.Cache.CachedDataVersion, first.Page.DataVersion)
	}
	if !first.Cache.ExpiresAt.Equal(clock.Now().Add(time.Hour)) {
		t.Fatalf("expiry should be now+TTL, got %s", first.Cache.ExpiresAt)
	}

	clock.Advance(2 * time.Hour)
	second := mustVisit(t, mgr, req)
	if !second.Cache.Hit || second.Cache.ServedFrom != "cache" {
		t.Fatalf("expired entry must still be served from cache first, got %+v", second.Cache)
	}
	if !second.Cache.Expired || second.Cache.State != pcvm.CacheStateStale {
		t.Fatalf("after TTL entry must be expired/stale, got expired=%v state=%s", second.Cache.Expired, second.Cache.State)
	}
	if !second.Cache.MaybeUpdate || second.Cache.UpdateAvailable {
		t.Fatalf("TTL expiry alone should flag maybeUpdate without known new version, got %+v", second.Cache)
	}
}

// 需求 2+5：筛选变化只影响对应筛选作用域的页；切换筛选不清理其它筛选缓存，
// 按筛选硬失效也只删除匹配作用域。
func TestFilterChangeInvalidatesOnlyRelatedPages(t *testing.T) {
	mgr, _ := newTestManager(t)
	allP1 := demoPageReq(1, nil)
	allP2 := demoPageReq(2, nil)
	activeP1 := demoPageReq(1, map[string]string{"status": "active"})
	activeKey := activeP1.CacheKey()

	mustVisit(t, mgr, allP1)
	mustVisit(t, mgr, allP2)
	mustVisit(t, mgr, activeP1)

	filterKey := (pcvm.Filter{Conditions: map[string]string{"status": "active"}}).Key()
	result, err := mgr.Invalidate(pcvm.InvalidateRequest{
		Selector: pcvm.Selector{BizID: "demo", FilterKey: filterKey},
		Reason:   pcvm.ReasonFilterChanged,
	})
	if err != nil {
		t.Fatalf("invalidate: %v", err)
	}
	if result.MarkedEntries != 1 || len(result.Keys) != 1 || result.Keys[0] != activeKey {
		t.Fatalf("only the active-filter page should be marked, got %+v", result)
	}
	if entry := mgr.Cache().Get(allP1.CacheKey()); entry == nil || entry.Stale {
		t.Fatalf("unfiltered page 1 must stay fresh")
	}
	if entry := mgr.Cache().Get(allP2.CacheKey()); entry == nil || entry.Stale {
		t.Fatalf("unfiltered page 2 must stay fresh")
	}
	if entry := mgr.Cache().Get(activeKey); entry == nil || !entry.Stale || entry.StaleReason != pcvm.ReasonFilterChanged {
		t.Fatalf("active-filter page must be marked stale with filter reason, got %+v", entry)
	}

	// Switching to another filter is a separate cache scope and must not
	// evict the previously visited unfiltered pages.
	archivedP1 := demoPageReq(1, map[string]string{"status": "archived"})
	archived := mustVisit(t, mgr, archivedP1)
	if archived.Cache.ServedFrom != "origin" {
		t.Fatalf("new filter scope should fetch origin once, got %s", archived.Cache.ServedFrom)
	}
	if mgr.Cache().Get(allP1.CacheKey()) == nil {
		t.Fatalf("switching filter must not remove other filter caches")
	}

	hard, err := mgr.Invalidate(pcvm.InvalidateRequest{
		Selector: pcvm.Selector{BizID: "demo", FilterKey: filterKey},
		Hard:     true,
	})
	if err != nil {
		t.Fatalf("hard invalidate: %v", err)
	}
	if hard.RemovedSlots != 1 {
		t.Fatalf("hard filter invalidation should remove one slot, got %+v", hard)
	}
	if mgr.Cache().Get(activeKey) != nil {
		t.Fatalf("filtered slot should be deleted after hard invalidation")
	}
	if mgr.Cache().Get(allP1.CacheKey()) == nil {
		t.Fatalf("other scopes must survive hard filter invalidation")
	}
}

// 需求 3：数据版本变化时只失效声明受影响的页；未受影响页保持新鲜且无更新提示。
func TestDataVersionChangeInvalidatesOnlyAffectedPages(t *testing.T) {
	mgr, _ := newTestManager(t)
	p1 := demoPageReq(1, nil)
	p2 := demoPageReq(2, nil)
	p3 := demoPageReq(3, nil)
	mustVisit(t, mgr, p1)
	mustVisit(t, mgr, p2)
	p3Result := mustVisit(t, mgr, p3)
	if len(p3Result.Page.Records) != 1 || p3Result.Page.Records[0].ID != "D-7" {
		t.Fatalf("page 3 at v1 should contain only D-7, got %+v", p3Result.Page.Records)
	}

	advance, err := mgr.AdvanceVersion(context.Background(), pcvm.AdvanceRequest{
		BizID:    "demo",
		Version:  2,
		Affected: []pcvm.PageRef{{Page: 1}, {Page: 2}},
	})
	if err != nil {
		t.Fatalf("advance: %v", err)
	}
	if advance.MarkedPages != 2 {
		t.Fatalf("expected 2 marked pages, got %+v", advance)
	}
	if !keysContain(advance.MarkedKeys, p1.CacheKey()) || !keysContain(advance.MarkedKeys, p2.CacheKey()) {
		t.Fatalf("marked keys should be p1/p2, got %v", advance.MarkedKeys)
	}
	if keysContain(advance.MarkedKeys, p3.CacheKey()) {
		t.Fatalf("page 3 must not be invalidated: %v", advance.MarkedKeys)
	}

	p1Back := mustVisit(t, mgr, p1)
	if !p1Back.Cache.UpdateAvailable || p1Back.Cache.CachedDataVersion != 1 || p1Back.Cache.ScopeDataVersion != 2 {
		t.Fatalf("back on changed page must show v1 cache with new-version hint, got %+v", p1Back.Cache)
	}
	if recordStatus(t, p1Back, "D-1") != "active" {
		t.Fatalf("cached old page must keep v1 D-1=active, got %s", recordStatus(t, p1Back, "D-1"))
	}

	p3Back := mustVisit(t, mgr, p3)
	if p3Back.Cache.State != pcvm.CacheStateFresh || p3Back.Cache.UpdateAvailable {
		t.Fatalf("unaffected page 3 must stay fresh without update hint, got %+v", p3Back.Cache)
	}
}

// 需求 3+6：回溯先显示缓存并标注新版本；重新校验产生独立新修订，
// 新版本替换不得混入旧页，旧修订仍可回溯。
func TestBackNavigationCacheFirstAndVersionReplacementNoMix(t *testing.T) {
	mgr, _ := newTestManager(t)
	p1 := demoPageReq(1, nil)
	p2 := demoPageReq(2, nil)
	old := mustVisit(t, mgr, p1)
	if recordStatus(t, old, "D-1") != "active" {
		t.Fatalf("setup: v1 D-1 should be active")
	}
	mustVisit(t, mgr, p2)

	if _, err := mgr.AdvanceVersion(context.Background(), pcvm.AdvanceRequest{
		BizID: "demo", Version: 2, Affected: []pcvm.PageRef{{Page: 1}},
	}); err != nil {
		t.Fatal(err)
	}

	back := mustVisit(t, mgr, p1)
	if !back.Cache.Hit || back.Cache.ServedFrom != "cache" {
		t.Fatalf("back navigation must prefer cache, got %+v", back.Cache)
	}
	if !back.Cache.UpdateAvailable {
		t.Fatalf("back navigation must flag possible new version")
	}
	if recordStatus(t, back, "D-1") != "active" {
		t.Fatalf("first paint must be the untouched v1 page (D-1 active)")
	}

	refreshed, err := mgr.Revalidate(context.Background(), p1, pcvm.VisitOptions{})
	if err != nil {
		t.Fatalf("revalidate: %v", err)
	}
	if refreshed.Cache.ServedFrom != "origin" || refreshed.Cache.CachedDataVersion == 0 {
		t.Fatalf("revalidate should store a fresh origin revision, got %+v", refreshed.Cache)
	}
	if refreshed.Page.DataVersion != 2 || recordStatus(t, refreshed, "D-1") != "archived" {
		t.Fatalf("new revision must be v2 with D-1 archived, got version=%d", refreshed.Page.DataVersion)
	}

	key := p1.CacheKey()
	revisions := mgr.Cache().Revisions(key)
	if len(revisions) != 2 {
		t.Fatalf("expected two immutable revisions, got %d", len(revisions))
	}
	if revisions[0].Payload.DataVersion != 1 || revisions[0].Payload.Records[0].Fields["status"] != "active" {
		t.Fatalf("old v1 revision must remain intact and unmerged")
	}
	if revisions[1].Payload.DataVersion != 2 || revisions[1].Payload.Records[0].Fields["status"] != "archived" {
		t.Fatalf("new v2 revision must contain only new data")
	}

	again := mustVisit(t, mgr, p1)
	if again.Cache.Revision != 2 || again.Cache.ServedFrom != "cache" {
		t.Fatalf("subsequent visit should serve new revision from cache, got %+v", again.Cache)
	}
	if recordStatus(t, again, "D-1") != "archived" {
		t.Fatalf("current cache must be the v2 page")
	}

	// Revalidating page 1 must not rewrite page 2's revision history.
	if page2 := mgr.Cache().Get(p2.CacheKey()); page2 == nil || page2.Revision != 1 || page2.DataVersion != 1 {
		t.Fatalf("page 2 should keep its own v1 revision, got %+v", page2)
	}
}

// 需求 6：清理缓存不删除当前页草稿。
func TestClearCachePreservesDraft(t *testing.T) {
	mgr, _ := newTestManager(t)
	p1 := demoPageReq(1, nil)
	mustVisit(t, mgr, p1)

	draftReq := pcvm.DraftRequest{BizID: "demo", Page: 1, Content: "当前页未提交草稿"}
	saved := mgr.Drafts().Save(draftReq)
	if saved.Key == "" || saved.Content != "当前页未提交草稿" {
		t.Fatalf("draft save failed: %+v", saved)
	}

	result := mgr.ClearCache("demo")
	if result.RemovedSlots < 1 {
		t.Fatalf("cache should have removed slots, got %+v", result)
	}
	if result.DraftsPreserved != 1 {
		t.Fatalf("clear result must report preserved draft, got %+v", result)
	}
	if mgr.Cache().Len() != 0 {
		t.Fatalf("cache should be empty after clear")
	}
	got := mgr.Drafts().GetRequest(draftReq)
	if got == nil || got.Content != "当前页未提交草稿" {
		t.Fatalf("draft must survive cache clear, got %+v", got)
	}
}

// 需求 7：批量处理多条缓存版本记录时，提交回执到达前全部保持未确认。
func TestBatchVersionsStayPendingUntilReceipt(t *testing.T) {
	mgr, _ := newTestManager(t)
	records := []pcvm.VersionRecord{
		{ID: "CV-1", Page: 1, DataVersion: 1, Checksum: "a"},
		{ID: "CV-2", Page: 2, DataVersion: 1, Checksum: "b"},
		{ID: "CV-3", Page: 3, DataVersion: 1, Checksum: "c"},
	}
	batch := mgr.Batches().StartBatch("demo", records)
	if batch.Status != pcvm.BatchPending || len(batch.Items) != 3 {
		t.Fatalf("new batch must be pending with 3 items, got %+v", batch)
	}
	if batch.ConfirmedCount() != 0 || batch.PendingCount() != 3 {
		t.Fatalf("all items must be unconfirmed before receipt")
	}
	for _, item := range batch.Items {
		if item.Status != pcvm.BatchPending || item.ReceiptID != "" {
			t.Fatalf("item %s must stay pending without receipt: %+v", item.Record.ID, item)
		}
	}
	if unconfirmed := mgr.Batches().UnconfirmedRecords("demo"); len(unconfirmed) != 3 {
		t.Fatalf("unconfirmed version records should be 3, got %d", len(unconfirmed))
	}

	if _, err := mgr.Batches().DeliverReceipt(batch.ID, ""); err != pcvm.ErrEmptyReceipt {
		t.Fatalf("empty receipt should be rejected, got %v", err)
	}
	if _, err := mgr.Batches().DeliverReceipt("batch-missing", "r1"); err != pcvm.ErrBatchNotFound {
		t.Fatalf("unknown batch should be ErrBatchNotFound, got %v", err)
	}

	confirmed, err := mgr.Batches().DeliverReceipt(batch.ID, "receipt-20261207-1")
	if err != nil {
		t.Fatalf("deliver receipt: %v", err)
	}
	if confirmed.Status != pcvm.BatchConfirmed || confirmed.ReceiptID != "receipt-20261207-1" || confirmed.ConfirmedAt == nil {
		t.Fatalf("batch should be confirmed with receipt, got %+v", confirmed)
	}
	if confirmed.ConfirmedCount() != 3 || confirmed.PendingCount() != 0 {
		t.Fatalf("all items must be confirmed after receipt")
	}
	if unconfirmed := mgr.Batches().UnconfirmedRecords("demo"); len(unconfirmed) != 0 {
		t.Fatalf("no unconfirmed records should remain, got %d", len(unconfirmed))
	}

	again, err := mgr.Batches().DeliverReceipt(batch.ID, "receipt-20261207-1")
	if err != nil || again.Status != pcvm.BatchConfirmed {
		t.Fatalf("same receipt redelivery must be idempotent, err=%v", err)
	}
	if _, err := mgr.Batches().DeliverReceipt(batch.ID, "different-receipt"); err != pcvm.ErrReceiptMismatch {
		t.Fatalf("different receipt on confirmed batch must fail, got %v", err)
	}
}

// 需求 8：界面回退到旧检查点时只隐藏不符合条件的记录，缓存与原始页不删除。
func TestCheckpointRollbackOnlyHidesNonMatching(t *testing.T) {
	mgr, _ := newTestManager(t)
	p1 := demoPageReq(1, nil)
	mustVisit(t, mgr, p1) // v1 page1: D-1 active, D-2 archived, D-3 active

	cp := mgr.Checkpoints().Create("demo", "旧检查点·仅 active", map[string]string{"status": "active"}, 1, "")
	if _, err := mgr.Checkpoints().Rollback(cp.ID); err != nil {
		t.Fatalf("rollback: %v", err)
	}
	if active := mgr.Checkpoints().ActiveID("demo"); active != cp.ID {
		t.Fatalf("active checkpoint should be %s, got %s", cp.ID, active)
	}

	rolled := mustVisit(t, mgr, p1)
	if rolled.Checkpoint == nil || rolled.View == nil {
		t.Fatalf("rollback visit should carry checkpoint view")
	}
	if rolled.View.VisibleCount != 2 || rolled.View.HiddenCount != 1 {
		t.Fatalf("expected 2 visible / 1 hidden, got %+v", rolled.View)
	}
	if len(rolled.Page.Records) != 2 || rolled.Page.Records[0].ID != "D-1" || rolled.Page.Records[1].ID != "D-3" {
		t.Fatalf("masked page should show only D-1,D-3, got %+v", rolled.Page.Records)
	}
	if len(rolled.View.Hidden) != 1 || rolled.View.Hidden[0].ID != "D-2" {
		t.Fatalf("hidden record should be D-2, got %+v", rolled.View.Hidden)
	}

	// The cached snapshot must still contain all three records.
	cached := mgr.Cache().Get(p1.CacheKey())
	if cached == nil || len(cached.Payload.Records) != 3 {
		t.Fatalf("checkpoint masking must not mutate/delete cached records, got %+v", cached)
	}
	if pinned := mgr.Cache().RevisionAt(p1.CacheKey(), 1); pinned == nil || len(pinned.Payload.Records) != 3 {
		t.Fatalf("old checkpoint revision must remain available")
	}

	// Clearing the active view restores the full cached page.
	mgr.Checkpoints().ClearActive("demo")
	full := mustVisit(t, mgr, p1)
	if full.View != nil || len(full.Page.Records) != 3 {
		t.Fatalf("clearing checkpoint should restore all records, got view=%+v records=%d", full.View, len(full.Page.Records))
	}

	// Explicit checkpoint id works per-request without changing active state.
	explicit := mustVisit(t, mgr, p1, pcvm.VisitOptions{CheckpointID: cp.ID})
	if explicit.View == nil || explicit.View.VisibleCount != 2 {
		t.Fatalf("explicit checkpoint should mask per request, got %+v", explicit.View)
	}
}
