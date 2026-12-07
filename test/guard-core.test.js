const test = require("node:test");
const assert = require("node:assert/strict");

const Core = require("../web/guard-core.js");

test("foldSamples settles final cumulative render count and peaks", () => {
  const metric = Core.foldSamples([
    { renderCalls: 12, visibleNodes: 16, inputLatencyMs: 5 },
    { renderCalls: 25, visibleNodes: 19, inputLatencyMs: 7 },
    { renderCalls: 41, visibleNodes: 21, inputLatencyMs: 9 },
  ]);
  assert.equal(metric.renderCalls, 41);
  assert.equal(metric.visibleNodes, 21);
  assert.equal(metric.inputLatencyMs, 9);
  assert.equal(metric.samples, 3);
});

test("strict plan degrades non-critical draws but keeps data and selection", () => {
  const metric = { renderCalls: 260, visibleNodes: 120, inputLatencyMs: 48 };
  const plan = Core.buildPlan({
    strict: true,
    metric,
    dataRows: 10000,
    selection: [42, 7, 7],
    anchor: { firstVisibleIndex: 120, scrollTop: 4080 },
    keyboard: { focusedRow: 123, activeCell: "name" },
    version: 1,
  });
  assert.equal(plan.active, true);
  assert.equal(plan.mode, Core.MODE_DEGRADED);
  assert.ok(plan.disabledDraws.length > 0);
  for (const feature of plan.disabledDraws) {
    assert.ok(Core.ALL_DRAW_FEATURES.includes(feature), `unknown draw feature ${feature}`);
  }
  assert.deepEqual(plan.selection, [7, 42]);
  assert.equal(plan.selectionCount, 2);
  assert.equal(plan.dataRows, 10000);
  assert.equal(plan.dataRetained, true);
  assert.ok(plan.keptInteractions.includes("row-selection"));
  assert.ok(plan.keptInteractions.includes("keyboard-navigation"));
});

test("strict off records over-budget but stays full", () => {
  const plan = Core.buildPlan({ strict: false, metric: { renderCalls: 999, visibleNodes: 999, inputLatencyMs: 99 } });
  assert.equal(plan.active, false);
  assert.equal(plan.mode, Core.MODE_FULL);
  assert.deepEqual(plan.disabledDraws, []);
  assert.deepEqual(plan.enabledDraws, Core.ALL_DRAW_FEATURES);
});

test("boundary budget values pass", () => {
  const breaches = Core.evaluateBudget(
    { renderCalls: 60, visibleNodes: 32, inputLatencyMs: 16 },
    Core.STRICT_BUDGET,
  );
  assert.equal(breaches.length, 0);
});

test("computeVisibleWindow clamps and keeps the anchor row", () => {
  const window = Core.computeVisibleWindow({
    total: 10000,
    scrollTop: 4080,
    rowHeight: 34,
    viewportHeight: 560,
    overscan: 6,
  });
  assert.equal(window.firstVisibleIndex, 120);
  assert.ok(window.startIndex <= 120);
  assert.ok(window.endIndex > 120);
  assert.ok(window.renderCount < 60, "virtual window must stay small");
  assert.equal(window.topOffset, window.startIndex * 34);
  const top = Core.computeVisibleWindow({ total: 100, scrollTop: 0, rowHeight: 34, viewportHeight: 560, overscan: 6 });
  assert.equal(top.startIndex, 0);
  assert.ok(top.endIndex <= 100);
});

test("version gate reruns check versions and isolate late results", () => {
  const gate = Core.createVersionGate(1);
  assert.equal(gate.version, 1);
  gate.rerun("manual-rerun");
  assert.equal(gate.version, 2);
  const lateAck = gate.submit({ version: 1, renderCalls: 999 });
  assert.equal(lateAck.isolated, true);
  assert.equal(lateAck.reason, "version_mismatch");
  gate.rerun();
  assert.equal(gate.version, 3);
  assert.equal(gate.submit({ version: 2 }).isolated, true);
  assert.equal(gate.submit({ version: 3, source: "sampler" }).accepted, true);
  assert.equal(gate.lateResults().length, 2);
  assert.equal(gate.acceptedResults().length, 1);
});

test("task flow cancels with identity-stamped records and resumes", () => {
  const flow = Core.createTaskFlow();
  const task = flow.create("measure", 4, 1);
  assert.match(task.taskId, /^task-\d{4}$/);
  const two = flow.advance(task.taskId, 2);
  assert.equal(two.staged.length, 2);
  for (const record of two.staged) {
    assert.equal(record.taskId, task.taskId);
  }
  const canceled = flow.cancel(task.taskId);
  assert.equal(canceled.status, "canceled");
  assert.equal(canceled.staged.length, 2);
  assert.ok(canceled.canceledAt);
  assert.throws(() => flow.stage(task.taskId, "checkpoint", [{ x: 1 }]), /canceled/);
  const resumed = flow.resume(task.taskId);
  assert.equal(resumed.status, "running");
  assert.equal(resumed.cursor, 2);
  const done = flow.advance(task.taskId, 5);
  assert.equal(done.status, "completed");
  assert.equal(done.staged.length, 4);
  for (const record of done.staged) {
    assert.equal(record.taskId, task.taskId);
  }
  assert.throws(() => flow.resume(task.taskId), /canceled tasks/);
});

test("task flow explicit staging stamps caller payloads", () => {
  const flow = Core.createTaskFlow();
  const task = flow.create("scan", 0, 2);
  const updated = flow.stage(task.taskId, "checkpoint", [{ note: "a" }, { note: "b" }]);
  assert.equal(updated.staged.length, 2);
  assert.equal(updated.staged[0].payload.note, "a");
  assert.equal(updated.staged[0].runVersion, 2);
  assert.equal(updated.status, "running");
});
