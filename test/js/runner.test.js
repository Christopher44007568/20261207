import { test } from "node:test";
import assert from "node:assert/strict";

import {
  BatchRunner,
  createRun,
  buildRetryPlan,
  openRetryWave,
  summarize,
  RUNNER_BUSY,
} from "../../web/js/runner.js";
import { AnnotationModel, planBatch } from "../../web/js/model.js";

const labels = [
  { id: "defect", key: "1", name: "缺陷", short: "缺陷", color: "#000" },
  { id: "feature", key: "2", name: "建议", short: "建议", color: "#000" },
];
const samples = ["a", "b", "c", "d"].map((id, i) => ({
  id,
  seq: i + 1,
  channel: "App",
  text: id,
  receivedAt: `2026-12-0${i + 1}T09:00:00+08:00`,
  baseLabel: null,
}));

function modelWithLabels() {
  const model = new AnnotationModel({ labels, samples, now: () => 1 });
  for (const id of ["a", "b", "c", "d"]) model.applyLabel(id, "defect");
  return model;
}

// 可控并发的假 submit：按 id 决定成败，并记录最大在途数与调用次数。
function makeMockSubmit({ failIds = [], delay = 5, track } = {}) {
  const calls = [];
  let active = 0;
  let maxActive = 0;
  const submit = async (payload) => {
    calls.push(payload);
    active += 1;
    maxActive = Math.max(maxActive, active);
    track?.({ active: () => active, maxActive: () => maxActive });
    await new Promise((resolve) => setTimeout(resolve, delay));
    active -= 1;
    if (failIds.includes(payload.sampleId)) {
      return { status: "failed", code: "STUB_PERSISTENT_FAILURE", message: "桩失败" };
    }
    return { status: "success", code: null, message: null, reused: false };
  };
  return { submit, calls, getMaxActive: () => maxActive };
}

test("并发池有界，逐项结果分别保留成功与失败", async () => {
  const model = modelWithLabels();
  const scope = ["a", "b", "c", "d"];
  const plan = planBatch(scope, model, null);
  const run = createRun({ runId: "r1", scopeIds: scope, plan, now: () => 1 });
  const mock = makeMockSubmit({ failIds: ["b", "d"], delay: 8 });
  const runner = new BatchRunner({ submit: mock.submit, concurrency: 2 });
  const updates = [];

  const result = await runner.runWave({
    runId: "r1",
    wave: 1,
    items: plan.items,
    onItem: (event) => {
      if (event.phase === "settled") {
        run.entries[event.entry.id] = { ...run.entries[event.entry.id], ...event.entry };
        updates.push(event.entry);
      }
    },
  });

  assert.equal(result.busy, false);
  assert.equal(result.settled.length, 4);
  assert.ok(runner.maxInFlight <= 2, `并发不超过 2，实际峰值 ${runner.maxInFlight}`);
  assert.ok(mock.getMaxActive() <= 2);
  const counts = summarize(run);
  assert.equal(counts.success, 2, "a/c 成功");
  assert.equal(counts.failed, 2, "b/d 失败单独保留");
  assert.deepEqual(
    run.order.filter((id) => run.entries[id].status === "failed").sort(),
    ["b", "d"],
  );
});

test("运行中再次触发返回 busy，杜绝并发重复提交", async () => {
  const model = modelWithLabels();
  const plan = planBatch(["a", "b"], model, null);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const runner = new BatchRunner({
    submit: async () => {
      await gate;
      return { status: "success" };
    },
    concurrency: 1,
  });
  const first = runner.runWave({ runId: "r", wave: 1, items: plan.items });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = await runner.runWave({ runId: "r", wave: 1, items: plan.items });
  assert.equal(second.busy, true);
  assert.equal(second.reason, RUNNER_BUSY);
  release();
  const firstResult = await first;
  assert.equal(firstResult.busy, false);
});

