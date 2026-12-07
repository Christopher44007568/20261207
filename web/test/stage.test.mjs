import assert from "node:assert/strict";
import test from "node:test";

import { StageController, canShowStageComplete } from "../stage.js";

function diskSummary(overrides = {}) {
  return {
    persisted: true,
    settled: true,
    remaining: 0,
    disk: {
      path: "/tmp/offline-queue/queue-state.json",
      bytes: 4096,
      sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      savedAt: new Date().toISOString(),
      synced: true,
    },
    ...overrides,
  };
}

test("卸载后到达的并行结果只进入审计，不进入阶段可见结果", async () => {
  const audits = [];
  const stage = new StageController({
    entryId: "entry-records",
    stageId: "stage-unmount-case",
    now: () => 1_700_000_000_000,
    audit: async (event) => audits.push(event),
  });

  const unmount = await stage.unmount("用户切换入口");
  assert.equal(unmount.changed, true);
  assert.equal(stage.mounted, false);

  const outcome = await stage.handleResult({
    operationId: "op-late-001",
    version: 12,
    effect: "arrived after disconnect",
  });

  assert.equal(outcome.auditOnly, true);
  assert.equal(outcome.accepted, false);
  assert.equal(stage.results.length, 0);
  assert.equal(stage.auditOnlyResults.length, 1);
  assert.equal(audits.length, 2);
  assert.equal(audits[0].kind, "stage.unmounted");
  assert.equal(audits[1].kind, "stage.late_result");
  assert.equal(audits[1].mounted, false);
  assert.equal(audits[1].details.operationId, "op-late-001");
});

test("挂载中的结果可接收，但没有真实磁盘回执不能标记完成", async () => {
  const audits = [];
  const stage = new StageController({ audit: async (event) => audits.push(event) });

  const outcome = await stage.handleResult({ operationId: "op-live" });
  assert.equal(outcome.accepted, true);
  assert.equal(stage.results.length, 1);

  assert.equal(canShowStageComplete({ persisted: true, settled: true, remaining: 0 }), false);
  assert.throws(
    () => stage.markComplete({ persisted: true, settled: true, remaining: 0 }),
    /真实落盘回执/
  );

  const summary = diskSummary();
  assert.equal(canShowStageComplete(summary), true);
  const completion = stage.markComplete(summary);
  assert.equal(completion.complete, true);
  assert.equal(stage.completion.disk.sha256, summary.disk.sha256);
  assert.equal(audits.length, 0, "正常完成不需要生成审计事件");
});

test("仍有失败或阻塞操作时不能显示阶段完成", () => {
  assert.equal(canShowStageComplete(diskSummary({ remaining: 1 })), false);
  assert.equal(canShowStageComplete(diskSummary({ settled: false })), false);
  assert.equal(canShowStageComplete(diskSummary({ persisted: false })), false);
  assert.equal(
    canShowStageComplete(diskSummary({ disk: { ...diskSummary().disk, synced: false } })),
    false
  );
});
