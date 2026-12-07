import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AnnotationModel,
  planBatch,
  makeOpId,
} from "../../web/js/model.js";

const labels = [
  { id: "defect", key: "1", name: "产品缺陷", short: "缺陷", color: "#d64545" },
  { id: "feature", key: "2", name: "功能建议", short: "建议", color: "#2f6fed" },
  { id: "consult", key: "3", name: "使用咨询", short: "咨询", color: "#8a5cf6" },
];

const samples = [
  { id: "s1", seq: 1, channel: "App", text: "白屏崩溃", receivedAt: "2026-12-01T09:00:00+08:00", baseLabel: "defect" },
  { id: "s2", seq: 2, channel: "Web", text: "希望加导出", receivedAt: "2026-12-02T09:00:00+08:00", baseLabel: null },
  { id: "s3", seq: 3, channel: "小程序", text: "图片旋转", receivedAt: "2026-12-03T09:00:00+08:00", baseLabel: null },
  { id: "s4", seq: 4, channel: "工单", text: "退款未到账", receivedAt: "2026-12-04T09:00:00+08:00", baseLabel: null },
  { id: "s5", seq: 5, channel: "App", text: "深色模式好评", receivedAt: "2026-12-05T09:00:00+08:00", baseLabel: null },
];

function createModel() {
  return new AnnotationModel({ labels, samples, now: () => 1000 });
}

test("初始光标是第一条稳定 ID，草稿按 ID 初始化为原标签", () => {
  const model = createModel();
  assert.equal(model.cursorId, "s1");
  assert.equal(model.working.s1, "defect");
  assert.equal(model.working.s2, null);
  assert.equal(model.rowModel("s1").labelName, "产品缺陷");
});

test("筛选/排序变化只改派生顺序，当前样本按稳定 ID 保持", () => {
  const model = createModel();
  model.applyLabel("s3", "consult");
  model.setCursor("s3");

  const seqOrder = model.computeView();
  assert.deepEqual(seqOrder, ["s1", "s2", "s3", "s4", "s5"]);

  model.setSort("time-desc");
  const descOrder = model.computeView();
  assert.deepEqual(descOrder, ["s5", "s4", "s3", "s2", "s1"]);
  assert.equal(model.cursorId, "s3", "排序后光标仍指向 s3 稳定 ID");
  assert.equal(model.working.s3, "consult", "草稿跟随样本 ID");

  const vm = model.rowModel("s3");
  assert.equal(vm.labelId, "consult");
  assert.equal(vm.current, true);
  assert.equal(descOrder.indexOf("s3"), 2, "s3 在新顺序里位于第 3 行，但草稿没有按行号错位");

  model.setSort("seq");
  model.setFilter("unlabeled");
  const unlabeled = model.computeView();
  assert.deepEqual(unlabeled, ["s2", "s4", "s5"], "s1 有原标签、s3 已标注，均被过滤");
  assert.equal(model.cursorId, "s3", "筛选隐藏当前样本时光标 ID 仍保持");
  assert.equal(model.rowModel("s3").current, true);
});

test("筛选/排序/查询不修改任何标注草稿", () => {
  const model = createModel();
  model.applyLabel("s2", "feature");
  model.applyLabel("s4", "consult");
  const before = { ...model.working };
  model.setFilter("label:feature");
  model.setSort("text");
  model.setQuery("退款");
  assert.deepEqual(model.working, before);
  model.setQuery("");
  model.setFilter("all");
  assert.deepEqual(model.working, before);
});

