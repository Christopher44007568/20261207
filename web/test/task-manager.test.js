import test from 'node:test';
import assert from 'node:assert/strict';

import { TaskManager } from '../js/task-manager.js';

function makeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    map,
  };
}

function makeFakeApi() {
  const calls = [];
  let seq = 0;
  const tasks = new Map();
  const drafts = new Map();

  const api = {
    calls,
    createTask(filter) {
      calls.push(['createTask', filter]);
      seq += 1;
      const task = {
        id: `task-${seq}`,
        filter,
        activeEpoch: 1,
        status: 'running',
        snapshots: [],
      };
      tasks.set(task.id, task);
      return Promise.resolve({ ...task });
    },
    getTask(id) {
      return Promise.resolve({ ...tasks.get(id) });
    },
    listTasks() {
      return Promise.resolve([...tasks.values()].map((t) => ({ ...t })).reverse());
    },
    bumpEpoch(id) {
      const task = tasks.get(id);
      task.activeEpoch += 1;
      return Promise.resolve({ ...task });
    },
    submitSnapshot(id, snapshot) {
      const task = tasks.get(id);
      if (snapshot.epoch !== task.activeEpoch) {
        const err = new Error('stale epoch');
        err.status = 409;
        return Promise.reject(err);
      }
      task.snapshots.push(snapshot);
      return Promise.resolve({ ...task });
    },
    completeTask(id) {
      const task = tasks.get(id);
      task.status = 'completed';
      return Promise.resolve({ ...task });
    },
    saveDraft(id, draft) {
      drafts.set(id, { ...draft });
      return Promise.resolve({ ...draft });
    },
    recoverDraft(id) {
      return Promise.resolve({ task: { ...tasks.get(id) }, draft: drafts.get(id) ?? {} });
    },
  };
  return api;
}

test('filter update opens a new operation while existing operations continue', async () => {
  const api = makeFakeApi();
  const manager = new TaskManager(api, { storageRef: makeStorage() });

  const first = await manager.applyFilter({ objectId: 'doc-1', condition: 'all' });
  const second = await manager.applyFilter({ objectId: 'doc-2', condition: 'unread' });
  assert.notEqual(first.id, second.id);
  assert.equal(manager.currentTaskId, second.id);

  const history = await manager.listHistory();
  assert.equal(history.length, 2);
  assert.ok(history.every((t) => t.status === 'running'));
});

test('draft is saved and recovered together with its original task', async () => {
  const api = makeFakeApi();
  const storage = makeStorage();
  const manager = new TaskManager(api, { storageRef: storage });
  const task = await manager.applyFilter({ objectId: 'doc-9' });

  await manager.saveDraft('half written note');
  const restored = await new TaskManager(api, { storageRef: storage }).restore(task.id);
  assert.equal(restored.task.id, task.id);
  assert.equal(restored.draft.body, 'half written note');
  assert.equal(restored.draft.taskId, task.id, 'draft must stay bound to the original task');
  assert.equal(restored.mismatch, false);
});

test('stale snapshot is rejected with 409 then the task re-syncs', async () => {
  const api = makeFakeApi();
  const manager = new TaskManager(api, { storageRef: makeStorage() });
  const task = await manager.applyFilter({ objectId: 'doc-1' });

  const result = await manager.submitStableSnapshot({
    epoch: task.activeEpoch,
    paragraphs: [{ paragraphId: 'p1', ratio: 0.5 }],
  });
  assert.equal(result.accepted, true);

  await manager.bumpEpoch('font-swap');
  const stale = await manager.submitStableSnapshot({
    epoch: task.activeEpoch,
    paragraphs: [{ paragraphId: 'p1', ratio: 1 }],
  });
  assert.equal(stale.accepted, false);
  assert.equal(stale.reason, 'stale-epoch');
  assert.equal(manager.currentTask.activeEpoch, task.activeEpoch + 1);
});

test('completed task exposes read-only history and keeps other operations untouched', async () => {
  const api = makeFakeApi();
  const storage = makeStorage();
  const manager = new TaskManager(api, { storageRef: storage });
  await manager.applyFilter({ objectId: 'doc-1' });
  const firstId = manager.currentTaskId;

  await manager.completeCurrent();
  assert.equal(manager.isHistoryReadOnly, true);

  const snapshotResult = await manager.submitStableSnapshot({
    epoch: 1,
    paragraphs: [{ paragraphId: 'p1', ratio: 0.2 }],
  });
  assert.deepEqual(snapshotResult, { accepted: false, reason: 'read-only' });

  await assert.rejects(() => manager.saveDraft('nope'), /read-only/);
  assert.equal([...storage.map.values()].length, 0, 'local draft removed on completion');

  const next = await manager.applyFilter({ objectId: 'doc-2' });
  assert.notEqual(next.id, firstId);
  assert.equal(manager.isHistoryReadOnly, false);
  const history = await manager.listHistory();
  assert.equal(history.length, 2);
});
