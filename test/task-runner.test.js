import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskRunner } from '../src/core/task-runner.js';
import { ResultCache } from '../src/core/result-cache.js';

class FakeClock {
  constructor(start = 1000) { this.t = start; }
  now() { return this.t; }
  tick(ms) { this.t += ms; }
}

function makeRunner({ ttlMs } = {}) {
  const clock = new FakeClock();
  const runner = new TaskRunner({ now: () => clock.now() });
  const calls = { base: 0, enrich: 0, flaky: 0 };
  runner.registerTask({
    name: 'enrich',
    version: '3.0.0',
    ttlMs: 500,
    exec: async ({ input }) => {
      calls.enrich += 1;
      return { enriched: input.id };
    },
  });
  runner.registerTask({
    name: 'base',
    version: '1.0.0',
    ttlMs,
    subInputs: (input) => ({ enrich: { id: input.id } }),
    exec: async ({ input, runSub }) => {
      calls.base += 1;
      const sub = await runSub('enrich', { id: input.id });
      return { id: input.id, sub };
    },
    resolveSources: (input) => input.sourceIds ?? [],
  });
  runner.registerTask({
    name: 'flaky',
    version: '1.0.0',
    ttlMs,
    exec: async () => {
      calls.flaky += 1;
      if (calls.flaky === 1) throw new Error('网络抖动');
      return { ok: true, times: calls.flaky };
    },
  });
  return { clock, runner, calls };
}

test('缓存命中与真实重算可区分，且命中不再次执行', async () => {
  const { runner, calls } = makeRunner();
  const input = { id: 'a' };
  const first = await runner.run('base', input);
  assert.equal(first.outcome, 'recomputed');
  assert.equal(first.fromCache, false);

  const second = await runner.run('base', input);
  assert.equal(second.outcome, 'cache-hit');
  assert.equal(second.fromCache, true);
  assert.equal(second.value.id, 'a');
  assert.equal(calls.base, 1);
  assert.equal(calls.enrich, 1);
});

test('过期后自动重算，且重算不能覆盖新版本条目', async () => {
  const { clock, runner, calls } = makeRunner({ ttlMs: 100 });
  const input = { id: 'a' };
  runner.registerTask({
    name: 'stable',
    version: '1.0.0',
    ttlMs: 100,
    exec: async () => {
      calls.stable = (calls.stable ?? 0) + 1;
      return { v: calls.stable };
    },
  });
  const old = await runner.run('stable', input);
  assert.equal(old.outcome, 'recomputed');
  clock.tick(150);
  assert.equal(runner.cache.getFresh(runner.keyOf('stable', input), clock.now()), null);

  const again = await runner.run('stable', input);
  assert.equal(again.outcome, 'recomputed');
  assert.equal(calls.stable, 2);

  // 版本升级后旧键不再被命中；旧结果保留在缓存中但键不同，无法覆盖新条目。
  runner.bumpVersion('stable', '2.0.0');
  const upgraded = await runner.run('stable', input);
  assert.equal(upgraded.outcome, 'recomputed');
  assert.equal(upgraded.version, '2.0.0');
  assert.notEqual(upgraded.key, old.key);
  assert.ok(runner.cache.get(old.key), '旧版本缓存仍保留，未被覆盖');
});

test('不同任务共享子结果时缓存键包含子任务键，不会错误复用', async () => {
  const { runner } = makeRunner();
  const keyA = runner.keyOf('base', { id: 'a' });
  const keyB = runner.keyOf('base', { id: 'b' });
  assert.notEqual(keyA, keyB);

  // 升级共享子任务版本后，父任务键随之变化，旧父缓存不会被新子结果复用。
  await runner.run('base', { id: 'a' });
  runner.bumpVersion('enrich', '3.1.0');
  const keyAfterBump = runner.keyOf('base', { id: 'a' });
  assert.notEqual(keyA, keyAfterBump);
  const outcome = await runner.run('base', { id: 'a' });
  assert.equal(outcome.outcome, 'recomputed');
});

test('用户取消不删除已确认结果，pending 占位被清理', async () => {
  const cache = new ResultCache();
  const runner = new TaskRunner({ cache, now: () => Date.now() });
  runner.registerTask({
    name: 'slow',
    version: '1.0.0',
    exec: ({ signal }) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve('late'), 50);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }),
  });
  runner.registerTask({
    name: 'quick',
    version: '1.0.0',
    exec: async () => 'done',
  });

  const confirmed = await runner.run('quick', {});
  assert.equal(confirmed.outcome, 'recomputed');

  const slowPromise = runner.run('slow', {});
  await new Promise((r) => setTimeout(r, 5));
  const canceled = runner.cancel('slow', {});
  assert.equal(canceled, true);
  const outcome = await slowPromise;
  assert.equal(outcome.outcome, 'canceled');
  assert.equal(cache.get(runner.keyOf('slow', {})), null);
  assert.ok(cache.get(runner.keyOf('quick', {})));
});

test('失败进入 error 状态，失败重算成功；成功条目的重试不产生重复副作用', async () => {
  const { runner, calls } = makeRunner();
  const input = { id: 'z' };
  const failed = await runner.run('flaky', input);
  assert.equal(failed.outcome, 'error');
  assert.equal(runner.cache.get(failed.key).status, 'error');

  const recovered = await runner.retry('flaky', input);
  assert.equal(recovered.outcome, 'recomputed');
  assert.equal(calls.flaky, 2);

  const retryAgain = await runner.retry('flaky', input);
  assert.equal(retryAgain.outcome, 'cache-hit');
  assert.equal(calls.flaky, 2, '成功后重试直接命中缓存，无第二次副作用');
});

test('同键并发调用共享在途 Promise，只执行一次', async () => {
  const { runner, calls } = makeRunner();
  let resolveExec;
  runner.registerTask({
    name: 'gate',
    version: '1.0.0',
    exec: async () => {
      calls.gate = (calls.gate ?? 0) + 1;
      await new Promise((r) => { resolveExec = r; });
      return 'go';
    },
  });
  const p1 = runner.run('gate', { x: 1 });
  const p2 = runner.run('gate', { x: 1 });
  resolveExec();
  const [a, b] = await Promise.all([p1, p2]);
  assert.equal(a.key, b.key);
  assert.equal(calls.gate, 1);
});

test('来源删除后相关缓存（含父任务）同步失效', async () => {
  const { runner } = makeRunner();
  await runner.run('base', { id: 'a', sourceIds: ['src-1'] });
  const parentKey = runner.keyOf('base', { id: 'a', sourceIds: ['src-1'] });
  assert.ok(runner.cache.get(parentKey));

  const removed = runner.cache.invalidateSources(['src-1']);
  assert.ok(removed.includes(parentKey));
  const after = await runner.run('base', { id: 'a', sourceIds: ['src-1'] });
  assert.equal(after.outcome, 'recomputed');
});
