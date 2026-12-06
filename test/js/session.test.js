import test from 'node:test';
import assert from 'node:assert/strict';

import { SessionStore } from '../../web/js/session.js';

const steps = [
  { id: 'S1', name: '设备自检' },
  { id: 'S2', name: '内容核对' },
  { id: 'S3', name: '互动联调' },
  { id: 'S4', name: '结果确认' },
];

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

test('current step survives a blocked navigation and a rebuild', () => {
  const storage = memoryStorage();
  const store = new SessionStore(steps, storage);
  assert.equal(store.goToStep('S2', null), true);
  assert.equal(store.currentStepId, 'S2');

  // Rotation in progress: mis-touch must not move the step.
  const blocked = store.next('rotating');
  assert.equal(blocked, false);
  assert.equal(store.currentStepId, 'S2');

  // A new instance (orientation switch / reload) restores the step.
  const rebuilt = new SessionStore(steps, storage);
  assert.equal(rebuilt.currentStepId, 'S2');
});

test('unsubmitted notes are retained until explicit confirmation', () => {
  const storage = memoryStorage();
  const store = new SessionStore(steps, storage);
  store.goToStep('S4', null);
  store.saveNote('S4', '草稿：灯光偏暖，待复核');

  const rebuilt = new SessionStore(steps, storage);
  assert.equal(rebuilt.noteFor('S4'), '草稿：灯光偏暖，待复核');
  assert.equal(rebuilt.isConfirmed('S4'), false);

  assert.equal(rebuilt.confirmStep('S4'), true);
  assert.equal(rebuilt.isConfirmed('S4'), true);

  // Empty notes cannot be submitted.
  assert.equal(rebuilt.confirmStep('S1'), false);
});

test('prev/next stay within the step range', () => {
  const store = new SessionStore(steps, memoryStorage());
  assert.equal(store.prev(null), false);
  assert.equal(store.next(null), true);
  assert.equal(store.currentStepId, 'S2');
  store.goToStep('S4', null);
  assert.equal(store.next(null), false);
});

test('archiveForFilter snapshots the run before a filter switch', () => {
  const store = new SessionStore(steps, memoryStorage());
  store.saveNote('S1', 'stable 备注');
  store.confirmStep('S1');
  const archived = store.archiveForFilter('beta');
  assert.equal(archived.filter, 'beta');
  assert.equal(archived.notes.S1, 'stable 备注');
  assert.ok(archived.confirmed.S1);
});

test('corrupt storage falls back to a fresh session', () => {
  const storage = memoryStorage();
  storage.setItem('exhibit-control-session-v1', '{not-json');
  const store = new SessionStore(steps, storage);
  assert.equal(store.currentStepId, 'S1');
});
