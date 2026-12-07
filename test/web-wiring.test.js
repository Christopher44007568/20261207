import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbench } from '../src/core/workbench.js';
import { MergeGuard } from '../src/core/merge-guard.js';
import { ResultCache } from '../src/core/result-cache.js';

// 复刻 web/app.js 中的核心装配，验证 UI 依赖的调用链全部可用。
function buildWorkbench() {
  const wb = new Workbench();
  wb.registerTask({
    name: 'enrich',
    version: '3.0.0',
    exec: async ({ input }) => ({ enriched: input.id }),
  });
  wb.registerTask({
    name: 'report',
    version: '2.0.0',
    subInputs: (input) => ({ enrich: { id: input.id } }),
    exec: async ({ input, runSub }) => ({ id: input.id, sub: await runSub('enrich', { id: input.id }) }),
    resolveSources: (input) => input.sourceIds ?? [],
  });
  return wb;
}

test('UI 装配：恢复旧快照后批量分两桶，来源删除联动失效', async () => {
  const wb = buildWorkbench();
  const input = { id: 'legacy', sourceIds: ['src-legacy'] };
  const legacyKey = ResultCache.buildKey({
    input: { __task: 'report', payload: input },
    version: '1.0.0',
    subKeys: {},
  });
  const snapshot = {
    entries: [
      {
        key: legacyKey, input, version: '1.0.0', subKeys: {}, sources: ['src-legacy'],
        status: 'confirmed', value: { legacy: true }, createdAt: 1, expiresAt: Infinity, attempts: 1,
      },
    ],
  };
  const batch = await wb.restoreAndBatch(
    'report',
    snapshot,
    [input, { id: 'fresh', sourceIds: ['src-1'] }],
  );
  assert.equal(batch.restoredHits.length, 1);
  assert.equal(batch.restoredHits[0].restoredFromVersion, '1.0.0');
  assert.equal(batch.recomputed.length, 1);

  const removed = wb.deleteSources(['src-legacy']);
  assert.ok(removed.length >= 1);
  const rerun = await wb.run('report', input);
  assert.equal(rerun.outcome, 'recomputed', '来源删除后旧回放缓存必须失效并重算');
});

test('UI 装配：合并保护保留编辑中字段', () => {
  const guard = new MergeGuard({ initial: { title: '原始标题', query: 'SELECT 1' } });
  guard.localEdit('query', 'SELECT * FROM editing');
  const { conflicts } = guard.backgroundMerge({ title: '后台标题', query: 'SELECT * FROM remote' });
  assert.equal(guard.doc.query, 'SELECT * FROM editing');
  assert.equal(guard.doc.title, '后台标题');
  assert.equal(conflicts[0].resolution, 'kept-local');
});
