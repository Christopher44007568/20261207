import test from 'node:test';
import assert from 'node:assert/strict';

import { ResourceBag, ResourceRegistry } from '../server/web/js/resources.js';
import {
  Stage,
  SizePreset,
  resolveDimensions,
  isActive,
  isTerminal,
  createTask,
} from '../server/web/js/task-model.js';
import { buildComparison, canCompare } from '../server/web/js/compare.js';

function mockUrlApi() {
  return {
    created: [],
    revoked: [],
    createObjectURL(blob) {
      const url = `blob:${this.created.length + 1}`;
      this.created.push(url);
      return url;
    },
    revokeObjectURL(url) {
      this.revoked.push(url);
    },
  };
}

test('ResourceBag 释放时关闭所有解码对象并回收全部 Object URL，且幂等', () => {
  const urlApi = mockUrlApi();
  const bag = new ResourceBag(urlApi);
  const closeables = [
    { closed: false, close() { this.closed = true; } },
    { closed: false, close() { this.closed = true; } },
  ];
  closeables.forEach((item) => bag.track(item));
  const url1 = bag.createObjectUrl({});
  const url2 = bag.createObjectUrl({});

  bag.release();
  bag.release(); // 重复释放不报错、不重复 revoke

  assert.ok(closeables.every((item) => item.closed));
  assert.deepEqual([...urlApi.revoked].sort(), [url1, url2].sort());
  assert.equal(bag.released, true);
  assert.throws(() => bag.createObjectUrl({}), /已释放/);
});

test('ResourceRegistry 按任务释放，不影响其他任务的资源', () => {
  const urlApi = mockUrlApi();
  const registry = new ResourceRegistry(urlApi);
  const bagA = registry.bagFor('a');
  const bagB = registry.bagFor('b');
  bagA.createObjectUrl({});
  bagB.createObjectUrl({});

  registry.release('a');
  assert.equal(bagA.released, true);
  assert.equal(bagB.released, false);

  registry.releaseAll();
  assert.equal(bagB.released, true);
});

test('resolveDimensions 保持比例且不放大', () => {
  assert.deepEqual(resolveDimensions(400, 200, SizePreset.NATIVE), { width: 400, height: 200 });
  assert.deepEqual(resolveDimensions(400, 200, SizePreset.P128), { width: 128, height: 64 });
  assert.deepEqual(resolveDimensions(100, 50, SizePreset.P512), { width: 100, height: 50 });
  assert.deepEqual(resolveDimensions(300, 600, SizePreset.P256), { width: 128, height: 256 });
});

test('阶段判定区分尚未开始与真实解码中', () => {
  assert.equal(isActive(Stage.IDLE), false);
  assert.equal(isActive(Stage.FETCHING), true);
  assert.equal(isActive(Stage.WEBCODECS), true);
  assert.equal(isTerminal(Stage.SUCCEEDED), true);
  assert.equal(isTerminal(Stage.IDLE), false);

  const task = createTask('t1', { id: 't1', name: 'x', url: '/x.png' });
  assert.equal(task.stage, Stage.IDLE);
  assert.equal(task.attempts, 0);
});

test('buildComparison 标记差异字段并拒绝未完成任务', () => {
  const base = {
    ...createTask('a', { id: 'a', name: '图 A', url: '/a.png' }),
    stage: Stage.SUCCEEDED,
    sizePreset: SizePreset.P256,
    engine: 'webcodecs',
    naturalWidth: 400,
    naturalHeight: 300,
    outputWidth: 256,
    outputHeight: 192,
    previewUrl: 'blob:a',
    attempts: 1,
  };
  const other = {
    ...base,
    id: 'b',
    source: { id: 'b', name: '图 B', url: '/b.png' },
    previewUrl: 'blob:b',
    engine: 'native',
  };

  assert.equal(canCompare(base), true);
  const comparison = buildComparison(base, other);
  const engineRow = comparison.rows.find((row) => row.key === 'engine');
  assert.equal(engineRow.equal, false);
  const outputRow = comparison.rows.find((row) => row.key === 'output');
  assert.equal(outputRow.equal, true);
  assert.ok(comparison.differing >= 1);

  const idle = createTask('c', { id: 'c', name: '图 C', url: '/c.png' });
  assert.equal(canCompare(idle), false);
  assert.throws(() => buildComparison(base, idle), /只有解码完成/);
});
