import test from 'node:test';
import assert from 'node:assert/strict';
import { URL } from 'node:url';
import { Blob } from 'node:buffer';
import { DownloadQueue, buildTaskId, DownloadQueueError } from '../web/download-queue.js';

// --- 浏览器对象 URL 的最小桩实现，用于验证创建/释放配对 ---
const liveObjectUrls = new Map();
let objectUrlSeq = 0;
const revokedUrls = [];
URL.createObjectURL = function createObjectURL(blob) {
  const url = `blob:local/${(objectUrlSeq += 1)}`;
  liveObjectUrls.set(url, blob);
  return url;
};
URL.revokeObjectURL = function revokeObjectURL(url) {
  liveObjectUrls.delete(url);
  revokedUrls.push(url);
};

function makeBody(text) {
  return new TextEncoder().encode(text);
}

function makeResponse(text, { status = 200, headers = {}, version } = {}) {
  const bytes = makeBody(text);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'ERR',
    headers: {
      get(name) {
        const key = Object.keys(headers).find((item) => item.toLowerCase() === name.toLowerCase());
        if (name.toLowerCase() === 'x-proxy-version' && version) return version;
        return key ? headers[key] : null;
      },
    },
    body: null,
    async blob() {
      return new Blob([bytes]);
    },
  };
}

// 可编排的 fetch 桩：按 URL 模式返回失败/成功，并记录调用次数与中止信号。
function createFetchStub(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, signal: init?.signal, time: Date.now() });
    const route = routes.find((item) => url.startsWith(item.match));
    if (!route) throw new TypeError(`no route for ${url}`);
    if (route.delayMs) await new Promise((resolve) => setTimeout(resolve, route.delayMs));
    if (init?.signal?.aborted) {
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    }
    init?.signal?.addEventListener?.('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      route.reject?.(error);
    });
    if (typeof route.respond === 'function') return route.respond(url, calls.length);
    return makeResponse(route.body || 'data', { status: route.status || 200, version: route.version });
  };
  return { fetchImpl, calls };
}

function settle(queue) {
  return new Promise((resolve) => {
    queue.addEventListener('queue-drained', () => resolve(queue.getSummary()), { once: true });
  });
}

test('buildTaskId 对相同任务身份稳定，对不同身份区分', () => {
  const a = buildTaskId('http://x/a');
  const b = buildTaskId('http://x/a');
  const c = buildTaskId('http://x/b');
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('并发上限生效：任意时刻运行数不超过 concurrency', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchImpl = async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 20));
    inFlight -= 1;
    return makeResponse('ok');
  };
  const queue = new DownloadQueue({ concurrency: 2, urlFactory: URL, fetchImpl });
  for (let index = 0; index < 6; index += 1) {
    queue.enqueue({ url: `http://x/file-${index}`, source: { id: `s${index}`, version: 'v1' } });
  }
  const summary = await settle(queue);
  assert.equal(maxInFlight, 2);
  assert.equal(summary.succeeded, 6);
  assert.equal(summary.failed, 0);
  queue.close();
});

test('取消等待中任务会移出等待队列；取消/关闭后释放对象 URL', async () => {
  const { fetchImpl } = createFetchStub([
    { match: 'http://x/', body: 'payload', delayMs: 30 },
  ]);
  const queue = new DownloadQueue({ concurrency: 1, urlFactory: URL, fetchImpl });
  const first = queue.enqueue({ url: 'http://x/first' });
  const second = queue.enqueue({ url: 'http://x/second' });
  assert.equal(queue.pendingCount, 1);
  assert.equal(queue.cancel(second.task.id), true);
  assert.equal(queue.getTask(second.task.id).state, 'canceled');
  assert.equal(queue.pendingCount, 0);
  await queue.whenDone(first.task.id);

  const doneTask = queue.getTask(first.task.id);
  assert.equal(doneTask.state, 'succeeded');
  assert.ok(liveObjectUrls.has(doneTask.objectUrl), '成功任务应持有对象 URL');
  queue.close();
  assert.equal(liveObjectUrls.size, 0, '关闭后必须释放全部对象 URL');
  assert.ok(revokedUrls.includes(doneTask.objectUrl));
  assert.throws(() => queue.enqueue({ url: 'http://x/x' }), DownloadQueueError);
});

test('取消运行中任务中止请求，且不影响其他独立下载', async () => {
  const { fetchImpl, calls } = createFetchStub([
    { match: 'http://x/slow', body: 'slow', delayMs: 100 },
    { match: 'http://x/fast', body: 'fast', delayMs: 10 },
  ]);
  const queue = new DownloadQueue({ concurrency: 2, urlFactory: URL, fetchImpl });
  const slow = queue.enqueue({ url: 'http://x/slow' });
  const fast = queue.enqueue({ url: 'http://x/fast' });
  await new Promise((resolve) => setTimeout(resolve, 15));
  queue.cancel(slow.task.id);
  await queue.whenDone(fast.task.id);
  assert.equal(queue.getTask(slow.task.id).state, 'canceled');
  assert.equal(queue.getTask(fast.task.id).state, 'succeeded');
  assert.ok(calls.some((call) => call.signal?.aborted), '取消应触发 AbortSignal');
  queue.close();
});

