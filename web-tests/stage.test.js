import test from 'node:test';
import assert from 'node:assert/strict';

import { MultiDensityStage, validateStageDescriptor } from '../web/js/stage.js';
import { createFakeApi, memoryStorage, DESCRIPTOR } from './helpers/fixtures.js';

function makeStage({ storage = memoryStorage(), api = createFakeApi() } = {}) {
  const stage = new MultiDensityStage({ api, storage });
  stage.setViewport({ clientWidth: 560, clientHeight: 240 });
  return { stage, api, storage };
}

test('validateStageDescriptor requires source, version and failureNode', () => {
  assert.deepEqual(validateStageDescriptor(DESCRIPTOR), []);
  assert.deepEqual(validateStageDescriptor({ ...DESCRIPTOR, source: {} }), ['source']);
  assert.deepEqual(validateStageDescriptor({ ...DESCRIPTOR, version: '' }), ['version']);
  assert.deepEqual(validateStageDescriptor({ ...DESCRIPTOR, failureNode: '  ' }), ['failureNode']);
  const missing = validateStageDescriptor({ source: DESCRIPTOR.source });
  assert.ok(missing.includes('version') && missing.includes('failureNode'));
});

test('enter loads the fixed-field stage with identity triple and grid', async () => {
  const { stage, api } = makeStage();
  const result = await stage.enter();
  assert.equal(result.ok, true);
  assert.equal(stage.open, true);
  assert.equal(stage.descriptor.version, 'sched-grid/v1.3.0');
  assert.equal(stage.descriptor.failureNode, 'build-layout');
  assert.equal(stage.descriptor.source.id, 'src-sched-fixture');
  assert.equal(stage.events.length, 15);
  assert.equal(stage.resources.length, 4);
  assert.equal(stage.layout.blocks.length, 15);
  assert.ok(api.calls.some((c) => c.method === 'fetchDescriptor'));
  assert.ok(api.calls.some((c) => c.method === 'fetchGrid'));
  assert.ok(stage.history.list().some((e) => e.kind === 'stage-enter'));
});

test('enter rejects an incomplete descriptor and records the missing fields', async () => {
  for (const omit of ['source', 'version', 'failureNode']) {
    const { stage } = makeStage();
    const result = await stage.enter({ omit });
    assert.equal(result.ok, false, `omit ${omit} should fail`);
    assert.ok(result.missing.includes(omit));
    assert.equal(stage.open, false);
    assert.equal(stage.error.kind, 'descriptor-incomplete');
    assert.ok(stage.error.message.includes(omit === 'failureNode' ? '失败节点' : omit === 'source' ? '来源' : '版本'));
    assert.ok(stage.history.list().some((e) => e.kind === 'stage-enter-rejected'));
  }

  // A later complete enter succeeds (close/re-enter recovery).
  const { stage } = makeStage();
  await stage.enter({ omit: 'failureNode' });
  const retry = await stage.enter();
  assert.equal(retry.ok, true);
  assert.equal(stage.open, true);
});

test('close and re-enter reload the triple and keep stage history', async () => {
  const { stage, api } = makeStage();
  await stage.enter();
  stage.select('evt-07');
  stage.close();
  assert.equal(stage.open, false);
  assert.equal(stage.selectedId, 'evt-07'); // selection survives close

  const again = await stage.enter();
  assert.equal(again.ok, true);
  assert.equal(stage.open, true);
  assert.equal(stage.selectedId, 'evt-07');
  const kinds = stage.history.list().map((e) => e.kind);
  assert.ok(kinds.includes('stage-close'));
  assert.equal(kinds.filter((k) => k === 'stage-enter').length, 2);
  assert.equal(api.calls.filter((c) => c.method === 'fetchDescriptor').length, 2);
});

test('density switch preserves selection and filters and restores the anchor on return', async () => {
  const { stage } = makeStage();
  await stage.enter();
  stage.select('evt-03');
  stage.setFilters({ category: '拍摄', resourceId: 'all', status: 'all', query: '' });

  // User scrolled standard so 10:00 sits at the time-viewport left edge.
  stage.recordScroll({ scrollLeft: 152, scrollTop: 0 });
  const compact = stage.setDensity('compact');
  assert.equal(compact.changed, true);
  assert.ok(Math.abs(stage.scrollRequest.scrollLeft - 92) < 0.01);
  assert.equal(stage.selectedId, 'evt-03');
  assert.equal(stage.filters.category, '拍摄');
  assert.equal(stage.layout.spec.rowHeight, 44);
  assert.ok(stage.layout.blocks.every((b) => b.resourceId === 'res-studio-a'));
  // Mimic the adapter applying the target scroll and the resulting scroll event.
  stage.recordScroll({ scrollLeft: stage.scrollRequest.scrollLeft, scrollTop: stage.scrollRequest.scrollTop });

  const loose = stage.setDensity('loose');
  assert.ok(Math.abs(loose.scrollTarget.scrollLeft - 236) < 0.01);
  stage.recordScroll({ scrollLeft: loose.scrollTarget.scrollLeft, scrollTop: loose.scrollTarget.scrollTop });

  // Back to compact restores its exact anchor.
  const backCompact = stage.setDensity('compact');
  assert.equal(backCompact.scrollTarget.restored, true);
  assert.ok(Math.abs(backCompact.scrollTarget.scrollLeft - 92) < 0.01);
  stage.recordScroll({ scrollLeft: backCompact.scrollTarget.scrollLeft, scrollTop: backCompact.scrollTarget.scrollTop });

  // Back to the original standard density restores the original scroll anchor.
  const backStandard = stage.setDensity('standard');
  assert.equal(backStandard.scrollTarget.restored, true);
  assert.equal(backStandard.scrollTarget.scrollLeft, 152);
  assert.equal(stage.density, 'standard');
  assert.equal(stage.selectedId, 'evt-03');
  assert.equal(stage.filters.category, '拍摄');
});

test('switching filters never clears the current selection', async () => {
  const { stage } = makeStage();
  await stage.enter();
  stage.select('evt-01'); // 拍摄 / 摄影棚 A
  assert.equal(stage.selectedVisible(), true);

  stage.setFilters({ category: '会议' });
  assert.equal(stage.selectedId, 'evt-01');
  assert.equal(stage.selectedEvent().id, 'evt-01');
  assert.equal(stage.selectedVisible(), false); // hidden by filter but retained
  assert.equal(stage.layout.blocks.length, 4);

  stage.setFilters({ query: '不存在的事件' });
  assert.equal(stage.selectedId, 'evt-01');
  assert.equal(stage.layout.blocks.length, 0);

  stage.resetFilters();
  assert.equal(stage.selectedId, 'evt-01');
  assert.equal(stage.selectedVisible(), true);
  assert.equal(stage.layout.blocks.length, 15);
});

test('preferences persist across stage instances', async () => {
  const storage = memoryStorage();
  const first = new MultiDensityStage({ api: createFakeApi(), storage });
  await first.enter();
  first.setDensity('compact');
  first.select('evt-03');
  first.setFilters({ category: '拍摄' });

  const second = new MultiDensityStage({ api: createFakeApi(), storage });
  assert.equal(second.density, 'compact');
  assert.equal(second.selectedId, 'evt-03');
  assert.equal(second.filters.category, '拍摄');
  await second.enter();
  assert.equal(second.layout.blocks.length, 5);
  assert.equal(second.selectedVisible(), true);
});
