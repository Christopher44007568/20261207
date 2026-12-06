import test from 'node:test';
import assert from 'node:assert/strict';

import { RequestGuard, AuditLog } from '../../web/js/requestguard.js';

test('stale responses from older requests cannot replace newer results', () => {
  const guard = new RequestGuard();
  const first = guard.begin('portrait');
  const second = guard.begin('landscape');

  assert.equal(guard.accept(second), true);
  // The older request resolves late: it is stale and must be dropped.
  assert.equal(guard.isStale(first), true);
  assert.equal(guard.accept(first), false);
});

test('filter switch archives the old run and invalidates in-flight requests', () => {
  const guard = new RequestGuard();
  const stableToken = guard.begin('portrait');
  guard.setFilter('beta');
  assert.equal(guard.isStale(stableToken), true);
  assert.equal(guard.archives.length, 1);
  assert.equal(guard.archives[0].previousFilter, 'stable');
  assert.equal(guard.archives[0].nextFilter, 'beta');

  const betaToken = guard.begin('portrait');
  assert.equal(betaToken.filter, 'beta');
  assert.equal(guard.accept(betaToken), true);
});

test('confirmed results are never overwritten by an accepted request', () => {
  const guard = new RequestGuard();
  const token = guard.begin('landscape');
  assert.equal(guard.canApply(token, true), false);
  assert.equal(guard.canApply(token, false), true);
});

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('AuditLog records source and failing step, and dedups version events', () => {
  const log = new AuditLog(memoryStorage());
  const entry = log.recordVersionOnce({
    filter: 'stable',
    phase: 'landscape',
    version: '1.4.0',
    dataSource: 'fixture://background-push/stable/landscape',
    atStep: 'apply-layout',
    status: 'failed',
    error: 'layout mismatch',
  });
  assert.ok(entry);
  assert.equal(entry.atStep, 'apply-layout');
  assert.equal(entry.dataSource, 'fixture://background-push/stable/landscape');

  const again = log.recordVersionOnce({
    filter: 'stable',
    phase: 'landscape',
    version: '1.4.0',
    dataSource: 'fixture://background-push/stable/landscape',
  });
  assert.equal(again, null);
  assert.equal(log.list().length, 1);

  // A different phase is a separate one-shot key.
  const other = log.recordVersionOnce({
    filter: 'stable', phase: 'portrait', version: '1.4.0',
    dataSource: 'fixture://background-push/stable/portrait',
  });
  assert.ok(other);
  assert.equal(log.list().length, 2);
});

test('audit entries persist across instances', () => {
  const storage = memoryStorage();
  const log = new AuditLog(storage);
  log.record({ kind: 'note', filter: 'beta', phase: 'portrait' });
  const rebuilt = new AuditLog(storage);
  assert.equal(rebuilt.list().length, 1);
});
