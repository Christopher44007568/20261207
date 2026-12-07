// 运行：node web/js/model.test.mjs
import assert from "node:assert/strict";
import { SortableModel } from "./model.js";
import { computeSync } from "./sync.js";

const snapshot = {
  groups: [
    { id: "a", title: "A", accepts: ["task", "bug"] },
    { id: "b", title: "B", accepts: ["task"] },
  ],
  items: [
    { id: "i1", groupId: "a", label: "一", type: "task", assignee: "x", estimate: 1, order: 0 },
    { id: "i2", groupId: "a", label: "二", type: "bug", assignee: "", estimate: 0, order: 1 },
    { id: "i3", groupId: "b", label: "三", type: "task", assignee: "y", estimate: 2, order: 0 },
  ],
};

// 稳定身份排序：order 相同按 id 字典序。
{
  const m = new SortableModel(snapshot);
  m.items.get("i1").order = 0;
  m.items.get("i2").order = 0;
  assert.deepEqual(m.itemsOf("a").map((i) => i.id), ["i1", "i2"]);
}

// 合法放置：bug 不能进只收 task 的分组。
{
  const m = new SortableModel(snapshot);
  assert.equal(m.canDrop(["i2"], "b"), false);
  assert.equal(m.canDrop(["i1", "i3"], "a"), true);
  assert.equal(m.canDrop(["i1", "i2"], "b"), false);
}

// 批量移动 = 一个撤销事务。
{
  const m = new SortableModel(snapshot);
  m.begin();
  m.move(["i1", "i2"], "b", 0); // 含 bug，非法，应失败
  m.commit("非法批量");
  assert.equal(m.undoStack.length, 0, "非法移动不应产生撤销条目");

  m.begin();
  assert.equal(m.move(["i1", "i3"], "a", 2), true);
  m.commit("合法批量");
  assert.equal(m.undoStack.length, 1, "批量移动只形成一个撤销事务");
  m.undo();
  assert.deepEqual(m.itemsOf("a").map((i) => i.id), ["i1", "i2"]);
  assert.deepEqual(m.itemsOf("b").map((i) => i.id), ["i3"]);
}

// 取消（rollback）恢复原顺序。
{
  const m = new SortableModel(snapshot);
  const before = m.snapshotPlacements();
  m.begin();
  m.move(["i1"], "b", 0);
  m.rollback();
  assert.deepEqual(m.snapshotPlacements(), before);
}

// 恢复旧版本前可比对后续提交。
{
  const m = new SortableModel(snapshot);
  m.begin();
  m.move(["i1"], "b", 1);
  m.commit("移动一");
  const target = m.commits[0].seq;
  const cmp = m.compareWithLaterCommits(target);
  assert.equal(cmp.laterCount, m.commits.length - 1);
  assert.ok(cmp.diffs.some((d) => d.includes("一")));
  assert.equal(m.restore(target), true);
  assert.deepEqual(m.itemsOf("a").map((i) => i.id), ["i1", "i2"]);
}

// 同步前置条件：缺受理人/工时的条目被暂停并给出原因，不填假值。
{
  const m = new SortableModel(snapshot);
  const { synced, paused } = computeSync(m);
  assert.equal(paused.length, 1);
  assert.equal(paused[0].item.id, "i2");
  assert.ok(paused[0].reasons.includes("缺少受理人"));
  assert.ok(paused[0].reasons.includes("缺少工时"));
  for (const s of synced) {
    assert.ok(s.assignee && s.estimate > 0, "同步视图不得出现假值");
  }
}

console.log("model.test.mjs: all assertions passed");
