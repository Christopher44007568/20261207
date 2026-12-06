import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BREAKPOINTS,
  applyPreset,
  createDefaultLayout,
  fits,
  focusTargetFor,
  layoutExtent,
  normalizeLayout,
  profileKey,
  rememberFocus,
  rememberScroll,
  resizePair,
  restoreScroll,
  setCollapsed,
} from '../../web/js/layout-core.js';
import { LayoutRepository, MemoryStorage } from '../../web/js/layout-repository.js';

const desktop = { device: 'desktop', taskMode: 'authoring', breakpoint: 'wide' };
const compact = { ...desktop, breakpoint: 'compact' };
const medium = { ...desktop, breakpoint: 'medium' };

test('layout profile key includes device, task mode and breakpoint', () => {
  assert.equal(profileKey(desktop), 'desktop/authoring/wide');
  assert.equal(profileKey({ ...desktop, taskMode: 'review' }), 'desktop/review/wide');
  assert.equal(profileKey(compact), 'desktop/authoring/compact');
  assert.throws(() => profileKey({ ...desktop, breakpoint: 'giant' }), /breakpoint/);
});

test('saving one breakpoint never overwrites another breakpoint', () => {
  const repo = new LayoutRepository(new MemoryStorage());
  const compactLayout = applyPreset(createDefaultLayout(), 'inspect');
  const mediumLayout = applyPreset(createDefaultLayout(), 'canvas');

  repo.save(compact, compactLayout);
  repo.save(medium, mediumLayout);
  const compactAgain = repo.save(compact, resizePair(compactLayout, 'canvas', 'inspector', 120));
  const loadedCompact = repo.load(compact).layout;
  const loadedMedium = repo.load(medium).layout;

  assert.equal(loadedCompact.panels.canvas.size, compactAgain.panels.canvas.size);
  assert.equal(loadedCompact.preset, 'inspect');
  assert.equal(loadedMedium.preset, 'canvas');
  assert.equal(loadedMedium.panels.canvas.size, 760);
});

test('resize keeps the pair total and does not mutate the prior layout', () => {
  const layout = createDefaultLayout();
  const before = layout.panels.canvas.size + layout.panels.inspector.size;
  const next = resizePair(layout, 'canvas', 'inspector', 75);
  assert.equal(next.panels.canvas.size + next.panels.inspector.size, before);
  assert.equal(next.panels.canvas.size, layout.panels.canvas.size + 75);
  assert.equal(layout.panels.canvas.size, 620);
  assert.equal(resizePair(layout, 'canvas', 'inspector', 9999).panels.inspector.size, 140);
});

test('collapse keeps hidden size and scroll, and focuses the panel heading', () => {
  let layout = rememberScroll(createDefaultLayout(), 'canvas', 880);
  layout = rememberFocus(layout, 'canvas', 'canvas-note');
  const collapsed = setCollapsed(layout, 'canvas', true);

  assert.equal(collapsed.panels.canvas.collapsed, true);
  assert.equal(collapsed.panels.canvas.size, 620);
  assert.equal(collapsed.panels.canvas.scroll, 880);
  assert.equal(focusTargetFor(collapsed), 'canvas-heading');

  const expanded = setCollapsed(collapsed, 'canvas', false);
  assert.equal(expanded.panels.canvas.size, 620);
  assert.equal(restoreScroll(expanded, 'canvas', 300), 300);
  assert.equal(focusTargetFor(expanded), 'canvas-heading');
});

test('reload restores the original panel scroll and focus target', () => {
  const repo = new LayoutRepository(new MemoryStorage());
  const layout = rememberFocus(
    rememberScroll(createDefaultLayout(), 'inspector', 440),
    'inspector',
    'inspector-scroll',
  );
  repo.save(desktop, layout);
  const reloaded = repo.load(desktop).layout;
  assert.equal(reloaded.panels.inspector.scroll, 440);
  assert.equal(focusTargetFor(reloaded), 'inspector-scroll');
  assert.equal(reloaded.activePanel, 'inspector');
  assert.equal(restoreScroll(reloaded, 'inspector', 300), 300);
});

test('filter updates preserve the remembered spatial layout', () => {
  const repo = new LayoutRepository(new MemoryStorage());
  const layout = resizePair(rememberScroll(createDefaultLayout('pending'), 'outline', 320),
    'canvas', 'inspector', 160);
  layout.filter = 'pending';
  repo.save(desktop, layout);
  const loaded = repo.load(desktop, 'errors').layout;
  assert.equal(loaded.panels.canvas.size, layout.panels.canvas.size);
  assert.equal(loaded.panels.inspector.size, layout.panels.inspector.size);
  assert.equal(loaded.panels.outline.scroll, 320);
  assert.equal(loaded.filter, 'pending');
});

test('compact layouts that cannot fit report overflow instead of overlap', () => {
  const layout = normalizeLayout(createDefaultLayout());
  assert.ok(layoutExtent(layout) > 1000);
  assert.equal(fits(layout, { width: 1800 }), true);
  assert.equal(fits(layout, { width: 600 }), false);
  assert.equal(fits(layout, { height: 900 }, 'vertical'), false);
});

test('corrupt persisted layout falls back safely', () => {
  const storage = new MemoryStorage({
    [`multi-panel-workspace.v1:${profileKey(desktop)}`]: '{broken',
  });
  const repo = new LayoutRepository(storage);
  const result = repo.load(desktop);
  assert.equal(result.saved, false);
  assert.equal(result.corrupt, true);
  assert.equal(result.layout.panels.canvas.size, 620);
});

test('all declared breakpoints are independently addressable', () => {
  const repo = new LayoutRepository(new MemoryStorage());
  for (const [index, breakpoint] of BREAKPOINTS.entries()) {
    const scope = { ...desktop, breakpoint };
    repo.save(scope, rememberScroll(createDefaultLayout(), 'activity', index * 100));
  }
  for (const [index, breakpoint] of BREAKPOINTS.entries()) {
    const layout = repo.load({ ...desktop, breakpoint }).layout;
    assert.equal(layout.panels.activity.scroll, index * 100);
  }
});
