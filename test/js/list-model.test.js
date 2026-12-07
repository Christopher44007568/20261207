import test from "node:test";
import assert from "node:assert/strict";

import { SortableFilterModel } from "../../web/js/list-model.js";

const ITEMS = [
  { id: "1", title: "Bravo", status: "available", group: "A", updated: "2026-01-02", selected: true, rank: 1 },
  { id: "2", title: "Alpha", status: "review", group: "A", updated: "2026-01-04", selected: false, rank: 2 },
  { id: "3", title: "Delta", status: "available", group: "B", updated: "2026-01-01", selected: true, rank: 3 },
  { id: "4", title: "Charlie", status: "available", group: "B", updated: "2026-01-03", selected: false, rank: 4 },
];

test("sort and filter keep the focused item and expose separate readable counts", () => {
  const model = new SortableFilterModel(ITEMS, { focusId: "2" });
  const filtered = model.setFilter("available");
  assert.equal(filtered.resultCount, 3);
  assert.equal(filtered.selectedCount, 2);
  assert.equal(filtered.resultText, "结果 3 项");
  assert.equal(filtered.selectionText, "已选择 2 项");
  assert.ok(filtered.groupText.includes("A 组"));
  assert.match(filtered.summary, /筛选完成/);

  const sorted = model.setSort("title");
  assert.deepEqual(sorted.results.map((item) => item.id), ["1", "4", "3"]);
  assert.equal(sorted.focus.id, "3");
  assert.equal(sorted.focus.position, 3);
  assert.match(sorted.summary, /当前焦点：第 3 项，共 3 项：Delta/);
});

test("cancelling sort restores original order and announces the current focus", () => {
  const model = new SortableFilterModel(ITEMS, { focusId: "2" });
  model.setSort("title", "desc");
  const cancelled = model.cancelSort();
  assert.deepEqual(cancelled.results.map((item) => item.id), ["1", "2", "3", "4"]);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.focus.id, "2");
  assert.equal(cancelled.focus.position, 2);
  assert.match(cancelled.summary, /已取消排序，恢复原顺序/);
  assert.match(cancelled.summary, /当前焦点：第 2 项，共 4 项：Alpha/);
});

test("restoring a filter produces a current summary, not a stale filtered one", () => {
  const model = new SortableFilterModel(ITEMS, { focusId: "1" });
  const filtered = model.setFilter("review");
  assert.equal(filtered.resultCount, 1);
  assert.equal(filtered.focus.id, "2");
  const restored = model.restoreFilter();
  assert.equal(restored.resultCount, 4);
  assert.match(restored.summary, /已恢复筛选/);
  assert.match(restored.summary, /当前焦点：第 2 项，共 4 项：Alpha/);
});

test("incremental data changes do not report a full refresh", () => {
  const model = new SortableFilterModel(ITEMS, { focusId: "3" });
  const result = model.applyIncrementalChanges([
    { id: "3", title: "Delta updated" },
    { id: "4" },
    { id: "1" },
  ]);
  assert.equal(result.fullRefresh, false);
  assert.equal(result.updated, 1);
  assert.equal(result.reused, 2);
  assert.equal(result.added, 0);
  assert.equal(model.snapshot().focus.id, "3");
});
