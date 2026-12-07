import test from "node:test";
import assert from "node:assert/strict";

import { diffRows } from "../../web/js/row-patch.js";

const BEFORE = [
  { id: "1", title: "One", status: "available", group: "A", updated: "2026-01-01", selected: false },
  { id: "2", title: "Two", status: "available", group: "A", updated: "2026-01-02", selected: false },
  { id: "3", title: "Three", status: "review", group: "B", updated: "2026-01-03", selected: true },
];

test("one changed item updates one row and reuses the rest", () => {
  const after = BEFORE.map((row) => ({ ...row }));
  after[1].title = "Two updated";
  const diff = diffRows(BEFORE, after);
  assert.equal(diff.stats.fullRefresh, false);
  assert.equal(diff.stats.reused, 3);
  assert.equal(diff.stats.updated, 1);
  assert.equal(diff.stats.added, 0);
  assert.equal(diff.stats.removed, 0);
  assert.deepEqual(diff.operations, [{ type: "update", id: "2", index: 1 }]);
});

test("reordering existing rows moves nodes instead of rebuilding the list", () => {
  const diff = diffRows(BEFORE, [BEFORE[2], BEFORE[0], BEFORE[1]]);
  assert.equal(diff.stats.reused, 3);
  assert.equal(diff.stats.added, 0);
  assert.equal(diff.stats.removed, 0);
  assert.equal(diff.stats.fullRefresh, false);
  assert.ok(diff.operations.every((operation) => operation.type === "move"));
});