test("撤销恢复原标签并把队列位置带回被修改样本", () => {
  const model = createModel();
  // s1 原有标签 defect，改成 feature 后撤销应恢复 defect
  model.setCursor("s1");
  model.applyLabel("s1", "feature");
  assert.equal(model.working.s1, "feature");
  const undo1 = model.undo();
  assert.equal(undo1.entry.id, "s1");
  assert.equal(model.working.s1, "defect", "恢复原标签");
  assert.equal(model.cursorId, "s1", "队列位置回到 s1");

  // 在 s2 标注后导航到 s4 再标注，撤销最近一次应回到 s4 并恢复空标签
  model.setCursor("s2");
  model.applyLabel("s2", "feature");
  model.setCursor("s4");
  model.applyLabel("s4", "consult");
  assert.equal(model.cursorId, "s4");
  const undo2 = model.undo();
  assert.equal(undo2.entry.id, "s4");
  assert.equal(model.working.s4, null);
  assert.equal(model.cursorId, "s4");

  const undo3 = model.undo();
  assert.equal(undo3.entry.id, "s2");
  assert.equal(model.working.s2, null, "s2 恢复为未标注");
  assert.equal(model.cursorId, "s2", "队列位置回到 s2，而不是停留在 s4");
  assert.equal(model.canUndo(), false);
  assert.equal(model.undo(), null);
});

test("单项更新的重算范围缩小到该 ID（不触发全量视图重算）", () => {
  const model = createModel();
  model.recompute.fullViews = 0;
  model.recompute.rowCalls = 0;
  model.recompute.rowIds = [];

  const patch = model.applyLabel("s3", "consult");
  assert.equal(patch.changed, true);
  assert.deepEqual(patch.changedIds, ["s3"]);
  assert.deepEqual(patch.recompute.ids, ["s3"]);

  // 渲染器在作用域路径上只重算这一行视图模型
  model.rowModel("s3");
  assert.deepEqual(model.recompute.rowIds, ["s3"]);
  assert.equal(model.recompute.rowCalls, 1);
  assert.equal(model.recompute.fullViews, 0, "单项更新路径没有全量重算视图");

  model.computeView();
  assert.equal(model.recompute.fullViews, 1, "显式派生队列才是全量重算");
});

test("选择范围按 ID 集合维护，批量计划区分待提交/跳过/复用", () => {
  const model = createModel();
  model.setSort("seq");
  model.selectAllVisible();
  assert.deepEqual(model.scopeIds(), ["s1", "s2", "s3", "s4", "s5"]);

  // s2、s3 无标签 -> 跳过；s1 有原标签 -> 待提交；s4/s5 无标签 -> 跳过
  const plan1 = planBatch(model.scopeIds(), model, null);
  assert.deepEqual(plan1.skipped.map((x) => x.id).sort(), ["s2", "s3", "s4", "s5"]);
  assert.deepEqual(plan1.items.map((x) => x.id), ["s1"]);
  assert.equal(plan1.items[0].labelId, "defect");

  // 上一轮 s1 已成功 -> 续跑计划复用；s2 仍无标签 -> 跳过
  model.applyLabel("s2", "feature");
  const prior = {
    s1: { id: "s1", status: "success", attempts: 1 },
    s2: { id: "s2", status: "failed", attempts: 1, code: "STUB_TRANSIENT_FAILURE" },
  };
  const plan2 = planBatch(["s1", "s2", "s3"], model, prior);
  assert.deepEqual(plan2.reused.map((x) => x.id), ["s1"]);
  assert.deepEqual(plan2.items.map((x) => x.id), ["s2"]);
  assert.equal(plan2.items[0].attempt, 2, "失败项续跑尝试次数递增");
  assert.deepEqual(plan2.skipped.map((x) => x.id), ["s3"]);
});

test("Shift 区间选择按当前可见顺序覆盖连续 ID", () => {
  const model = createModel();
  model.setSort("time-desc"); // 顺序 s5,s4,s3,s2,s1
  model.setCursor("s4");
  model.extendRangeTo("s2"); // s4 -> s2 之间为 s4,s3,s2
  assert.deepEqual([...model.selectedIds].sort(), ["s2", "s3", "s4"]);
  assert.equal(model.anchorId, "s4");
});

test("opId 包含 run/wave/样本/版本/尝试，保证幂等与重试可区分", () => {
  const op1 = makeOpId("run-1", 1, { id: "s2", revision: 1, attempt: 1 });
  const op2 = makeOpId("run-1", 2, { id: "s2", revision: 1, attempt: 2 });
  assert.notEqual(op1, op2);
  assert.match(op1, /^run-1:w1:s2:r1:a1$/);
});
