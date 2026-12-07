import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stableStringify, fnv1a, compareVersions } from '../src/core/canonical.js';

test('stableStringify 对对象键顺序不敏感', () => {
  assert.equal(
    stableStringify({ a: 1, b: [1, 2], c: { x: 'y' } }),
    stableStringify({ c: { x: 'y' }, b: [1, 2], a: 1 }),
  );
});

test('stableStringify 区分不同输入', () => {
  assert.notEqual(stableStringify({ a: 1 }), stableStringify({ a: 2 }));
  assert.notEqual(stableStringify([1, 2]), stableStringify([2, 1]));
  assert.equal(stableStringify(null), 'null');
  assert.equal(stableStringify(undefined), 'undefined');
});

test('fnv1a 稳定且为 8 位十六进制', () => {
  const h = fnv1a('abc');
  assert.match(h, /^[0-9a-f]{8}$/);
  assert.equal(fnv1a('abc'), h);
  assert.notEqual(fnv1a('abd'), h);
});

test('compareVersions 语义化比较', () => {
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(compareVersions('1.2.3', '1.2.4'), -1);
  assert.equal(compareVersions('2.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.2', '1.2.0'), 0);
});
