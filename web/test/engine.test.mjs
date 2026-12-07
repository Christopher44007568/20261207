import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MemoryStore } from '../js/store.js';
import { MemoryBus } from '../js/bus.js';
import { Arbiter, Priority, Status } from '../js/engine.js';
import { FakeTransport } from '../js/transport.js';
import { sleep } from '../js/util.js';

function harness(options = {}) {
  const db = new MemoryStore();
  const bus = new MemoryBus();
  const transport = new FakeTransport({ latencyMs: options.latencyMs ?? 0 });
  let now = 1_000_000;
  const clock = () => now;
  const engine = new Arbiter({
    db, bus, transport, tabId: 'tab-test', clock,
    agingStepMs: options.agingStepMs ?? 1000,
    starveMs: options.starveMs ?? 5000,
    leaseMs: 1000,
    maxAttempts: options.maxAttempts ?? 5,
    webLocks: null,
  });
  return {
    db, bus, transport, engine, clock: () => now,
    setTime: (t) => { now = t; },
    advance: (ms) => { now += ms; },
  };
}

async function seedDoc(db, target, content = 'seed', rev = 1) {
  await db.put('docs', target, { target, content, rev, updatedAt: 1000, lastWriteAt: 1000, writerTab: 'seed' });
}

async function drain(engine, { maxRounds = 40, advanceMs = 0, h } = {}) {
  for (let i = 0; i < maxRounds; i += 1) {
    await engine.tick();
    await engine.idle();
    if (advanceMs && h) h.advance(advanceMs);
    const pending = (await engine.db.all('requests')).filter((r) =>
      [Status.QUEUED, Status.CLAIMED, Status.RETRY_WAIT, Status.LOCKED, Status.EXECUTING].includes(r.status));
    if (pending.length === 0) return;
    await sleep(1);
  }
  const remaining = await engine.db.all('requests');
  throw new Error(`drain did not settle: ${remaining.map((r) => `${r.id}:${r.status}`).join(', ')}`);
}

