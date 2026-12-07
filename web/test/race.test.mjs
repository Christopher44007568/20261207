import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MemoryStore } from '../js/store.js';
import { MemoryBus } from '../js/bus.js';
import { Arbiter, Priority, Status } from '../js/engine.js';
import { FakeTransport } from '../js/transport.js';
import { sleep } from '../js/util.js';

function twoTabs() {
  const db = new MemoryStore();
  const busA = new MemoryBus();
  const busB = new MemoryBus();
  const transport = new FakeTransport();
  let now = 5_000_000;
  const clock = () => now;
  const make = (tabId, bus) => new Arbiter({
    db, bus, transport, tabId, clock, leaseMs: 1000,
    agingStepMs: 1000, starveMs: 5000, webLocks: null,
  });
  const a = make('tab-A', busA);
  const b = make('tab-B', busB);
  return {
    db, transport, a, b,
    advance: (ms) => { now += ms; },
    setTime: (t) => { now = t; },
  };
}

test('rapid target switch archives the earlier read as a read-only record', async () => {
  const h = twoTabs();
  await h.db.put('docs', 'A', { target: 'A', content: 'A-doc', rev: 1, updatedAt: 1, lastWriteAt: 1, writerTab: 'seed' });
  await h.db.put('docs', 'B', { target: 'B', content: 'B-doc', rev: 1, updatedAt: 1, lastWriteAt: 1, writerTab: 'seed' });
  h.transport.blockTarget('A');

  h.a.switchTarget('A');
  const pendingA = h.a.viewRead('A');
  for (let i = 0; i < 50 && h.transport.gates.size === 0; i += 1) await sleep(2);
  assert.equal(h.transport.calls.at(-1).target, 'A');

  // User switches target before A responds.
  h.a.switchTarget('B');
  const readB = await h.a.viewRead('B');
  assert.equal(readB.accepted, true);

  // Late A response arrives now.
  await h.transport.releaseAllGates();
  const resultA = await pendingA;
  assert.equal(resultA.accepted, false);
  assert.equal(resultA.archived, true);
  assert.equal(resultA.record.reason, 'target_switched');

  const readonly = await h.db.all('readonly');
  assert.equal(readonly.length, 1);
  assert.equal(readonly[0].target, 'A');
  assert.equal(readonly[0].kind, 'late_view_result');
  // The active target view was never mutated by the stale A response.
  assert.equal((await h.db.get('docs', 'A')).content, 'A-doc');
  assert.equal((await h.db.get('docs', 'B')).content, 'B-doc');
});

test('final confirmation outranks a late older response', async () => {
  const h = twoTabs();
  await h.db.put('docs', 'B', { target: 'B', content: 'old editor', rev: 1, updatedAt: 1, lastWriteAt: 1, writerTab: 'seed' });
  h.transport.setBlockPredicate((req) => req.kind === 'read');

  h.a.switchTarget('B');
  const pendingRead = h.a.viewRead('B');
  for (let i = 0; i < 50 && h.transport.gates.size === 0; i += 1) await sleep(2);
  const oldVersion = h.transport.calls.at(-1).requestVersion;

  // User performs the explicit final confirmation while the read is in flight.
  const confirm = await h.a.confirmWrite('B', 'confirmed final content', 1);
  let confirmRec;
  for (let i = 0; i < 60; i += 1) {
    await h.a.tick();
    await h.a.idle();
    confirmRec = await h.db.get('requests', confirm.id);
    if (confirmRec.status === Status.DELIVERED) break;
    await sleep(5);
  }
  assert.equal(confirmRec.status, Status.DELIVERED);
  assert.equal((await h.db.get('docs', 'B')).content, 'confirmed final content');
  assert.ok(confirm.requestVersion > oldVersion);

  h.transport.setBlockPredicate(null);
  await h.transport.releaseAllGates();
  const late = await pendingRead;
  assert.equal(late.accepted, false);
  assert.equal(late.record.reason, 'late_after_confirmation');
  const readonly = await h.db.all('readonly');
  assert.equal(readonly.length, 1);
  assert.equal(readonly[0].requestVersion, oldVersion);
});

