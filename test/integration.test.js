// 集成测试：浏览器队列（Node 运行时）直连 Go 请求代理。
// 运行前需启动代理：go run ./cmd/proxy -addr 127.0.0.1:19077 -flaky-first-n 2
import test from 'node:test';
import assert from 'node:assert/strict';
import { URL } from 'node:url';
import { DownloadQueue } from '../web/download-queue.js';

const BASE = process.env.PROXY_BASE || 'http://127.0.0.1:19077';

const live = new Map();
let seq = 0;
URL.createObjectURL = (blob) => {
  const url = `blob:local/${(seq += 1)}`;
  live.set(url, blob);
  return url;
};
URL.revokeObjectURL = (url) => live.delete(url);

async function proxyReachable() {
  try {
    const response = await fetch(`${BASE}/version`);
    return response.ok;
  } catch {
    return false;
  }
}

test('集成：经 Go 代理 flaky 前两次失败、重试后成功并记录响应版本', async (t) => {
  if (!(await proxyReachable())) {
    t.skip(`代理未启动（${BASE}），跳过集成测试`);
    return;
  }
  const key = `integration-${Date.now()}`;
  const queue = new DownloadQueue({
    concurrency: 2,
    maxRetries: 3,
    retryBaseDelayMs: 50,
    urlFactory: URL,
  });
  const flaky = queue.enqueue({
    url: `${BASE}/mock/alpha.txt?flaky=${key}`,
    source: { id: 'src-int', label: '集成来源', version: 'v-int-1' },
  });
  const steady = queue.enqueue({ url: `${BASE}/mock/beta.txt` });

  const done = await Promise.all([
    queue.whenDone(flaky.task.id),
    queue.whenDone(steady.task.id),
  ]);
  const flakyTask = done[0];
  assert.equal(flakyTask.state, 'succeeded');
  assert.equal(flakyTask.attempts, 3);
  assert.ok((flakyTask.version || '').startsWith('dq-proxy/'), `响应版本异常: ${flakyTask.version}`);
  assert.equal(done[1].state, 'succeeded');
  assert.equal(live.size, 2, '成功任务各持有一个对象 URL');
  queue.close();
  assert.equal(live.size, 0, '关闭后对象 URL 全部释放');
});

test('集成：强制失败任务不影响其他下载，汇总区分成败', async (t) => {
  if (!(await proxyReachable())) {
    t.skip(`代理未启动（${BASE}），跳过集成测试`);
    return;
  }
  const queue = new DownloadQueue({
    concurrency: 2,
    maxRetries: 0,
    urlFactory: URL,
  });
  const bad = queue.enqueue({
    url: `${BASE}/mock/alpha.txt?fail=500`,
    source: { id: 'src-bad', version: 'v-bad' },
  });
  const good = queue.enqueue({ url: `${BASE}/mock/beta.txt` });
  await Promise.allSettled([queue.whenDone(bad.task.id), queue.whenDone(good.task.id)]);
  const summary = queue.getSummary();
  assert.equal(summary.failed, 1);
  assert.equal(summary.succeeded, 1);
  assert.equal(queue.getTask(bad.task.id).error.sourceId, 'src-bad');
  queue.close();
});
