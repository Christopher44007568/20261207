import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WINDOW_START_MS, WINDOW_END_MS, layoutGrid, filterEvents, buildTicks,
  xAtMinutes, timeAtX, AnchorBook, scrollForAnchor, clampScrollLeft,
  revealEventScroll, toMs,
} from '../web/js/grid-core.js';
import { densitySpec } from '../web/js/density.js';
import { EVENTS, RESOURCES } from './helpers/fixtures.js';

const blockById = (layout, id) => layout.blocks.find((b) => b.eventId === id);

test('time mapping is linear and invertible within a density', () => {
  const spec = densitySpec('standard');
  const x = xAtMinutes(spec, 60);
  assert.equal(x, 76);
  const back = timeAtX(spec, x);
  assert.equal(back, WINDOW_START_MS + 3600_000);
  assert.equal(toMs(EVENTS[1].startAt), Date.parse('2026-12-07T09:00:00+08:00'));
});

test('ticks follow the density scale and label fixed clock times', () => {
  const compact = buildTicks(densitySpec('compact'));
  const loose = buildTicks(densitySpec('loose'));
  assert.equal(compact[0].label, '08:00');
  assert.equal(compact[1].label, '09:00'); // minor 60
  assert.equal(compact.every((t) => t.major === (t.minutes % 120 === 0)), true);
  assert.equal(loose[1].label, '08:15');
  assert.ok(loose.length > compact.length);
  assert.equal(loose.at(-1).label, '20:00');
});

test('density changes geometry but never event times', () => {
  const snapshots = {};
  for (const density of ['compact', 'standard', 'loose']) {
    const layout = layoutGrid(EVENTS, RESOURCES, density, {});
    const evt01 = EVENTS.find((e) => e.id === 'evt-01');
    const block = blockById(layout, 'evt-01');
    const hours = (toMs(evt01.endAt) - toMs(evt01.startAt)) / 3600_000;
    assert.ok(Math.abs(block.width - hours * densitySpec(density).pxPerHour) < 0.06);
    assert.equal(block.left, 0); // evt-01 starts at window start 08:00
    assert.equal(block.startMs, toMs(evt01.startAt));
    assert.equal(block.endMs, toMs(evt01.endAt));
    snapshots[density] = layout.blocks.map((b) => [b.eventId, b.startMs, b.endMs]);
  }
  assert.deepEqual(snapshots.compact, snapshots.standard);
  assert.deepEqual(snapshots.standard, snapshots.loose);
  const compactWidth = blockById(layoutGrid(EVENTS, RESOURCES, 'compact', {}), 'evt-12').width;
  const looseWidth = blockById(layoutGrid(EVENTS, RESOURCES, 'loose', {}), 'evt-12').width;
  assert.ok(compactWidth < looseWidth);
});

test('overlapping events get stable lanes keyed by stable id', () => {
  const standard = layoutGrid(EVENTS, RESOURCES, 'standard', {});
  const e1 = blockById(standard, 'evt-01');
  const e2 = blockById(standard, 'evt-02');
  const e3 = blockById(standard, 'evt-03');
  assert.deepEqual([e1.lane, e1.laneCount], [0, 2]);
  assert.deepEqual([e2.lane, e2.laneCount], [1, 2]);
  assert.deepEqual([e3.lane, e3.laneCount], [0, 2]);
  for (const density of ['compact', 'loose']) {
    const other = layoutGrid(EVENTS, RESOURCES, density, {});
    for (const id of ['evt-01', 'evt-02', 'evt-03', 'evt-04', 'evt-08', 'evt-11', 'evt-14']) {
      const a = blockById(standard, id);
      const b = blockById(other, id);
      assert.equal(b.lane, a.lane, `${id} lane stable across ${density}`);
      assert.equal(b.laneCount, a.laneCount, `${id} laneCount stable across ${density}`);
    }
  }
  // Repeated layout is deterministic including block order.
  const again = layoutGrid(EVENTS, RESOURCES, 'standard', {});
  assert.deepEqual(again.blocks, standard.blocks);
});