async function waitForPred(db, engine, id, predicate, { timeoutMs = 3000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let rec;
  while (Date.now() < deadline) {
    await engine.tick();
    await engine.idle();
    rec = await db.get('requests', id);
    if (predicate(rec)) return rec;
    await sleep(5);
  }
  throw new Error(`waitForPred timeout for ${id}: ${rec?.status} attempts=${rec?.attempts}`);
}

test('high-priority save is scheduled before a fresh low draft on the same target', async () => {
  const h = harness();
  await seedDoc(h.db, 't/p');
  const low = await h.engine.enqueue({ target: 't/p', content: 'low draft', priority: Priority.LOW, baseRev: null });
  h.advance(10);
  const high = await h.engine.enqueue({ target: 't/p', content: 'high save', priority: Priority.HIGH, baseRev: null });

  await drain(h.engine);

  const lowRec = await h.db.get('requests', low.id);
  const highRec = await h.db.get('requests', high.id);
  assert.equal(highRec.status, Status.DELIVERED);
  assert.equal(lowRec.status, Status.DELIVERED);
  assert.ok(highRec.committedRev < lowRec.committedRev, 'high must commit at the lower revision');
  assert.deepEqual(h.transport.calls.map((c) => c.requestId), [high.requestId, low.requestId]);
});

test('aging promotes a waiting low draft so high traffic cannot block it forever', async () => {
  const h = harness({ agingStepMs: 1000, starveMs: 5000 });
  await seedDoc(h.db, 't/age');
  const low = await h.engine.enqueue({ target: 't/age', content: 'aged draft', priority: Priority.LOW, baseRev: null });
  h.advance(2500); // low waited 2.5 aging steps -> score -1
  const high = await h.engine.enqueue({ target: 't/age', content: 'new high', priority: Priority.HIGH, baseRev: null });

  assert.ok(h.engine.score(low, h.clock()) < h.engine.score(high, h.clock()));
  await drain(h.engine);

  const lowRec = await h.db.get('requests', low.id);
  const highRec = await h.db.get('requests', high.id);
  assert.ok(lowRec.committedRev < highRec.committedRev, 'aged low must be served first');
});

test('starvation ceiling forces an old request ahead regardless of priority', async () => {
  const h = harness({ starveMs: 5000 });
  const oldLow = { createdAt: 0, priority: Priority.LOW, id: 'old-low' };
  const freshHigh = { createdAt: 10_000, priority: Priority.HIGH, id: 'fresh-high' };
  h.setTime(10_000);
  assert.equal(h.engine.score(oldLow, 10_000), -1);
  assert.ok(h.engine.score(oldLow, 10_000) < h.engine.score(freshHigh, 10_000));
  const picked = h.engine.pickNext([freshHigh, oldLow], 10_000);
  assert.equal(picked.id, 'old-low');
});

test('a high save waits only for the bounded in-flight low commit, then proceeds', async () => {
  const h = harness();
  await seedDoc(h.db, 't/block');
  h.transport.setBlocking(true);
  const low = await h.engine.enqueue({
    id: 'low-flight', requestId: 'low-flight', opId: 'low-flight',
    target: 't/block', content: 'draft in flight', priority: Priority.LOW, baseRev: null,
  });
  await h.engine.tick();
  for (let i = 0; i < 50; i += 1) {
    const rec = await h.db.get('requests', low.id);
    if (rec.status === Status.EXECUTING) break;
    await sleep(2);
  }
  assert.equal((await h.db.get('requests', low.id)).status, Status.EXECUTING);

  const high = await h.engine.enqueue({
    id: 'high-wait', requestId: 'high-wait', opId: 'high-wait',
    target: 't/block', content: 'high save waiting', priority: Priority.HIGH, baseRev: null,
  });
  await h.engine.tick();
  await sleep(5);
  const highWhileLow = await h.db.get('requests', high.id);
  assert.equal(highWhileLow.status, Status.QUEUED, 'high queues behind the held target lock');
  assert.equal(h.transport.calls.length, 1, 'only the in-flight low reached transport');

  await h.transport.releaseAllGates();
  await h.engine.idle();
  h.transport.setBlocking(false);
  await drain(h.engine);

  assert.equal((await h.db.get('requests', low.id)).status, Status.DELIVERED);
  assert.equal((await h.db.get('requests', high.id)).status, Status.DELIVERED);
  assert.deepEqual(h.transport.calls.map((c) => c.requestId), ['low-flight', 'high-wait']);
});

test('stale lock version preserves both versions and blocks commit until merge', async () => {
  const h = harness();
  await seedDoc(h.db, 't/conflict', 'authoritative current', 1);
  const mine = await h.engine.enqueue({
    id: 'req-mine', target: 't/conflict', content: 'my edited version',
    priority: Priority.HIGH, baseRev: 1,
  });
  // Another tab commits first, bumping the lock version.
  await h.engine.simulateRemoteWrite('t/conflict', 'other tab version', 'tab-other');

  await drain(h.engine);

  const mineRec = await h.db.get('requests', mine.id);
  assert.equal(mineRec.status, Status.CONFLICT);
  const conflicts = await h.db.all('conflicts');
  assert.equal(conflicts.length, 1);
  const conflict = conflicts[0];
  assert.equal(conflict.status, 'pending');
  assert.equal(conflict.baseRev, 1);
  assert.equal(conflict.currentRev, 2);
  assert.equal(conflict.local.content, 'my edited version');
  assert.equal(conflict.remote.content, 'other tab version');
  assert.ok(conflict.local.updatedAt && conflict.remote.updatedAt);

  // The authoritative doc must not have been overwritten by the stale write.
  const doc = await h.db.get('docs', 't/conflict');
  assert.equal(doc.content, 'other tab version');
  assert.equal(doc.rev, 2);
  const versions = await h.db.all('versions');
  assert.ok(versions.some((v) => v.rev === 2 && v.content === 'other tab version'));

  // User merges explicitly; only then does a new commit happen.
  const mergeReq = await h.engine.submitMerge(conflict.id, 'merged: my edit + other change');
  await drain(h.engine);

  const mergedDoc = await h.db.get('docs', 't/conflict');
  assert.equal(mergedDoc.rev, 3);
  assert.equal(mergedDoc.content, 'merged: my edit + other change');
  const resolved = await h.db.get('conflicts', conflict.id);
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.resolution.rev, 3);
  const source = await h.db.get('requests', 'req-mine');
  assert.equal(source.status, Status.DELIVERED);
  assert.equal(source.resolvedVia, mergeReq.id);

  // Re-submitting a resolved conflict is a no-op (double-click guard).
  assert.equal(await h.engine.submitMerge(conflict.id, 'again'), null);
});

