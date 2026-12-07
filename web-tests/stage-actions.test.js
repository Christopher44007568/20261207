import test from 'node:test';
import assert from 'node:assert/strict';

import { MultiDensityStage } from '../web/js/stage.js';
import { createFakeApi, memoryStorage, gridEnvelope } from './helpers/fixtures.js';

async function enteredStage(api = createFakeApi()) {
  const stage = new MultiDensityStage({ api, storage: memoryStorage() });
  stage.setViewport({ clientWidth: 1200, clientHeight: 700 });
  await stage.enter();
  return { stage, api };
}

test('confirmation locks state; a late same-token response is rejected and archived', async () => {
  const { stage } = await enteredStage();
  stage.select('evt-02');
  const confirmation = stage.confirmSelection();
  assert.ok(confirmation);
  assert.equal(confirmation.selectedId, 'evt-02');
  assert.equal(stage.confirmation.id.startsWith('cfm-'), true);
  const tokenIdAtConfirm = stage.lastToken.id;
  const blockCount = stage.layout.blocks.length;

  const outcome = await stage.simulateLateResponse();
  assert.equal(outcome.applied, false);
  assert.equal(outcome.reason, 'late-after-confirm');
  // Confirmed state and grid are untouched.
  assert.equal(stage.confirmation.selectedId, 'evt-02');
  assert.equal(stage.layout.blocks.length, blockCount);
  assert.equal(stage.events.length, 15);
  assert.equal(stage.lastToken.id, tokenIdAtConfirm);
  const rejected = stage.history.list().filter((e) => e.kind === 'response-rejected');
  assert.ok(rejected.some((e) => e.reason === 'late-after-confirm'));
  assert.ok(stage.notice.text.includes('迟到响应已拒收'));
});

test('without confirmation a delayed response applies normally', async () => {
  const api = createFakeApi();
  api.delayMs = 0;
  const { stage } = await enteredStage(api);
  const outcome = await stage.simulateLateResponse();
  assert.equal(outcome.applied, true);
  assert.equal(stage.events.length, 15);
});

test('removing the source archives the old response and opens a new guard epoch', async () => {
  const { stage, api } = await enteredStage();
  stage.select('evt-04');
  const archivedCountBefore = stage.history.list().length;

  const result = await stage.removeSource('src-sched-fixture');
  assert.ok(result.archived);
  assert.equal(result.archived.kind, 'response-archived');
  assert.equal(result.archived.reason, 'source-removed');
  assert.equal(result.archived.snapshot.events.length, 15);
  assert.equal(result.archived.snapshot.requestId, stage.envelope.requestId);
  assert.equal(stage.sourceRemoved, true);
  assert.equal(stage.guard.epoch, 1);
  assert.equal(api.calls.some((c) => c.method === 'removeSource' && c.id === 'src-sched-fixture'), true);
  assert.ok(stage.history.list().some((e) => e.kind === 'source-removed'));
  assert.ok(stage.history.list().length > archivedCountBefore);
  // The grid keeps rendering the archived response; selection survives.
  assert.equal(stage.selectedId, 'evt-04');
  assert.equal(stage.layout.blocks.length, 15);

  // A response carrying the pre-removal token is now stale and cannot apply.
  const oldToken = stage.lastToken;
  const oldResult = { data: gridEnvelope(), requestId: 'req-old' };
  const applied = stage.applyIncoming(oldToken, oldResult);
  assert.equal(applied.applied, false);
  assert.equal(applied.reason, 'stale');
  assert.ok(stage.history.list().some((e) => e.kind === 'response-rejected' && e.reason === 'stale'));
});

test('injected node failure is recorded with the failure node and keeps prior data', async () => {
  const { stage } = await enteredStage();
  await stage.injectFailure('build-layout');
  assert.ok(stage.error);
  assert.equal(stage.error.failureNode, 'build-layout');
  assert.equal(stage.error.atStep, 'build-layout');
  assert.equal(stage.events.length, 15); // last good response retained
  assert.equal(stage.layout.blocks.length, 15);
  assert.ok(stage.history.list().some((e) => e.kind === 'request-failed' && e.failureNode === 'build-layout'));
  stage.clearError();
  assert.equal(stage.error, null);
});

test('reset proxy restores the source and re-enters the stage', async () => {
  const { stage, api } = await enteredStage();
  await stage.removeSource();
  assert.equal(stage.sourceRemoved, true);
  await stage.resetProxy();
  assert.equal(stage.sourceRemoved, false);
  assert.equal(stage.open, true);
  assert.equal(stage.events.length, 15);
  assert.ok(api.calls.some((c) => c.method === 'reset'));
  assert.ok(api.calls.filter((c) => c.method === 'fetchDescriptor').length >= 2);
});

test('confirm without a selection reports an error notice', async () => {
  const { stage } = await enteredStage();
  stage.selectedId = null;
  const confirmation = stage.confirmSelection();
  assert.equal(confirmation, null);
  assert.equal(stage.guard.confirmed, false);
  assert.ok(stage.notice.text.includes('选择一个事件'));
});

test('density switch emits a scroll request and state change callback fires', async () => {
  const { stage } = await enteredStage();
  const updates = [];
  const unsubscribe = stage.subscribe((s, extra) => updates.push(extra));
  stage.setDensity('compact');
  assert.ok(updates.some((u) => u.densityChanged === true));
  assert.ok(stage.scrollRequest);
  unsubscribe();
});