test("失败续跑只重发失败项并复用已完成成功结果", async () => {
  const model = modelWithLabels();
  const scope = ["a", "b", "c", "d"];
  const plan1 = planBatch(scope, model, null);
  const run = createRun({ runId: "r-run", scopeIds: scope, plan: plan1, now: () => 1 });

  const firstMock = makeMockSubmit({ failIds: ["b", "d"], delay: 2 });
  const runner = new BatchRunner({ submit: firstMock.submit, concurrency: 3 });
  await runner.runWave({
    runId: run.runId,
    wave: 1,
    items: plan1.items,
    onItem: ({ phase, entry }) => {
      if (phase === "settled") run.entries[entry.id] = { ...run.entries[entry.id], ...entry };
    },
  });
  run.status = "done";
  assert.equal(summarize(run).failed, 2);
  assert.equal(firstMock.calls.length, 4);

  // 用户在续跑前把失败项 b 的标签改了（单项更新走模型，草稿仍按 ID）
  model.applyLabel("b", "feature");

  const retryPlan = buildRetryPlan(run, model);
  assert.deepEqual(retryPlan.failedIds, ["b", "d"]);
  assert.deepEqual(retryPlan.reusedSuccessIds, ["a", "c"], "成功项被复用，不进入重发列表");
  assert.equal(retryPlan.items.find((i) => i.id === "b").labelId, "feature", "续跑携带最新草稿");
  assert.equal(retryPlan.items.find((i) => i.id === "b").attempt, 2);

  openRetryWave(run, retryPlan);
  assert.equal(run.wave, 2);
  assert.equal(run.entries.b.status, "pending");
  assert.equal(run.entries.a.status, "success", "成功条目原样保留");

  // 第二波桩全部成功（模拟切换策略/瞬时故障恢复）
  const secondMock = makeMockSubmit({ failIds: [], delay: 2 });
  const runner2 = new BatchRunner({ submit: secondMock.submit, concurrency: 3 });
  await runner2.runWave({
    runId: run.runId,
    wave: run.wave,
    items: retryPlan.items,
    onItem: ({ phase, entry }) => {
      if (phase === "settled") run.entries[entry.id] = { ...run.entries[entry.id], ...entry };
    },
  });
  run.status = "done";
  const counts = summarize(run);
  assert.equal(counts.success, 4, "续跑后全部成功，成功项与失败项分栏可查");
  assert.equal(counts.failed, 0);
  assert.equal(secondMock.calls.length, 2, "续跑只发 b/d 两个失败项");
  assert.equal(firstMock.calls.length + secondMock.calls.length, 6, "总计 4+2 次提交，已完成的 a/c 未重复");
  assert.ok(run.waves[1].reusedIds.includes("a") && run.waves[1].reusedIds.includes("c"));
});

test("无标签范围项直接记为 skipped，不发起请求", async () => {
  const model = new AnnotationModel({ labels, samples, now: () => 1 });
  // 全部未标注
  const scope = ["a", "b"];
  const plan = planBatch(scope, model, null);
  assert.equal(plan.items.length, 0);
  assert.deepEqual(plan.skipped.map((s) => s.id), ["a", "b"]);
  const run = createRun({ runId: "r", scopeIds: scope, plan });
  const runner = new BatchRunner({ submit: async () => { throw new Error("不应调用"); } });
  const result = await runner.runWave({ runId: "r", wave: 1, items: plan.items });
  assert.equal(result.settled.length, 0);
  assert.equal(summarize(run).skipped, 2);
});

test("网络异常落为 failed 条目而不是中断整批", async () => {
  const model = modelWithLabels();
  const plan = planBatch(["a"], model, null);
  const run = createRun({ runId: "r", scopeIds: ["a"], plan });
  const runner = new BatchRunner({
    submit: async () => {
      throw new Error("Failed to fetch");
    },
  });
  const result = await runner.runWave({
    runId: "r",
    wave: 1,
    items: plan.items,
    onItem: ({ phase, entry }) => {
      if (phase === "settled") run.entries[entry.id] = { ...run.entries[entry.id], ...entry };
    },
  });
  assert.equal(result.settled[0].status, "failed");
  assert.equal(result.settled[0].code, "NETWORK_ERROR");
  assert.equal(summarize(run).failed, 1);
});
