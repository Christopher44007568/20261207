import test from 'node:test';
import assert from 'node:assert/strict';

import { OrientationManager, PORTRAIT, LANDSCAPE } from '../../web/js/orientation.js';

function makeEnv({ portrait = true, lockSupported = true, lockThrows = false } = {}) {
  const timers = new Map();
  let id = 0;
  const listeners = { mq: [], so: [] };
  const mq = {
    matches: portrait,
    addEventListener: (_t, fn) => listeners.mq.push(fn),
    removeEventListener() {},
  };
  const orientation = lockSupported
    ? {
        type: portrait ? 'portrait-primary' : 'landscape-primary',
        addEventListener: (_t, fn) => listeners.so.push(fn),
        removeEventListener() {},
        async lock(wanted) {
          if (lockThrows) throw new DOMException('denied', 'NotAllowedError');
          orientation.type = wanted;
          mq.matches = wanted === 'portrait';
        },
        unlock() {
          orientation.type = portrait ? 'portrait-primary' : 'landscape-primary';
          mq.matches = portrait;
        },
      }
    : undefined;
  return {
    env: {
      media: () => mq,
      screen: orientation ? { orientation } : undefined,
      setTimeout: (fn) => {
        id += 1;
        timers.set(id, fn);
        return id;
      },
      clearTimeout: (tid) => timers.delete(tid),
      now: () => 1000,
    },
    mq,
    listeners,
    timers,
    flush() {
      for (const fn of timers.values()) fn();
      timers.clear();
    },
  };
}

test('rotation window blocks interaction and re-measures on settle', async () => {
  const harness = makeEnv();
  const measures = [];
  const mgr = new OrientationManager(harness.env);
  mgr.start(() => {
    const m = { w: harness.mq.matches ? 400 : 800, h: harness.mq.matches ? 800 : 400 };
    measures.push(m);
    return m;
  });

  assert.equal(mgr.orientation, PORTRAIT);

  const starts = [];
  const ends = [];
  mgr.addEventListener('rotationstart', (e) => starts.push(e.detail));
  mgr.addEventListener('rotationend', (e) => ends.push(e.detail));

  harness.mq.matches = false;
  harness.listeners.mq.forEach((fn) => fn());

  assert.equal(mgr.isRotating, true);
  assert.equal(mgr.shouldBlockInteraction(), true);

  harness.flush();
  assert.equal(mgr.isRotating, false);
  assert.equal(mgr.orientation, LANDSCAPE);
  assert.equal(starts.length, 1);
  assert.equal(ends.length, 1);
  assert.deepEqual(ends[0].metrics, { w: 800, h: 400 });
  assert.ok(measures.length >= 2);
});

test('manual button uses native lock when supported', async () => {
  const harness = makeEnv();
  const mgr = new OrientationManager(harness.env);
  mgr.start(() => ({}));
  const result = await mgr.requestOrientation(LANDSCAPE);
  assert.equal(result.ok, true);
  assert.equal(result.native, true);
  assert.equal(result.fallback, false);
  harness.flush();
  assert.equal(mgr.isRotating, false);
});

test('manual button falls back when API missing or lock denied', async () => {
  const harness = makeEnv({ lockSupported: false });
  const mgr = new OrientationManager(harness.env);
  mgr.start(() => ({}));
  const result = await mgr.requestOrientation(LANDSCAPE);
  assert.equal(result.fallback, true);
  assert.equal(mgr.orientation, LANDSCAPE);
  assert.equal(mgr.locked, true);
  harness.flush();

  const harness2 = makeEnv({ lockThrows: true });
  const mgr2 = new OrientationManager(harness2.env);
  mgr2.start(() => ({}));
  const result2 = await mgr2.requestOrientation(PORTRAIT);
  assert.equal(result2.fallback, true);
  assert.equal(result2.reason, 'NotAllowedError');
});

test('followDevice restores device orientation and re-measures', async () => {
  const harness = makeEnv();
  const mgr = new OrientationManager(harness.env);
  mgr.start(() => ({}));
  await mgr.requestOrientation(LANDSCAPE);
  assert.equal(mgr.orientation, LANDSCAPE);
  mgr.followDevice();
  assert.equal(mgr.orientation, PORTRAIT);
  assert.equal(mgr.locked, false);
  assert.equal(mgr.isRotating, true);
  harness.flush();
  assert.equal(mgr.isRotating, false);
});

test('request during an in-progress rotation is refused', async () => {
  const harness = makeEnv();
  const mgr = new OrientationManager(harness.env);
  mgr.start(() => ({}));
  harness.mq.matches = false;
  harness.listeners.mq.forEach((fn) => fn());
  const result = await mgr.requestOrientation(PORTRAIT);
  assert.deepEqual(result, { ok: false, reason: 'rotation-in-progress' });
});
