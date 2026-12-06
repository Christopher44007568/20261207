package timeline

import (
	"testing"
	"time"
)

func ms(t time.Time) int64 { return t.UnixMilli() }

func TestViewportIntersectionAndClipping(t *testing.T) {
	store := NewStore(SeedEvents())
	def := DefaultWindow()

	// 缩小到只覆盖 evt-06 的中段，制造左右裁剪。
	evt06 := mustEvent(t, store, "evt-06")
	mid := evt06.StartAt.Add(10 * time.Hour)
	q := Query{WindowStart: ms(mid), WindowEnd: ms(mid.Add(4 * time.Hour))}
	resp := store.Viewport(q, def)

	if resp.WindowStart != ms(mid) || resp.WindowEnd != ms(mid.Add(4*time.Hour)) {
		t.Fatalf("viewport window changed: %+v", resp)
	}
	var found *VisibleEvent
	for i := range resp.VisibleEvents {
		if resp.VisibleEvents[i].ID == "evt-06" {
			found = &resp.VisibleEvents[i]
		}
	}
	if found == nil {
		t.Fatal("evt-06 should intersect the window")
	}
	if !found.Clipped || found.ClippedSide != "both" {
		t.Fatalf("evt-06 should be clipped both sides, got %+v", found)
	}
}

func TestFilterKeepsWindowAndReportsOrderedIDs(t *testing.T) {
	store := NewStore(SeedEvents())
	def := DefaultWindow()
	q := Query{
		WindowStart: ms(def.Start),
		WindowEnd:   ms(def.End),
		Statuses:    []string{"active"},
	}
	resp := store.Viewport(q, def)
	if resp.WindowStart != ms(def.Start) || resp.WindowEnd != ms(def.End) {
		t.Fatal("filter must not move the window")
	}
	if len(resp.OrderedIDs) == 0 || len(resp.OrderedIDs) != len(resp.VisibleEvents) {
		t.Fatalf("ordered ids must mirror visible events: %+v", resp)
	}
	for _, ev := range resp.VisibleEvents {
		if ev.Status != "active" {
			t.Fatalf("filter leaked status %q", ev.Status)
		}
		if ev.Clipped {
			t.Fatalf("default window must not clip events: %+v", ev)
		}
	}
}

func TestStableIDRelocationAfterUpdate(t *testing.T) {
	store := NewStore(SeedEvents())
	def := DefaultWindow()
	before := store.Viewport(Query{WindowStart: ms(def.Start), WindowEnd: ms(def.End)}, def)
	idxBefore := indexOf(before.OrderedIDs, "evt-07")

	ev, _ := store.Get("evt-07")
	ev.Title = "前端开发（视口管理）"
	ev.Status = "done"
	store.Upsert(ev)

	after := store.Viewport(Query{WindowStart: ms(def.Start), WindowEnd: ms(def.End)}, def)
	idxAfter := indexOf(after.OrderedIDs, "evt-07")
	if idxBefore != idxAfter {
		t.Fatalf("stable id moved index: %d -> %d", idxBefore, idxAfter)
	}
	if after.Revision <= before.Revision {
		t.Fatalf("revision should advance: %d -> %d", before.Revision, after.Revision)
	}
	updated, _ := store.Get("evt-07")
	if updated.Title != "前端开发（视口管理）" || updated.Status != "done" {
		t.Fatalf("update not applied: %+v", updated)
	}
}

func TestInvalidWindowFallsBackToDefault(t *testing.T) {
	store := NewStore(SeedEvents())
	def := DefaultWindow()
	resp := store.Viewport(Query{WindowStart: 100, WindowEnd: 50}, def)
	if resp.WindowStart != ms(def.Start) || resp.WindowEnd != ms(def.End) {
		t.Fatalf("invalid window must fall back to default: %+v", resp)
	}
}

func mustEvent(t *testing.T, store *Store, id string) Event {
	t.Helper()
	ev, ok := store.Get(id)
	if !ok {
		t.Fatalf("missing %s", id)
	}
	return ev
}

func indexOf(ids []string, id string) int {
	for i, v := range ids {
		if v == id {
			return i
		}
	}
	return -1
}
