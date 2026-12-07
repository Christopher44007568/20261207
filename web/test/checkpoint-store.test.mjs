import test from 'node:test';
import assert from 'node:assert/strict';
import { CheckpointStore, ConcurrencyConflictError } from '../js/core/checkpoint-store.js';

test('rollback restores checkpoint contract but preserves newer records', async () => {
  const store = new CheckpointStore({ clock: () => '2026-12-07T08:00:00.000Z' });

  await store.updateRecord('r1', { name: 'checkpoint-value' }, { source: 'seed' });
  const checkpoint = await store.createCheckpoint({ label: '并发前检查点' });
  assert.equal(checkpoint.revision, 1);
  assert.equal(checkpoint.contract.eventContractVersion, 2);
  assert.equal(checkpoint.records[0].version, 1);

  const concurrent = await Promise.all([
    store.updateContract({ eventContractVersion: 3, bindingProfile: 'experimental-v3' }, { expectedRevision: 1, source: 'concurrent-contract' }),
    store.updateRecord('r1', { name: 'newer-than-checkpoint' }, { expectedRecordVersion: 1, source: 'concurrent-record-a' }),
    store.updateRecord('r2', { name: 'created-after-checkpoint' }, { source: 'concurrent-record-b' })
  ]);

  assert.equal(concurrent[0].contract.eventContractVersion, 3);
  assert.equal(concurrent[1].record.version, 2);
  assert.equal(concurrent[2].record.version, 1);
  assert.equal(store.getState().revision, 4);

  const rollback = await store.rollback(checkpoint.id);
  const state = store.getState();
  const r1 = state.records.find((record) => record.id === 'r1');
  const r2 = state.records.find((record) => record.id === 'r2');

  assert.equal(rollback.ok, true);
  assert.equal(state.contract.eventContractVersion, 2);
  assert.equal(state.contract.bindingProfile, 'versioned-source-bindings');
  assert.equal(r1.value.name, 'newer-than-checkpoint');
  assert.equal(r1.version, 2);
  assert.equal(r2.value.name, 'created-after-checkpoint');
  assert.deepEqual(rollback.preserved.map((item) => item.id).sort(), ['r1', 'r2']);
  assert.equal(rollback.preserved.find((item) => item.id === 'r1').reason, 'newer_than_checkpoint');
  assert.equal(rollback.preserved.find((item) => item.id === 'r2').reason, 'created_after_checkpoint');
  assert.equal(store.listCheckpoints().length, 1);
});

test('optimistic concurrency conflict is reported and does not mutate state', async () => {
  const store = new CheckpointStore();
  await store.updateContract({ eventContractVersion: 2 });
  const before = store.getState().revision;

  await assert.rejects(
    () => store.updateContract({ eventContractVersion: 4 }, { expectedRevision: before - 1 }),
    ConcurrencyConflictError
  );
  assert.equal(store.getState().revision, before);
  assert.equal(store.getState().contract.eventContractVersion, 2);

  await store.updateRecord('r1', { v: 1 });
  await assert.rejects(
    () => store.updateRecord('r1', { v: 2 }, { expectedRecordVersion: 9 }),
    ConcurrencyConflictError
  );
  assert.equal(store.getState().records[0].version, 1);
});

test('rollback restores records deleted after checkpoint while retaining newer edits', async () => {
  const store = new CheckpointStore();
  await store.updateRecord('keep', { value: 'cp' });
  await store.updateRecord('deleted', { value: 'cp-deleted' });
  const cp = await store.createCheckpoint();

  await store.updateRecord('keep', { value: 'newer' });
  await store.deleteRecord('deleted');
  const result = await store.rollback(cp.id);
  const ids = store.getState().records.map((record) => record.id).sort();

  assert.deepEqual(ids, ['deleted', 'keep']);
  assert.equal(store.getState().records.find((record) => record.id === 'keep').value.value, 'newer');
  assert.ok(result.restoredRecordIds.includes('deleted'));
});