test('相同任务身份重复入队不产生重复下载', async () => {
  const { fetchImpl, calls } = createFetchStub([{ match: 'http://x/dup', body: 'x' }]);
  const queue = new DownloadQueue({ concurrency: 1, urlFactory: URL, fetchImpl });
  const first = queue.enqueue({ url: 'http://x/dup' });
  const again = queue.enqueue({ url: 'http://x/dup' });
  assert.equal(again.duplicated, true);
  assert.equal(first.task.id, again.task.id);
  await settle(queue);
  assert.equal(calls.length, 1);
  queue.close();
});

test('失败自动重试按身份去重，成功后仅一次结果；单任务失败不终止其他下载', async () => {
  let attemptsForFlaky = 0;
  const fetchImpl = async (url) => {
    if (url.startsWith('http://x/flaky')) {
      attemptsForFlaky += 1;
      if (attemptsForFlaky <= 2) return makeResponse('boom', { status: 500 });
      return makeResponse('recovered', { version: 'dq-proxy/1.0.0#abc' });
    }
    return makeResponse('steady');
  };
  const queue = new DownloadQueue({
    concurrency: 2,
    maxRetries: 3,
    retryBaseDelayMs: 1,
    urlFactory: URL,
    fetchImpl,
  });
  const flaky = queue.enqueue({ url: 'http://x/flaky', source: { id: 'src-9', version: 'v9' } });
  const steady = queue.enqueue({ url: 'http://x/steady' });
  await settle(queue);
  const flakyTask = queue.getTask(flaky.task.id);
  assert.equal(flakyTask.state, 'succeeded');
  assert.equal(flakyTask.attempts, 3, '前两次失败 + 第三次成功');
  assert.equal(flakyTask.version, 'dq-proxy/1.0.0#abc');
  assert.equal(queue.getTask(steady.task.id).state, 'succeeded');
  queue.close();
});

test('重试耗尽后失败保留来源与版本信息，手动重试复用同一任务身份', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return makeResponse('err', { status: 503 });
  };
  const queue = new DownloadQueue({
    concurrency: 1,
    maxRetries: 1,
    retryBaseDelayMs: 1,
    urlFactory: URL,
    fetchImpl,
  });
  const item = queue.enqueue({
    url: 'http://x/always-fail',
    source: { id: 'src-42', label: '来源42', version: 'ver-7' },
  });
  await queue.whenDone(item.task.id);
  let failed = queue.getTask(item.task.id);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.error.sourceId, 'src-42');
  assert.equal(failed.error.sourceVersion, 'ver-7');
  assert.equal(failed.source.id, 'src-42');

  const before = calls;
  const retryPromise = queue.retry(item.task.id);
  const secondRetryPromise = queue.retry(item.task.id); // 进行中重复重试
  assert.equal(retryPromise, secondRetryPromise, '重复重试必须复用同一 Promise，不重复下载');
  await retryPromise;
  failed = queue.getTask(item.task.id);
  assert.equal(failed.state, 'failed');
  assert.equal(calls - before, 2, '手动重试只新增一轮（初始尝试 + 一次自动重试）');
  queue.close();
});

test('完成汇总统计正确，且每个响应版本可比较', async () => {
  const { fetchImpl } = createFetchStub([
    { match: 'http://x/ok-1', body: 'a', version: 'dq-proxy/1.0.0#r1' },
    { match: 'http://x/ok-2', body: 'bb', version: 'dq-proxy/1.0.0#r2' },
  ]);
  const queue = new DownloadQueue({ concurrency: 2, urlFactory: URL, fetchImpl });
  queue.enqueue({ url: 'http://x/ok-1' });
  queue.enqueue({ url: 'http://x/ok-2' });
  const summary = await settle(queue);
  assert.equal(summary.total, 2);
  assert.equal(summary.succeeded, 2);
  const versions = summary.tasks.map((task) => task.version).sort();
  assert.deepEqual(versions, ['dq-proxy/1.0.0#r1', 'dq-proxy/1.0.0#r2']);
  queue.close();
});

test('暂停只停止派发新任务，运行中的任务继续，已完成结果保留', async () => {
  const events = [];
  const fetchImpl = async (url) => {
    events.push(`start:${url.slice(-1)}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
    return makeResponse('ok');
  };
  const queue = new DownloadQueue({ concurrency: 2, urlFactory: URL, fetchImpl });
  queue.enqueue({ url: 'http://x/1' });
  queue.enqueue({ url: 'http://x/2' });
  queue.enqueue({ url: 'http://x/3' });
  queue.pause();
  assert.equal(queue.paused, true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const mid = queue.getSummary();
  assert.equal(mid.running + mid.succeeded, 2);
  assert.equal(mid.queued, 1);

  queue.resume();
  await settle(queue);
  const done = queue.getSummary();
  assert.equal(done.succeeded, 3);
  assert.equal(done.tasks.filter((task) => task.state === 'succeeded').length, 3);
  queue.close();
});
