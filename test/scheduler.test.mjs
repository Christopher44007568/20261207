import assert from "node:assert/strict";
import test from "node:test";

import { LongListSliceScheduler } from "../web/js/slice-scheduler.js";

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeRecords(request) {
  return Array.from({ length: request.limit }, (_, offset) => ({
    index: request.start + offset + 1,
    title: `${request.page}-${request.start + offset}`,
  }));
}

function makeFetchMock({ autoReject = true } = {}) {
  const calls = [];
  const fetchSlice = (request) => new Promise((resolve, reject) => {
    const call = { request, resolve, reject, aborted: false };
    request.signal?.addEventListener("abort", () => {
      call.aborted = true;
      if (autoReject) {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      }
    });
    calls.push(call);
  });
  return { calls, fetchSlice };
}

function makeIdle() {
  const requests = [];
  return {
    mode: "fake-idle",
    requests,
    request(callback, options) {
      const handle = {
        callback,
        options,
        canceled: false,
        ran: false,
        cancel() {
          this.canceled = true;
        },
      };
      requests.push(handle);
      return handle;
    },
    runNext() {
      const handle = requests.find((entry) => !entry.canceled && !entry.ran);
      if (!handle) {
        return false;
      }
      handle.ran = true;
      handle.callback({ didTimeout: false, timeRemaining: () => 8 });
      return true;
    },
  };
}

function resolveCall(call) {
  call.resolve({
    callOrder: call.request.slice + 1,
    records: makeRecords(call.request),
  });
}

function createScheduler(fetchMock, idle, overrides = {}) {
  const snapshots = [];
  const scheduler = new LongListSliceScheduler({
    fetchSlice: fetchMock.fetchSlice,
    idle,
    sliceSize: 10,
    rowHeight: 10,
    overscanRows: 2,
    backgroundSlices: 3,
    maxConcurrent: 4,
    inputQuietMs: 12,
    queueMicrotask: (fn) => Promise.resolve().then(fn),
    onChange: (snapshot) => snapshots.push(snapshot),
    ...overrides,
  });
  return { scheduler, snapshots };
}

test("视口切片立即调度，背景切片只在空闲时开始", async () => {
  const fetchMock = makeFetchMock();
  const idle = makeIdle();
  const { scheduler } = createScheduler(fetchMock, idle, { inputQuietMs: 0, maxConcurrent: 2 });

  scheduler.setPage("audit", 1000, "page-switch", { scrollTop: 0, height: 100 });
  scheduler.setViewport({ scrollTop: 0, height: 100, total: 1000 });
  await flush();

  const firstBatch = fetchMock.calls.slice();
  assert.ok(firstBatch.length >= 2, "可见区与过扫区应立即发出请求");
  assert.ok(firstBatch.every((call) => call.request.source === "page-switch"));
  assert.equal(idle.requests.length, 0, "在途请求未完成时不应抢占空闲填充");

  firstBatch.forEach(resolveCall);
  await flush();

  assert.ok(idle.requests.length >= 1, "完成可见切片后应排队空闲任务");
  assert.equal(idle.runNext(), true);
  await flush();

  const background = fetchMock.calls.filter((call) => call.request.source === "background-idle");
  assert.ok(background.length >= 1, "空闲回调应启动后台切片");
  assert.ok(background[0].request.start >= 20);
});

test("快速滚动取消过期切片，回到顶部立即使用已完成缓存", async () => {
  const fetchMock = makeFetchMock();
  const idle = makeIdle();
  const { scheduler } = createScheduler(fetchMock, idle);

  scheduler.setPage("audit", 100000, "page-switch", { scrollTop: 0, height: 100 });
  scheduler.setViewport({ scrollTop: 0, height: 100, total: 100000 });
  await flush();
  fetchMock.calls.forEach(resolveCall);
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 20));
  idle.runNext();
  await flush();

  const backgroundCall = fetchMock.calls.find((call) => call.request.source === "background-idle");
  assert.ok(backgroundCall);

  scheduler.setViewport({ scrollTop: 500000, height: 100, total: 100000 });
  await flush();
  const deepCall = fetchMock.calls.find((call) => call.request.start >= 50000);
  assert.ok(deepCall, "快速滚动应发起新视口切片");
  assert.equal(backgroundCall.aborted, true, "过期后台请求应被取消");

  scheduler.handleInput("back-to-top");
  scheduler.setViewport({ scrollTop: 0, height: 100, total: 100000 });
  const render = scheduler.getRenderRows();

  assert.ok(render.rows.every((row) => row.loaded), "回顶渲染不能等待被废弃的切片");
  assert.equal(deepCall.aborted, true, "回顶时深度切片应立即取消");
  await flush();

  const snapshot = scheduler.getSnapshot();
  const canceled = snapshot.differences.find((entry) =>
    entry.kind === "canceled"
    && entry.source === "background-idle"
    && entry.coordinate.start === backgroundCall.request.start
  );
  assert.ok(canceled);
  assert.deepEqual(canceled.todoCoordinate, canceled.coordinate);
});

