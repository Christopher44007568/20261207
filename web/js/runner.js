// runner.js — 批量确认运行器：有界并发、逐项落账、成功/失败/跳过分离、
// 失败续跑只重发失败项并复用已完成结果。不依赖 DOM，可用假 submit 做 Node 测试。

import { makeOpId } from "./model.js";

export const RUNNER_BUSY = "RUNNER_BUSY";

// 创建一次批量运行的账本：选择范围内每个 ID 都有独立条目。
export function createRun({ runId, scopeIds, plan, now = () => Date.now() }) {
  const entries = {};
  for (const id of scopeIds) {
    entries[id] = {
      id,
      status: "pending", // pending | running | success | failed | skipped
      labelId: null,
      attempts: 0,
      opId: null,
      code: null,
      message: null,
      reused: false,
      at: null,
    };
  }
  for (const skip of plan.skipped) {
    entries[skip.id] = {
      ...entries[skip.id],
      status: "skipped",
      reason: skip.reason,
      attempts: 0,
      at: now(),
    };
  }
  for (const item of plan.items) {
    entries[item.id] = {
      ...entries[item.id],
      labelId: item.labelId,
      revision: item.revision,
      attempts: 0,
    };
  }
  for (const reuse of plan.reused) {
    entries[reuse.id] = {
      ...entries[reuse.id],
      status: "success",
      reused: true,
      reason: reuse.reason,
      at: now(),
    };
  }
  return {
    runId,
    status: "running", // running | done
    wave: 1,
    order: [...scopeIds],
    entries,
    waves: [
      {
        wave: 1,
        sentIds: plan.items.map((item) => item.id),
        skippedIds: plan.skipped.map((item) => item.id),
        reusedIds: plan.reused.map((item) => item.id),
        startedAt: now(),
        finishedAt: null,
      },
    ],
    startedAt: now(),
    finishedAt: null,
  };
}

// 计算续跑计划：只取当前账本中的失败项；成功项原样保留（复用）。
export function buildRetryPlan(run, model) {
  const failedIds = run.order.filter((id) => run.entries[id]?.status === "failed");
  const reusedSuccessIds = run.order.filter(
    (id) => run.entries[id]?.status === "success",
  );
  const items = failedIds.map((id) => {
    const prior = run.entries[id];
    return {
      id,
      labelId: model.working[id] ?? prior.labelId,
      revision: model.revision[id] || 0,
      attempt: (prior.attempts || 0) + 1,
    };
  });
  return { failedIds, items, reusedSuccessIds };
}

// 为续跑开启新一波：失败条目回到 pending，记录新 wave，成功/跳过条目不动。
export function openRetryWave(run, retryPlan, now = () => Date.now()) {
  const wave = run.wave + 1;
  for (const id of retryPlan.failedIds) {
    const entry = run.entries[id];
    run.entries[id] = {
      ...entry,
      status: "pending",
      code: null,
      message: null,
      opId: null,
      at: null,
    };
  }
  run.wave = wave;
  run.status = "running";
  run.waves.push({
    wave,
    sentIds: retryPlan.items.map((item) => item.id),
    skippedIds: [],
    reusedIds: retryPlan.reusedSuccessIds,
    startedAt: now(),
    finishedAt: null,
  });
  return run;
}

export function summarize(run) {
  const counts = { total: run.order.length, success: 0, failed: 0, skipped: 0, pending: 0, running: 0, reused: 0 };
  for (const id of run.order) {
    const entry = run.entries[id];
    if (!entry) continue;
    if (entry.status === "success") counts.success += 1;
    else if (entry.status === "failed") counts.failed += 1;
    else if (entry.status === "skipped") counts.skipped += 1;
    else if (entry.status === "running") counts.running += 1;
    else counts.pending += 1;
    if (entry.reused) counts.reused += 1;
  }
  return counts;
}

// BatchRunner 用固定数量 worker 并发消费提交项；每项 settled 时回调，
// 便于 UI 只补丁对应行与结果条目（缩小重算范围）。
export class BatchRunner {
  constructor({ submit, concurrency = 3 } = {}) {
    if (typeof submit !== "function") throw new Error("BatchRunner 需要 submit 函数");
    this.submit = submit;
    this.concurrency = Math.max(1, concurrency | 0 || 3);
    this.active = false;
    this.maxInFlight = 0;
    this._inFlight = 0;
  }

  // 启动一波提交。若已有波次在跑，返回 busy，杜绝并发重复触发。
  async runWave({ runId, wave, items, onItem }) {
    if (this.active) {
      return { busy: true, reason: RUNNER_BUSY, settled: [] };
    }
    this.active = true;
    this.maxInFlight = 0;
    this._inFlight = 0;
    let cursor = 0;
    const settled = [];

    const settle = (item, phase, payload) => {
      onItem?.({ phase, runId, wave, item, ...payload });
    };

    const worker = async () => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) break;
        const item = items[index];
        const opId = makeOpId(runId, wave, item);
        this._inFlight += 1;
        this.maxInFlight = Math.max(this.maxInFlight, this._inFlight);
        settle(item, "running", { opId });
        try {
          const outcome = await this.submit({
            opId,
            runId,
            sampleId: item.id,
            labelId: item.labelId,
            revision: item.revision,
            attempt: item.attempt,
          });
          this._inFlight -= 1;
          const entry = {
            id: item.id,
            opId,
            labelId: item.labelId,
            attempts: item.attempt || 1,
            status: outcome && outcome.status === "failed" ? "failed" : "success",
            code: outcome?.code || null,
            message: outcome?.message || null,
            reused: Boolean(outcome?.reused),
            at: Date.now(),
          };
          settled.push(entry);
          settle(item, "settled", { entry });
        } catch (error) {
          this._inFlight -= 1;
          const entry = {
            id: item.id,
            opId,
            labelId: item.labelId,
            attempts: item.attempt || 1,
            status: "failed",
            code: "NETWORK_ERROR",
            message: error?.message || "网络异常，桩服务不可达",
            reused: false,
            at: Date.now(),
          };
          settled.push(entry);
          settle(item, "settled", { entry });
        }
      }
    };

    const workers = [];
    const workerCount = Math.min(this.concurrency, Math.max(1, items.length));
    for (let i = 0; i < workerCount; i += 1) workers.push(worker());
    await Promise.all(workers);
    this.active = false;
    return { busy: false, settled, maxInFlight: this.maxInFlight };
  }
}