test('touching intervals reuse the same lane (half-open overlap)', () => {
  const events = [
    { id: 'a', resourceId: 'r1', startAt: '2026-12-07T09:00:00+08:00', endAt: '2026-12-07T10:00:00+08:00' },
    { id: 'b', resourceId: 'r1', startAt: '2026-12-07T10:00:00+08:00', endAt: '2026-12-07T11:00:00+08:00' },
  ];
  const layout = layoutGrid(events, [{ id: 'r1', name: 'R1' }], 'standard', {});
  assert.equal(blockById(layout, 'a').lane, 0);
  assert.equal(blockById(layout, 'b').lane, 0);
  assert.equal(blockById(layout, 'b').laneCount, 1);
});

test('filters narrow blocks but never alter times', () => {
  const shooting = filterEvents(EVENTS, { category: '拍摄' });
  assert.equal(shooting.length, 5);
  const layout = layoutGrid(EVENTS, RESOURCES, 'standard', { category: '会议' });
  assert.equal(layout.blocks.length, 4);
  assert.ok(layout.blocks.every((b) => b.resourceId === 'res-meeting-1'));
  const query = layoutGrid(EVENTS, RESOURCES, 'standard', { query: '混音' });
  assert.equal(query.blocks.length, 1);
  assert.equal(query.blocks[0].eventId, 'evt-12');
});

test('AnchorBook preserves time anchor across first density switch and exact pixels on return', () => {
  const book = new AnchorBook();
  const standard = densitySpec('standard');
  const compact = densitySpec('compact');
  const loose = densitySpec('loose');
  const viewport = { clientWidth: 560, clientHeight: 240 };

  // User scrolled standard to show 10:00 at the time-viewport left edge.
  const scrollAt10 = (120 / 60) * standard.pxPerHour; // 152
  book.recordScroll('standard', standard, { scrollLeft: scrollAt10, scrollTop: 120 });

  const toCompact = book.resolveSwitch('standard', 'compact', standard, compact,
    { scrollLeft: scrollAt10, scrollTop: 120 }, viewport);
  assert.equal(toCompact.restored, false);
  // Same logical time (10:00) maps through the compact scale.
  assert.ok(Math.abs(toCompact.scrollLeft - (120 / 60) * compact.pxPerHour) < 0.01);
  // Compact entry is now remembered with the applied scroll.
  book.recordScroll('compact', compact, toCompact);

  // Move to loose (no memory) derives from the shared anchor.
  const toLoose = book.resolveSwitch('compact', 'loose', compact, loose, toCompact, viewport);
  assert.ok(Math.abs(toLoose.scrollLeft - (120 / 60) * loose.pxPerHour) < 0.01);
  book.recordScroll('loose', loose, toLoose);

  // Return to compact: exact per-density pixels restored.
  const backCompact = book.resolveSwitch('loose', 'compact', loose, compact, toLoose, viewport);
  assert.equal(backCompact.restored, true);
  assert.deepEqual({ scrollLeft: backCompact.scrollLeft, scrollTop: backCompact.scrollTop },
    { scrollLeft: toCompact.scrollLeft, scrollTop: toCompact.scrollTop });

  // Return to standard: the original scroll anchor is restored exactly.
  const backStandard = book.resolveSwitch('compact', 'standard', compact, standard, backCompact, viewport);
  assert.equal(backStandard.restored, true);
  assert.equal(backStandard.scrollLeft, scrollAt10);
  assert.equal(backStandard.scrollTop, 120);
});

test('scroll helpers clamp to the measurable range', () => {
  const layout = layoutGrid(EVENTS, RESOURCES, 'standard', {});
  assert.equal(clampScrollLeft(-50, layout, 1000), 0);
  const max = layout.timeWidth - (1000 - layout.spec.gutterWidth);
  assert.equal(clampScrollLeft(99999, layout, 1000), Math.max(0, max));
  const target = scrollForAnchor(densitySpec('loose'), WINDOW_START_MS + 2 * 3600_000, 1000);
  assert.ok(target > 0);
});

test('revealEventScroll centers an event in the time viewport', () => {
  const spec = densitySpec('standard');
  const target = revealEventScroll(EVENTS.find((e) => e.id === 'evt-12'), spec, 700);
  const layout = layoutGrid(EVENTS, RESOURCES, 'standard', {});
  assert.equal(clampScrollLeft(target, layout, 700), target);
});