test('releasing a tab identity frees its lock for another tab', async () => {
  const h = twoTabs();
  const gate = h.transport.gate('hold-A');
  const hold = h.a.locks.withTargetLock('shared/target', 'req-A', async () => {
    await gate;
  });
  for (let i = 0; i < 50; i += 1) {
    const lock = await h.db.get('locks', 'shared/target');
    if (lock && lock.ownerTab === 'tab-A') break;
    await sleep(2);
  }
  const busy = await h.b.locks.acquireIdb('shared/target', 'req-B');
  assert.equal(busy, null, 'fresh lease blocks the other tab');

  // Page close / explicit release drops the identity and the lease.
  h.transport.resolveGate('hold-A');
  await hold;
  await h.a.releaseIdentity('page-close');
  assert.equal(await h.db.get('locks', 'shared/target'), undefined);
  const identity = await h.db.get('identities', 'tab-A');
  assert.equal(identity.state, 'released');

  const acquired = await h.b.locks.acquireIdb('shared/target', 'req-B');
  assert.ok(acquired, 'other tab can acquire after release');
  assert.equal(acquired.lockVersion, 2, 'lock version monotonically increases');
  await h.b.locks.releaseIdb('shared/target');
});

test('stale lease is reaped and a dead tab claimed request is requeued and run', async () => {
  const h = twoTabs();
  await h.db.put('docs', 'shared/x', { target: 'shared/x', content: 'doc', rev: 1, updatedAt: 1, lastWriteAt: 1, writerTab: 'seed' });
  // A stale lock from a tab whose heartbeat expired.
  await h.db.put('locks', 'shared/x', {
    target: 'shared/x', ownerTab: 'tab-dead', ownerRequest: 'req-dead',
    lockVersion: 3, acquiredAt: 1, heartbeatAt: 1, leaseMs: 1000,
  });
  // A request claimed by the dead tab, still active.
  await h.db.put('requests', 'req-dead', {
    id: 'req-dead', requestId: 'req-dead', opId: 'req-dead', target: 'shared/x',
    kind: 'write', priority: Priority.HIGH, content: 'taken over write', baseRev: 1,
    requestVersion: 9, tabId: 'tab-dead', status: Status.CLAIMED, ownerTab: 'tab-dead',
    claimedAt: 1, attempts: 1, createdAt: 1, updatedAt: 1, nextAttemptAt: 1,
    lastError: null, conflictId: null, receipt: null, committedRev: null,
  });
  // Dead identity with an old heartbeat.
  await h.db.put('identities', 'tab-dead', {
    tabId: 'tab-dead', startedAt: 1, heartbeatAt: 1, state: 'active',
  });

  const reaped = await h.b.locks.reapStale();
  assert.deepEqual(reaped, ['shared/x']);
  await h.b.tick();
  await h.b.idle();
  for (let i = 0; i < 20; i += 1) {
    const rec = await h.db.get('requests', 'req-dead');
    if (rec.status === Status.DELIVERED || rec.status === Status.CONFLICT) break;
    await h.b.tick();
    await h.b.idle();
    await sleep(2);
  }
  const rec = await h.db.get('requests', 'req-dead');
  assert.equal(rec.status, Status.DELIVERED, 'surviving tab takes over and completes');
  const doc = await h.db.get('docs', 'shared/x');
  assert.equal(doc.rev, 2);
  assert.equal(doc.content, 'taken over write');
  // The reused requestId was executed exactly once by the transport.
  assert.equal(h.transport.calls.filter((c) => c.requestId === 'req-dead').length, 1);
});

test('bus delivers cross-tab style events to subscribers', async () => {
  const h = twoTabs();
  const events = [];
  h.b.bus.on('conflict-created', (msg) => events.push(msg.conflictId));
  await h.b.log('test-event', 'hello');
  assert.equal(events.length, 0, 'journal events use a different type');
  h.b.bus.emit({ type: 'conflict-created', conflictId: 'cf-x' });
  assert.deepEqual(events, ['cf-x']);
});
