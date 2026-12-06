import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTheme } from '../js/validate.js';
import { mergeTheme } from '../js/merge.js';
import { buildStylesheet } from '../js/css.js';
import { DEFAULT_THEME } from '../js/schema.js';

test('accepts a theme that only uses exposed parts and custom properties', () => {
  const issues = validateTheme({
    name: 'ok',
    partStyles: {
      'button:hover': { 'background-color': '#123456' },
      'popup-button:focus': { 'border-color': '#abcdef' },
      'popup-panel:hover': { 'background-color': '#ffffff' },
      'input:disabled': { color: '#666666' },
    },
    customProps: { '--accent': '#000000', '--radius': '4px' },
  });
  assert.deepEqual(issues, []);
});

test('rejects unexposed parts, unsupported states, properties and injection', () => {
  const issues = validateTheme({
    name: 'bad',
    partStyles: {
      'inner-secret': { color: '#000000' },
      'shell:hover': { color: '#000000' },
      button: { 'box-shadow': '0 0 10px red' },
      input: { color: 'red; } x{y:z' },
      'button:hover': { 'border-radius': 'huge' },
    },
    customProps: {
      '--unknown': '#111111',
      '--gap': 'nonsense',
    },
  });
  const codes = new Set(issues.map((i) => i.code));
  for (const code of [
    'part_not_exposed',
    'state_not_supported',
    'property_not_allowed',
    'value_invalid',
    'custom_property_not_exposed',
  ]) {
    assert.ok(codes.has(code), `expected code ${code} in ${JSON.stringify(issues)}`);
  }
});

test('hover, focus and disabled states are validated separately', () => {
  for (const state of ['hover', 'focus', 'disabled']) {
    const key = `button:${state}`;
    assert.equal(
      validateTheme({ name: 's', partStyles: { [key]: { color: '#333333' } } }).length,
      0,
      `${key} should be valid`,
    );
  }
  assert.ok(
    validateTheme({ name: 's', partStyles: { 'input-label:focus': { color: '#333333' } } }).length > 0,
    'input-label does not support focus',
  );
});

test('merge falls back to component defaults for untouched declarations', () => {
  const merged = mergeTheme({ name: 'partial', customProps: { '--accent': '#abcdef' } });
  assert.equal(merged.customProps['--accent'], '#abcdef');
  assert.equal(merged.customProps['--surface'], DEFAULT_THEME.customProps['--surface']);
  assert.equal(merged.partStyles.button.color, '#ffffff');
});

test('generated CSS only uses :root and demo-app::part selectors', () => {
  const css = buildStylesheet(
    mergeTheme({ name: 's', partStyles: { 'popup-button:disabled': { color: '#0a0a0a' } } }),
  );
  assert.match(css, /:root \{/);
  assert.match(css, /demo-app::part\(popup-button\):disabled/);
  for (const forbidden of ['::slotted', '>>>', ':host', ' * {']) {
    assert.ok(!css.includes(forbidden), `CSS must not contain ${forbidden}`);
  }
});
