import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DomTarget, createFakeElement, PhaseCoordinator, VirtualScheduler } from '../src/index.js';

test('DomTarget applies mapped styles and tracks ownership', () => {
  const element = createFakeElement('card');
  const target = new DomTarget(element);

  target.applyVisual({ phase: 'enter', visualState: 'active', reducedMotion: false, delayMs: 120 });
  assert.equal(element.style.opacity, '1');
  assert.equal(element.style.transitionDuration, '120ms');
  assert.ok(target.ownedStyleCount > 0);

  target.release();
  assert.equal(element.style.opacity, '');
  assert.equal(element.style.transform, '');
  assert.equal(target.ownedStyleCount, 0);
  assert.equal(target.activeTimerCount, 0);
});

test('reduced motion applies zero-duration transitions', () => {
  const element = createFakeElement('banner');
  const target = new DomTarget(element);
  target.applyVisual({ phase: 'enter', visualState: 'active', reducedMotion: true, delayMs: 300 });
  assert.equal(element.style.transitionDuration, '0ms');
});

test('cancellation through the coordinator clears adapter ownership', async () => {
  const scheduler = new VirtualScheduler();
  const target = new DomTarget(createFakeElement('toast'));
  const coordinator = new PhaseCoordinator({ scheduler });
  const done = coordinator.start({
    targets: [target],
    phases: { enter: { delayMs: 50 }, wait: { delayMs: 500 }, exit: { delayMs: 50 } },
  });

  await scheduler.tick(60);
  assert.ok(target.ownedStyleCount > 0);
  coordinator.cancel();
  const result = await done;

  assert.equal(result.status, 'canceled');
  assert.equal(target.ownedStyleCount, 0);
  assert.equal(target.activeTimerCount, 0);
});

test('DomTarget rejects elements without a style map', () => {
  assert.throws(() => new DomTarget({}), /style map/);
  assert.throws(() => new DomTarget({ style: {} }), /needs an id/);
});
