import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ComplexPhaseCoordinator } from '../src/complex-phase-coordinator.js';
import { VirtualScheduler } from '../src/scheduler.js';

class RecordingTarget {
  constructor(id) {
    this.id = id;
    this.calls = [];
  }

  applyVisual(descriptor) {
    this.calls.push(descriptor);
  }

  release() {}
}

function makeComplex() {
  const scheduler = new VirtualScheduler();
  const complex = new ComplexPhaseCoordinator({ scheduler });
  const targets = [new RecordingTarget('a'), new RecordingTarget('b')];
  const config = {
    targets,
    phases: { enter: { delayMs: 100 }, wait: { delayMs: 300 }, exit: { delayMs: 80 } },
  };
  return { scheduler, complex, targets, config };
}

test('switching context lists changes accumulated since the previous context', async () => {
  const { scheduler, complex, config } = makeComplex();
  const first = complex.switchContext({ objectId: 'obj-1', conditions: { open: true } }, config);
  await scheduler.tick(50);
  complex.interrupt('user-navigates');
  await first.run;

  const second = complex.switchContext({ objectId: 'obj-2', conditions: { open: false } }, config);
  assert.equal(complex.version, 2);
  assert.equal(second.context.objectId, 'obj-2');
  assert.ok(second.rolledBackChanges.some((entry) => entry.type === 'interrupt'));
  assert.ok(complex.changeLog.some((entry) => entry.type === 'context-switch' && entry.fromObject === 'obj-1'));
});

test('late results from a stale context are quarantined and never applied', () => {
  const { complex, config } = makeComplex();
  complex.switchContext({ objectId: 'obj-1' }, config);
  complex.submitResult({ key: 'price', source: 'api-a', version: 1, payload: { value: 10 } });

  complex.switchContext({ objectId: 'obj-2' }, config);
  const late = complex.submitResult({ key: 'price', source: 'api-a', version: 1, payload: { value: 99 } });

  assert.equal(late.accepted, false);
  assert.equal(late.reason, 'late');
  assert.equal(complex.lateResults.length, 1);
  assert.equal(complex.lateResults[0].currentVersion, 2);
  assert.equal(complex.getResult('price'), null);
});

test('contradictory results retain both sources instead of overwriting', () => {
  const { complex, config } = makeComplex();
  complex.switchContext({ objectId: 'obj-1' }, config);

  const first = complex.submitResult({ key: 'stock', source: 'warehouse', version: 1, payload: { count: 4 } });
  const second = complex.submitResult({ key: 'stock', source: 'storefront', version: 1, payload: { count: 0 } });

  assert.equal(first.accepted, true);
  assert.equal(second.accepted, false);
  assert.equal(second.reason, 'conflict');

  const conflict = complex.getConflict('stock');
  assert.ok(conflict);
  assert.deepEqual(conflict.sources.map((entry) => entry.source), ['warehouse', 'storefront']);
  assert.deepEqual(conflict.sources.map((entry) => entry.payload.count), [4, 0]);

  // The originally applied source remains intact; nothing was overwritten.
  assert.equal(complex.getResult('stock').payload.count, 4);
});

test('identical payloads from different sources are not treated as conflicts', () => {
  const { complex, config } = makeComplex();
  complex.switchContext({ objectId: 'obj-1' }, config);
  complex.submitResult({ key: 'stock', source: 'warehouse', version: 1, payload: { count: 4 } });
  const again = complex.submitResult({ key: 'stock', source: 'cache', version: 1, payload: { count: 4 } });
  assert.equal(again.accepted, true);
  assert.equal(complex.getConflict('stock'), null);
});

test('cancel is recorded in the change log', async () => {
  const { scheduler, complex, config } = makeComplex();
  const started = complex.switchContext({ objectId: 'obj-1' }, config);
  await scheduler.tick(50);
  complex.cancel('user-closed');
  await started.run;

  assert.ok(complex.changeLog.some((entry) => entry.type === 'cancel' && entry.reason === 'user-closed'));
});
