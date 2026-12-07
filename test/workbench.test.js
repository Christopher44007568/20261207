import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbench } from '../src/core/workbench.js';
import { ResultCache } from '../src/core/result-cache.js';

function makeWorkbench() {
  const wb = new Workbench();
  let execCount = 0;
  wb.registerTask({
    name: 'report',
    version: '2.0.0',
    ttlMs: 1000,
    exec: async ({ input }) => {
      execCount += 1;
      return { reportFor: input.id, n: execCount };
    },
  });
  return { wb, getExecCount: () => execCount };
}

test('旧版本恢复后批量处理，缓存回放与真实重算两类结果独立展示', async () => {
  const { wb, getExecCount } = makeWorkbench();
  // 用旧版本构造一条可恢复的缓存（当前任务版本是 2.0.0）。
  const legacyKey = ResultCache.buildKey({ input: { __task: 'report', payload: { id: 'old' } }, version: '1.0.0', subKeys: {} });
  const snapshot = {
    entries: [
      {
        key: legacyKey,
        id: legacyKey.slice(0, 8),
        input: { id: 'old' },
        version: '1.0.0',
        subKeys: {},
        sources: [],
        status: 'confirmed',
        value: { reportFor: 'old', n: 0 },
        createdAt: 1,
        confirmedAt: 1,
        expiresAt: Infinity,
        attempts: 1,
      },
    ],
  };

  const result = await wb.restoreAndBatch('report', snapshot, [{ id: 'old' }, { id: 'new' }]);
  assert.equal(result.restoreReport.imported, 1);
  assert.equal(result.restoredHits.length, 1);
  assert.equal(result.restoredHits[0].outcome, 'replayed-restored');
  assert.equal(result.restoredHits[0].restoredFromVersion, '1.0.0');
  assert.equal(result.recomputed.length, 1);
  assert.equal(result.recomputed[0].value.reportFor, 'new');
  assert.equal(getExecCount(), 1, '只有缺失缓存的输入触发真实重算');
});

test('普通批量按命中/重算/失败分桶', async () => {
  const wb = new Workbench();
  wb.registerTask({
    name: 'boom',
    version: '1.0.0',
    exec: async ({ input }) => {
      if (input.fail) throw new Error('炸了');
      return 'ok';
    },
  });
  const first = await wb.batch('boom', [{ fail: false }, { fail: true }]);
  assert.equal(first.recomputed.length, 1);
  assert.equal(first.errors.length, 1);

  const second = await wb.batch('boom', [{ fail: false }]);
  assert.equal(second.restoredHits.length, 1);
  assert.equal(second.restoredHits[0].fromCache, true);
});

test('删除来源使恢复缓存失效，后续批量自动重算', async () => {
  const { wb } = makeWorkbench();
  const key = ResultCache.buildKey({ input: { __task: 'report', payload: { id: 's' } }, version: '2.0.0', subKeys: {} });
  wb.cache.restore([
    {
      key, input: { id: 's' }, version: '2.0.0', subKeys: {},
      sources: ['src-9'], status: 'confirmed', value: { cached: true },
      createdAt: 1, expiresAt: Infinity, attempts: 1,
    },
  ]);
  assert.ok(wb.cache.get(key));
  const removed = wb.deleteSources(['src-9']);
  assert.deepEqual(removed, [key]);
  const batch = await wb.batch('report', [{ id: 's' }]);
  assert.equal(batch.recomputed.length, 1);
});