test("用户输入抢占后台填充，静默后恢复空闲调度", async () => {
  const fetchMock = makeFetchMock();
  const idle = makeIdle();
  const { scheduler } = createScheduler(fetchMock, idle);

  scheduler.setPage("audit", 2000, "page-switch", { scrollTop: 0, height: 100 });
  scheduler.setViewport({ scrollTop: 0, height: 100, total: 2000 });
  await flush();
  fetchMock.calls.forEach(resolveCall);
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 20));
  idle.runNext();
  await flush();

  const backgroundCall = fetchMock.calls.find((call) => call.request.source === "background-idle");
  assert.ok(backgroundCall);
  const idleBefore = idle.requests.length;
  const oldToken = scheduler.inputToken;

  scheduler.handleInput("typing");
  assert.equal(backgroundCall.aborted, true);
  assert.ok(scheduler.inputToken > oldToken);
  assert.equal(scheduler.getSnapshot().identity.reason, "typing");

  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(idle.requests.length > idleBefore, "输入静默后应重新安排空闲填充");
});

test("切页更新全部调度身份，旧页在途结果不会写入新页", async () => {
  const fetchMock = makeFetchMock({ autoReject: false });
  const idle = makeIdle();
  const { scheduler } = createScheduler(fetchMock, idle);

  scheduler.setPage("audit", 1000, "page-switch", { scrollTop: 0, height: 100 });
  scheduler.setViewport({ scrollTop: 0, height: 100, total: 1000 });
  await flush();
  fetchMock.calls.forEach(resolveCall);
  await flush();
  const oldIdentity = scheduler.identity;

  scheduler.setViewport({ scrollTop: 5000, height: 100, total: 1000 });
  await flush();
  const staleCall = fetchMock.calls.find((call) => call.request.start >= 500);
  assert.ok(staleCall);

  scheduler.setPage("orders", 1000, "page-switch", { scrollTop: 0, height: 100 });
  assert.notEqual(scheduler.identity.schedulerId, oldIdentity.schedulerId);
  assert.equal(scheduler.identity.page, "orders");
  assert.ok(scheduler.identity.epoch > oldIdentity.epoch);
  assert.equal(staleCall.aborted, true);

  staleCall.resolve({
    callOrder: 99,
    records: makeRecords(staleCall.request),
  });
  await flush();
  assert.equal(scheduler.page, "orders");
  assert.ok(scheduler.getRenderRows().rows.every((row) => !row.loaded));

  scheduler.setPage("audit", 1000, "page-switch", { scrollTop: 0, height: 100 });
  assert.notEqual(scheduler.identity.epoch, oldIdentity.epoch);
  assert.ok(scheduler.getRenderRows().rows.every((row) => row.loaded), "已有完成内容应保留");
});

test("失败切片列出来源与待办坐标，并可按 recovery 来源重试", async () => {
  const fetchMock = makeFetchMock();
  const idle = makeIdle();
  const { scheduler } = createScheduler(fetchMock, idle);

  scheduler.setPage("audit", 1000, "page-switch", { scrollTop: 0, height: 100 });
  scheduler.setViewport({ scrollTop: 0, height: 100, total: 1000 });
  await flush();

  const failedCall = fetchMock.calls.find((call) => call.request.slice === 0);
  assert.ok(failedCall);
  const failure = new Error("后端切片异常");
  failure.reason = "模拟切片读取异常";
  failedCall.reject(failure);
  await flush();

  const snapshot = scheduler.getSnapshot();
  const difference = snapshot.differences.find((entry) =>
    entry.kind === "failed" && entry.coordinate.slice === 0
  );
  assert.ok(difference);
  assert.equal(difference.source, "page-switch");
  assert.equal(difference.coordinate.page, "audit");
  assert.deepEqual(difference.todoCoordinate, difference.coordinate);
  assert.match(difference.reason, /模拟切片读取异常/);

  const retryCoordinate = scheduler.retry(0, "recovery");
  assert.deepEqual(retryCoordinate, difference.coordinate);
  await flush();
  const retryCall = fetchMock.calls.find((call) => call.request.source === "recovery");
  assert.ok(retryCall);
  assert.equal(retryCall.request.slice, 0);
  resolveCall(retryCall);
});
