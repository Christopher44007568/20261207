import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResultCache } from '../src/core/result-cache.js';

function seed(cache, { key = 'k1', input = { q: 1 }, version = '1.0.0', subKeys = {}, sources = [], ttlMs, now = 1000 } = {}) {
  const entry = cache.putPending({ key, input, version, subKeys, sources, ttlMs, createdAt: now });
  cache.confirm(key, { value: { ok: true }, version, ttlMs, now });
  return entry;
}

test('缓存键同时包含输入、版本与共享子任务，任一不同即不共用', () => {
  const base = { input: { q: 1 }, version: '1.0.0', subKeys: { s: 'sub-a' } };
  const k1 = ResultCache.buildKey(base);
  assert.notEqual(k1, ResultCache.buildKey({ ...base, input: { q: 2 } }));
  assert.notEqual(k1, ResultCache.buildKey({ ...base, version: '1.0.1' }));
  assert.notEqual(k1, ResultCache.buildKey({ ...base, subKeys: { s: 'sub-b' } }));
  assert.equal(k1, ResultCache.buildKey({ ...base, input: { q: 1 } }));
});

test('命中仅针对已确认且未过期条目', () => {
  const cache = new ResultCache();
  seed(cache, { key: 'fresh', ttlMs: 100, now: 1000 });
  assert.ok(cache.getFresh('fresh', 1050));
  assert.equal(cache.getFresh('fresh', 1100), null);

  cache.putPending({ key: 'pending', input: {}, version: '1.0.0', sources: [] });
  assert.equal(cache.getFresh('pending'), null);
});

test('取消只删除 pending，已确认结果保留', () => {
  const cache = new ResultCache();
  seed(cache, { key: 'confirmed' });
  cache.putPending({ key: 'pending', input: {}, version: '1.0.0', sources: [] });

  assert.equal(cache.cancelPending('pending'), true);
  assert.equal(cache.get('pending'), null);
  assert.equal(cache.cancelPending('confirmed'), false);
  assert.ok(cache.get('confirmed'));
});

test('confirm 的版本防护阻止旧版本覆盖', () => {
  const cache = new ResultCache();
  cache.putPending({ key: 'k', input: {}, version: '2.0.0', sources: [] });
  const blocked = cache.confirm('k', { value: 'stale', version: '1.0.0' });
  assert.equal(blocked, null);
  const ok = cache.confirm('k', { value: 'fresh', version: '2.0.0' });
  assert.ok(ok);
  assert.equal(cache.get('k').value, 'fresh');
});

test('来源删除同步失效直接与级联依赖的缓存', () => {
  const cache = new ResultCache();
  seed(cache, { key: 'sub', sources: ['src-1'] });
  seed(cache, { key: 'parent', subKeys: { child: 'sub' }, sources: [] });
  seed(cache, { key: 'grand', subKeys: { child: 'parent' }, sources: [] });
  seed(cache, { key: 'unrelated', sources: ['src-2'] });

  const removed = cache.invalidateSources(['src-1']);
  assert.deepEqual([...removed].sort(), ['grand', 'parent', 'sub']);
  assert.equal(cache.get('sub'), null);
  assert.equal(cache.get('parent'), null);
  assert.equal(cache.get('grand'), null);
  assert.ok(cache.get('unrelated'));
});

test('restore 保留旧版本标记并跳过重复键', () => {
  const cache = new ResultCache();
  seed(cache, { key: 'existing' });
  const report = cache.restore([
    { key: 'legacy', input: { q: 9 }, version: '0.9.0', subKeys: {}, sources: [], status: 'confirmed', value: 'old' },
    { key: 'existing', version: '1.0.0' },
    { key: 'bad' },
  ]);
  assert.equal(report.imported, 1);
  assert.equal(report.skipped, 2);
  const entry = cache.get('legacy');
  assert.equal(entry.restoredFromVersion, '0.9.0');
  assert.equal(entry.status, 'confirmed');
  assert.ok(cache.getFresh('legacy'));
});

test('pruneExpired 清理过期条目并维护索引', () => {
  const cache = new ResultCache();
  seed(cache, { key: 'old', sources: ['s'], ttlMs: 10, now: 0 });
  seed(cache, { key: 'young', sources: ['s'], ttlMs: 1000, now: 0 });
  assert.equal(cache.pruneExpired(500), 1);
  assert.equal(cache.get('old'), null);
  assert.deepEqual(cache.invalidateSources(['s']), ['young']);
});
