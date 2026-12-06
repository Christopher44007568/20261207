import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AttemptGate,
  RequestSequence,
  describeConflict,
} from '../../web/js/session-core.js';

test('filter change invalidates already pending requests', () => {
  const sequence = new RequestSequence();
  const oldRequest = sequence.begin('all');
  const requestAfterFilter = sequence.begin('errors');
  assert.equal(sequence.canApply(oldRequest), false);
  assert.equal(sequence.canApply(requestAfterFilter), true);

  const invalidation = sequence.invalidate('errors');
  assert.equal(invalidation.stale.length, 2);
  assert.equal(sequence.canApply(requestAfterFilter), false);
  assert.equal(sequence.canApply(oldRequest), false);
});

test('failed attempt rejects late data even after the episode is reopened', () => {
  const gate = new AttemptGate('episode-1/attempt-1');
  assert.equal(gate.ingest('episode-1/attempt-1', 'row-1', 'first').accepted, true);
  assert.equal(gate.fail('episode-1/attempt-1', 'layout').accepted, true);

  const lateDuringFailure = gate.ingest('episode-1/attempt-1', 'row-2', 'late');
  assert.equal(lateDuringFailure.accepted, false);
  assert.equal(lateDuringFailure.reason, 'late-from-previous-attempt');

  const reopened = gate.reopen('episode-1/attempt-2');
  assert.equal(reopened.attemptId, 'episode-1/attempt-2');
  assert.equal(reopened.epoch, 2);
  assert.deepEqual(reopened.accepted, []);

  const oldAttemptLate = gate.ingest('episode-1/attempt-1', 'row-3', 'older');
  assert.equal(oldAttemptLate.accepted, false);
  const fresh = gate.ingest('episode-1/attempt-2', 'row-4', 'fresh');
  assert.equal(fresh.accepted, true);

  const snapshot = gate.snapshot();
  assert.deepEqual(snapshot.accepted.map((row) => row.dataId), ['row-4']);
  assert.equal(snapshot.late.length, 2);
  assert.equal(snapshot.history.length, 1);
  assert.deepEqual(snapshot.history[0].accepted.map((row) => row.dataId), ['row-1']);
});

test('reopened attempt starts clean even if failure had no late response yet', () => {
  const gate = new AttemptGate('episode-2/attempt-1');
  gate.fail('episode-2/attempt-1', 'fetch');
  gate.reopen('episode-2/attempt-2');
  assert.equal(gate.ingest('episode-2/attempt-1', 'late', 'never-absorb').accepted, false);
  assert.equal(gate.snapshot().accepted.length, 0);
});

test('layout conflict keeps current and attempted versions visible', () => {
  const body = {
    error: {
      code: 'LAYOUT_REVISION_CONFLICT',
      details: {
        profileKey: 'desktop/review/wide',
        expectedRevision: 2,
        current: {
          revision: 3,
          layout: { panels: { canvas: { size: 710 } } },
        },
        attemptedLayout: { panels: { canvas: { size: 760 } } },
      },
    },
  };
  const conflict = describeConflict(body);
  assert.equal(conflict.choice, 'unresolved');
  assert.equal(conflict.currentRevision, 3);
  assert.equal(conflict.currentLayout.panels.canvas.size, 710);
  assert.equal(conflict.attemptedLayout.panels.canvas.size, 760);
});