test('retry reuses requestId and the ledger prevents duplicate writes', async () => {
  const h = harness({ maxAttempts: 5 });
  await seedDoc(h.db, 't/retry', 'orig', 1);
  h.transport.setFault('w-retry', { failFirstN: 2, code: 'write_failed', retryable: true });
  const req = await h.engine.enqueue({
    id: 'r-retry', requestId: 'w-retry', opId: 'w-retry',
    target: 't/retry', content: 'retry content', priority: Priority.HIGH, baseRev: 1,
  });

  let rec = await waitForPred(h.db, h.engine, req.id,
    (r) => r.status === Status.RETRY_WAIT && r.attempts === 1);
  assert.equal(rec.status, Status.RETRY_WAIT);
  assert.equal(rec.attempts, 1);

  h.advance(5000);
  rec = await waitForPred(h.db, h.engine, req.id,
    (r) => r.status === Status.RETRY_WAIT && r.attempts === 2);
  assert.equal(rec.attempts, 2);

  h.advance(10_000);
  await drain(h.engine);
  rec = await h.db.get('requests', req.id);
  assert.equal(rec.status, Status.DELIVERED);
  assert.equal(rec.attempts, 3);
  assert.equal(h.transport.calls.filter((c) => c.requestId === 'w-retry').length, 3);

  const doc = await h.db.get('docs', 't/retry');
  assert.equal(doc.rev, 2, 'exactly one successful commit');
  assert.equal(doc.content, 'retry content');
  const ledger = await h.db.get('ledger', 'w-retry');
  assert.ok(ledger && ledger.rev === 2);

  // A late duplicate delivery carrying the same requestId must not write again.
  const dup = await h.engine.enqueue({
    id: 'r-dup', requestId: 'w-retry', opId: 'w-retry',
    target: 't/retry', content: 'retry content', priority: Priority.HIGH, baseRev: null,
  });
  await drain(h.engine);
  const dupRec = await h.db.get('requests', dup.id);
  assert.equal(dupRec.status, Status.DELIVERED);
  assert.equal(dupRec.receipt.duplicate, true);
  assert.equal((await h.db.get('docs', 't/retry')).rev, 2);
  const versions = await h.db.all('versions');
  assert.equal(versions.filter((v) => v.target === 't/retry').length, 1);
});

test('non-retryable failure terminates and manual retry requeues', async () => {
  const h = harness();
  await seedDoc(h.db, 't/fatal');
  h.transport.setFault('w-fatal', { failFirstN: 99, code: 'write_fatal', retryable: false });
  const req = await h.engine.enqueue({
    id: 'r-fatal', requestId: 'w-fatal', target: 't/fatal',
    content: 'x', priority: Priority.HIGH, baseRev: null,
  });
  await drain(h.engine);
  let rec = await h.db.get('requests', req.id);
  assert.equal(rec.status, Status.FAILED);
  assert.equal(rec.lastError.code, 'write_fatal');

  h.transport.faults.delete('w-fatal');
  await h.engine.retryRequest(req.id);
  await drain(h.engine);
  rec = await h.db.get('requests', req.id);
  assert.equal(rec.status, Status.DELIVERED);
});

test('cancel during execution asks the service to cancel the independent op', async () => {
  const h = harness();
  await seedDoc(h.db, 't/cancel');
  h.transport.setBlocking(true);
  const req = await h.engine.enqueue({
    id: 'r-cancel', requestId: 'op-cancel-x', opId: 'op-cancel-x',
    target: 't/cancel', content: 'cancel me', priority: Priority.HIGH, baseRev: null,
  });
  await h.engine.tick();
  for (let i = 0; i < 50; i += 1) {
    if ((await h.db.get('requests', req.id)).status === Status.EXECUTING) break;
    await sleep(2);
  }
  await h.engine.cancelRequest(req.id);
  await sleep(5);
  assert.ok(h.transport.canceled.has('op-cancel-x'), 'cancel endpoint invoked for this op only');
  h.transport.setBlocking(false);
  h.transport.resolveGate('op-cancel-x');
  await h.engine.idle();
  const rec = await h.db.get('requests', req.id);
  assert.equal(rec.status, Status.CANCELED);
});
