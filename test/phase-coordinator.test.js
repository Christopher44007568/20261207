import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PhaseCoordinator } from '../src/phase-coordinator.js';
import { VirtualScheduler } from '../src/scheduler.js';

class RecordingTarget {
  constructor(id) {
    this.id = id;
    this.calls = [];
    this.releases = 0;
  }

  applyVisual(descriptor) {
    this.calls.push({ ...descriptor });
  }

  release() {
    this.releases += 1;
  }
}

function makeHarness(options = {}) {
  const scheduler = new VirtualScheduler();
  const targets = [new RecordingTarget('a'), new RecordingTarget('b')];
  const coordinator = new PhaseCoordinator({ scheduler, ...options });
  return {
    scheduler,
    targets,
    coordinator,
    start: (overrides = {}) =>
      coordinator.start({
        targets,
        phases: {
          enter: { delayMs: 100 },
          wait: { delayMs: 400 },
          exit: { delayMs: 80 },
        },
        ...overrides,
      }),
  };
}

test('completes enter/wait/exit and converges visual and business state', async () => {
  const { scheduler, coordinator, start } = makeHarness();
  const done = start();
  await scheduler.runAll();
  const result = await done;

  assert.equal(result.status, 'complete');
  for (const id of ['a', 'b']) {
    assert.equal(coordinator.getVisualState(id), 'hidden');
    assert.equal(coordinator.getBusinessState(id), 'hidden');
  }
  const phases = coordinator.checkpoints.map((cp) => cp.afterPhase);
  assert.deepEqual(phases, [null, 'enter', 'wait', 'exit']);
});

test('interrupt during enter rolls every element back to cp-0', async () => {
  const { scheduler, coordinator, start } = makeHarness();
  const done = start();
  await scheduler.tick(50);
  coordinator.interrupt('navigate-away');
  const result = await done;

  assert.equal(result.status, 'interrupted');
  assert.equal(result.checkpointId, 'cp-0');
  assert.equal(result.phase, 'enter');
  for (const record of result.snapshot) {
    assert.equal(record.visualState, record.businessState);
    assert.equal(record.visualState, 'hidden');
  }
  assert.equal(scheduler.pending, 0);
});

test('interrupt during wait keeps the post-enter checkpoint and releases timers', async () => {
  const { scheduler, coordinator, start } = makeHarness();
  const done = start();
  await scheduler.tick(150);
  assert.deepEqual(coordinator.snapshot().map((r) => r.timerHeld), [true, true]);

  coordinator.interrupt('user-clicks');
  const result = await done;
  assert.equal(result.checkpointId, 'cp-1');
  for (const record of result.snapshot) {
    assert.equal(record.businessState, 'active');
    assert.equal(record.visualState, 'active');
    assert.equal(record.timerHeld, false);
  }
});

test('interrupt during exit restores the post-enter checkpoint', async () => {
  const { scheduler, coordinator, start } = makeHarness();
  const done = start();
  await scheduler.tick(540);
  assert.equal(coordinator.getVisualState('a'), 'hidden');
  assert.equal(coordinator.latestCheckpoint.id, 'cp-2');

  coordinator.interrupt('undo-dismiss');
  const result = await done;
  assert.equal(result.checkpointId, 'cp-2');
  for (const record of result.snapshot) {
    assert.equal(record.visualState, 'active');
    assert.equal(record.businessState, 'active');
  }
});

test('reduced motion skips timers and lands directly in the final operable state', async () => {
  const { scheduler, coordinator, start } = makeHarness({ reducedMotion: true });
  const done = start();
  await scheduler.tick(1);
  const result = await done;

  assert.equal(result.status, 'complete');
  assert.equal(scheduler.pending, 0);
  const waits = coordinator.snapshot();
  assert.ok(waits.every((record) => record.visualState === record.businessState));
});

test('cancel rolls back and releases target resources', async () => {
  const { scheduler, coordinator, targets, start } = makeHarness();
  const done = start();
  await scheduler.tick(150);
  coordinator.cancel('closed-by-user');
  const result = await done;

  assert.equal(result.status, 'canceled');
  assert.equal(result.reason, 'closed-by-user');
  for (const target of targets) {
    assert.ok(target.releases >= 1);
  }
  assert.equal(scheduler.pending, 0);
});

test('replay restores only the requested target', async () => {
  const { scheduler, coordinator, targets, start } = makeHarness();
  const done = start();
  await scheduler.runAll();
  await done;

  const untouchedCallsBefore = targets[1].calls.length;
  const replay = coordinator.replay(['a']);
  await scheduler.runAll();
  const result = await replay;

  assert.deepEqual(result.replayed, ['a']);
  assert.equal(targets[1].calls.length, untouchedCallsBefore);
  assert.ok(targets[0].calls.some((call) => call.phase === 'replay-restore'));
});

test('interrupting a replay converges on the last established checkpoint', async () => {
  const { scheduler, coordinator, start } = makeHarness();
  const done = start();
  await scheduler.runAll();
  await done;

  const replay = coordinator.replay(['a']);
  await scheduler.tick(20);
  coordinator.interrupt('replay-interrupted');
  const result = await replay;
  assert.equal(result.status, 'interrupted');
  assert.equal(coordinator.getVisualState('a'), coordinator.getBusinessState('a'));
  assert.equal(coordinator.getVisualState('b'), coordinator.getBusinessState('b'));
});

test('checkpoint events expose only cloned snapshots', async () => {
  const { scheduler, coordinator, start } = makeHarness();
  const seen = [];
  coordinator.on('checkpoint', (checkpoint) => seen.push(checkpoint.id));
  const done = start();
  await scheduler.runAll();
  await done;
  assert.deepEqual(seen, ['cp-0', 'cp-1', 'cp-2', 'cp-3']);

  const cloned = coordinator.checkpoints;
  cloned[0].elements[0].businessState = 'tampered';
  assert.notEqual(coordinator.getBusinessState('a'), 'tampered');
});
