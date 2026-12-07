import test from 'node:test';
import assert from 'node:assert/strict';

import { ReadingBudgeter } from '../js/budget-engine.js';

function makeParagraphs(ids) {
  return ids.map((id) => ({ id, el: { __paragraphId: id } }));
}

function entry(el, isIntersecting, intersectionRatio) {
  return { target: el, isIntersecting, intersectionRatio };
}

function makeHarness(paragraphs, options = {}) {
  const observers = [];
  const updates = [];
  const invalidations = [];
  let now = 0;
  const timers = new Map();
  let timerId = 0;

  const clock = {
    now: () => now,
    setTimeout: (fn, delay) => {
      const id = ++timerId;
      timers.set(id, { fn, runAt: now + delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
  };

  const engine = new ReadingBudgeter({
    paragraphs,
    budget: 2,
    warningThreshold: 0.8,
    settleDelayMs: 100,
    clock,
    observerFactory: (callback) => {
      const obs = {
        callback,
        observed: [],
        disconnected: false,
        observe(el) {
          this.observed.push(el);
        },
        disconnect() {
          this.disconnected = true;
        },
      };
      observers.push(obs);
      return obs;
    },
    onUpdate: (snap) => updates.push(snap),
    onEpochsInvalidated: (evt) => invalidations.push(evt),
    ...options,
  });

  return {
    engine,
    observers,
    updates,
    invalidations,
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.runAt <= now) {
          timers.delete(id);
          timer.fn();
        }
      }
    },
  };
}

test('only the settled visible set is committed during fast scrolling', () => {
  const paragraphs = makeParagraphs(['p1', 'p2', 'p3']);
  const h = makeHarness(paragraphs);
  h.engine.start();

  const observer = h.observers.at(-1);
  observer.callback([entry(paragraphs[0].el, true, 0.9)]);
  h.advance(50);
  observer.callback([
    entry(paragraphs[0].el, false, 0),
    entry(paragraphs[1].el, true, 0.6),
  ]);
  h.advance(50);
  observer.callback([
    entry(paragraphs[1].el, false, 0),
    entry(paragraphs[2].el, true, 0.4),
  ]);

  assert.equal(h.engine.getSnapshot().used, 0, 'no partial batch may be committed');
  h.advance(100);
  const snap = h.engine.getSnapshot();
  assert.deepEqual(snap.paragraphs.map((p) => p.paragraphId), ['p3']);
  assert.equal(snap.used, 0.4);
  assert.equal(snap.status, 'ok');
});

test('overlap ratios drive budget status including early warning and overage', () => {
  const paragraphs = makeParagraphs(['p1', 'p2', 'p3']);
  const h = makeHarness(paragraphs);
  h.engine.start();
  const observer = h.observers.at(-1);

  observer.callback([
    entry(paragraphs[0].el, true, 1),
    entry(paragraphs[1].el, true, 0.7),
    entry(paragraphs[2].el, false, 0),
  ]);
  h.advance(100);
  let snap = h.engine.getSnapshot();
  assert.equal(snap.used, 1.7);
  assert.equal(snap.status, 'warning', '1.7 / 2 crosses the 0.8 warning line');

  observer.callback([
    entry(paragraphs[0].el, true, 1),
    entry(paragraphs[1].el, true, 1),
    entry(paragraphs[2].el, true, 0.4),
  ]);
  h.advance(100);
  snap = h.engine.getSnapshot();
  assert.equal(snap.status, 'over');
  assert.equal(snap.overBy, 0.4);
});

test('hidden tab pauses counting and discards queued callbacks', () => {
  const paragraphs = makeParagraphs(['p1']);
  const h = makeHarness(paragraphs);
  h.engine.start();
  const firstObserver = h.observers.at(-1);

  firstObserver.callback([entry(paragraphs[0].el, true, 0.5)]);
  h.engine.pause();
  h.advance(200);

  const snap = h.engine.getSnapshot();
  assert.equal(snap.paused, true);
  assert.equal(snap.used, 0, 'hidden pages must not accumulate budget');
  assert.equal(firstObserver.disconnected, true);

  h.engine.resume();
  const secondObserver = h.observers.at(-1);
  assert.notEqual(secondObserver, firstObserver);
  assert.equal(h.engine.getSnapshot().used, 0, 'resume starts from an empty visible set');

  firstObserver.callback([entry(paragraphs[0].el, true, 1)]);
  h.advance(100);
  assert.equal(h.engine.getSnapshot().used, 0, 'stale observer callbacks are ignored');
});

test('font swap re-observes under a new epoch and drops the old visible set', () => {
  const paragraphs = makeParagraphs(['p1', 'p2']);
  const h = makeHarness(paragraphs);
  h.engine.start();
  const first = h.observers.at(-1);
  first.callback([entry(paragraphs[0].el, true, 1)]);
  h.advance(100);
  assert.equal(h.engine.getSnapshot().used, 1);

  const epochBefore = h.engine.epoch;
  h.engine.relayout('font-swap');
  assert.equal(h.engine.epoch, epochBefore + 1);
  assert.equal(first.disconnected, true);
  assert.equal(h.engine.getSnapshot().used, 0, 'old visible set cannot feed the new budget');

  first.callback([entry(paragraphs[0].el, true, 1), entry(paragraphs[1].el, true, 1)]);
  h.advance(100);
  assert.equal(h.engine.getSnapshot().used, 0, 'callback from pre-font-swap observer rejected');

  const second = h.observers.at(-1);
  second.callback([entry(paragraphs[1].el, true, 0.3)]);
  h.advance(100);
  assert.equal(h.engine.getSnapshot().used, 0.3);
});

test('dispose stops all timers and observers', () => {
  const h = makeHarness(makeParagraphs(['p1']));
  h.engine.start();
  const observer = h.observers.at(-1);
  observer.callback([entry({ __paragraphId: 'p1' }, true, 0.2)]);
  h.engine.dispose();
  h.advance(200);
  assert.equal(observer.disconnected, true);
  assert.equal(h.engine.getSnapshot().used, 0);
});

test('each invalidation event carries a reason and a monotonically increasing epoch', () => {
  const paragraphs = makeParagraphs(['p1']);
  const h = makeHarness(paragraphs);
  h.engine.start();
  assert.deepEqual(h.invalidations.map((e) => e.reason), ['start']);
  assert.equal(h.engine.epoch, 1);

  h.engine.pause();
  assert.equal(h.engine.epoch, 2);
  h.engine.resume();
  assert.equal(h.engine.epoch, 3);
  h.engine.relayout('font-swap');
  assert.equal(h.engine.epoch, 4);

  assert.deepEqual(
    h.invalidations.map((e) => e.reason),
    ['start', 'hidden', 'visible', 'font-swap'],
  );
  assert.deepEqual(
    h.invalidations.map((e) => e.epoch),
    [1, 2, 3, 4],
  );
});
