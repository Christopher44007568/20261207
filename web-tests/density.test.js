import test from 'node:test';
import assert from 'node:assert/strict';

import { DENSITIES, DENSITY_IDS, normalizeDensity, densitySpec, densityCssVars } from '../web/js/density.js';

test('three density presets exist with distinct row height and scale', () => {
  assert.deepEqual(DENSITY_IDS, ['compact', 'standard', 'loose']);
  assert.equal(DENSITIES.compact.label, '紧凑');
  assert.equal(DENSITIES.standard.label, '标准');
  assert.equal(DENSITIES.loose.label, '宽松');
  assert.ok(DENSITIES.compact.rowHeight < DENSITIES.standard.rowHeight);
  assert.ok(DENSITIES.standard.rowHeight < DENSITIES.loose.rowHeight);
  assert.ok(DENSITIES.compact.pxPerHour < DENSITIES.standard.pxPerHour);
  assert.ok(DENSITIES.standard.pxPerHour < DENSITIES.loose.pxPerHour);
  // Tick granularity gets finer as density grows.
  assert.ok(DENSITIES.compact.minorMinutes > DENSITIES.standard.minorMinutes);
  assert.ok(DENSITIES.standard.minorMinutes > DENSITIES.loose.minorMinutes);
});

test('normalizeDensity falls back to standard', () => {
  assert.equal(normalizeDensity('compact'), 'compact');
  assert.equal(normalizeDensity('LOOSE'), 'standard');
  assert.equal(normalizeDensity('nope'), 'standard');
  assert.equal(normalizeDensity(null), 'standard');
  assert.equal(densitySpec('loose').id, 'loose');
});

test('densityCssVars exposes presentation only variables', () => {
  const vars = densityCssVars(DENSITIES.compact);
  assert.equal(vars['--row-height'], '44px');
  assert.equal(vars['--gutter-width'], '128px');
  assert.equal(vars['--block-font-size'], '11px');
  assert.ok(!('__times' in vars));
});
