import test from 'node:test';
import assert from 'node:assert/strict';

import { MultiDensityStage } from '../web/js/stage.js';
import { GridDomAdapter } from '../web/js/dom-adapter.js';
import { createAdapterSkeleton } from './helpers/fake-dom.js';
import { createFakeApi, memoryStorage, EVENTS } from './helpers/fixtures.js';

async function setupAdapter() {
  const skeleton = createAdapterSkeleton();
  const { doc, gridScroll, gridCanvas, densityGroup } = skeleton;
  const api = createFakeApi();
  const stage = new MultiDensityStage({ api, storage: memoryStorage() });
  const adapter = new GridDomAdapter(stage, doc);
  await stage.enter();
  return { stage, adapter, doc, gridScroll, gridCanvas, densityGroup };
}

test('adapter renders all fixed events as positioned blocks with time data', async () => {
  const { gridCanvas, doc } = await setupAdapter();
  const blocks = gridCanvas.querySelectorAll('.event-block');
  assert.equal(blocks.length, EVENTS.length);
  const block03 = gridCanvas.querySelector('[data-event-id="evt-03"]');
  assert.ok(block03);
  const evt03 = EVENTS.find((e) => e.id === 'evt-03');
  assert.equal(block03.dataset.startMs, String(Date.parse(evt03.startAt)));
  assert.equal(block03.dataset.endMs, String(Date.parse(evt03.endAt)));
  assert.ok(parseFloat(block03.style.left) > 0);
  assert.ok(parseFloat(block03.style.width) > 0);
  assert.equal(gridCanvas.querySelectorAll('.grid-row').length, 4);
  assert.equal(gridCanvas.querySelectorAll('.tick.major').length, 13);
  assert.ok(doc.getElementById('stageVersionValue').textContent.includes('sched-grid/v1.3.0'));
  assert.equal(doc.getElementById('stageFailureNodeValue').textContent, 'build-layout');
  assert.ok(doc.getElementById('stageSourceValue').textContent.includes('Go 请求代理'));
});

test('density switch re-projects geometry while time attributes stay fixed', async () => {
  const { stage, gridCanvas, densityGroup } = await setupAdapter();
  const before = gridCanvas.querySelector('[data-event-id="evt-12"]');
  const widthStandard = parseFloat(before.style.width);
  const startStandard = before.dataset.startMs;

  stage.setDensity('compact');
  const compactBlock = gridCanvas.querySelector('[data-event-id="evt-12"]');
  const widthCompact = parseFloat(compactBlock.style.width);
  assert.ok(widthCompact < widthStandard);
  assert.equal(compactBlock.dataset.startMs, startStandard);
  assert.equal(densityGroup.children[0].classList.contains('active'), true);
  assert.equal(densityGroup.children[0].getAttribute('aria-pressed'), 'true');

  stage.setDensity('loose');
  const looseBlock = gridCanvas.querySelector('[data-event-id="evt-12"]');
  assert.ok(parseFloat(looseBlock.style.width) > widthStandard);
  assert.equal(looseBlock.dataset.startMs, startStandard);
});

test('clicking a block selects it and renders the detail panel', async () => {
  const { stage, gridCanvas, doc } = await setupAdapter();
  const target = gridCanvas.querySelector('[data-event-id="evt-02"]');
  gridCanvas.dispatch({ type: 'click', target });
  assert.equal(stage.selectedId, 'evt-02');
  assert.ok(doc.getElementById('eventDetail').textContent.includes('棚内口播补拍'));
  const selected = gridCanvas.querySelector('.event-block.selected');
  assert.equal(selected.dataset.eventId, 'evt-02');
});

test('density buttons dispatch stage density changes', async () => {
  const { stage, densityGroup } = await setupAdapter();
  const compactButton = densityGroup.children[0];
  compactButton.dispatch({ type: 'click' });
  assert.equal(stage.density, 'compact');
  assert.equal(compactButton.classList.contains('active'), true);
});

test('scroll events feed the anchor book for the current density', async () => {
  const { stage, gridScroll, densityGroup } = await setupAdapter();
  densityGroup.children[1].dispatch({ type: 'click' }); // standard
  gridScroll.scrollLeft = 152;
  gridScroll.scrollTop = 0;
  gridScroll.dispatch({ type: 'scroll' });
  assert.equal(stage.scroll.scrollLeft, 152);
  assert.equal(stage.anchors.get('standard').scrollLeft, 152);
});

test('filtering keeps the selected detail and the history renders archives', async () => {
  const { stage, gridCanvas, doc } = await setupAdapter();
  stage.select('evt-01');
  stage.setFilters({ category: '会议' });
  assert.equal(gridCanvas.querySelectorAll('.event-block').length, 4);
  const detail = doc.getElementById('eventDetail').textContent;
  assert.ok(detail.includes('晨光产品片'));
  assert.ok(detail.includes('被当前筛选隐藏'));

  await stage.removeSource('src-sched-fixture');
  const historyItems = doc.getElementById('historyList').querySelectorAll('li.history-item');
  assert.ok(historyItems.length >= 2);
  assert.ok(doc.getElementById('sourceBanner').hidden === false);
  assert.ok(stage.history.list().some((e) => e.kind === 'response-archived'));
});

test('failure panel shows the failing node and dismiss clears it', async () => {
  const { stage, doc } = await setupAdapter();
  await stage.injectFailure('resolve-source');
  const panel = doc.getElementById('errorPanel');
  assert.equal(panel.hidden, false);
  assert.equal(doc.getElementById('errorNode').textContent, 'resolve-source');
  doc.getElementById('dismissErrorBtn').dispatch({ type: 'click' });
  assert.equal(doc.getElementById('errorPanel').hidden, true);
});

test('adapter unsubscribes on destroy without throwing', async () => {
  const { adapter, stage } = await setupAdapter();
  adapter.destroy();
  assert.doesNotThrow(() => stage.setDensity('compact'));
});
