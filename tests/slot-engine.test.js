import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildLayout, diffLayout, resolveLayers } from '../web/js/slot-engine.js';

const slots = ['header', 'banner', 'content', 'footer'];
const fallbacks = {
  header: '默认标题',
  banner: '默认横幅',
  content: '暂无内容',
  footer: '默认页脚',
};

test('empty slot shows fallback content', () => {
  const layout = buildLayout(slots, [], fallbacks);
  assert.equal(layout.parts.length, 4);
  assert.ok(layout.parts.every((part) => part.mode === 'fallback'));
  assert.equal(layout.parts[0].text, '默认标题');
});

test('dynamic content replaces fallback and higher layer wins', () => {
  const layers = [
    { layer: 1, content: { header: { text: '低层标题' } } },
    { layer: 2, content: { header: { text: '高层标题' } } },
  ];
  const effective = resolveLayers(slots, layers);
  assert.equal(effective.header.layer, 2);
  assert.equal(effective.header.piece.text, '高层标题');

  const layout = buildLayout(slots, layers, fallbacks);
  assert.equal(layout.parts[0].mode, 'content');
  assert.equal(layout.parts[1].mode, 'fallback');
});

test('empty content in a layer falls through to lower layers', () => {
  const layers = [
    { layer: 2, content: { content: { text: '   ' } } },
    { layer: 1, content: { content: { text: '真实内容' } } },
  ];
  const layout = buildLayout(slots, layers, fallbacks);
  const contentPart = layout.parts.find((part) => part.slotName === 'content');
  assert.equal(contentPart.mode, 'content');
  assert.equal(contentPart.text, '真实内容');
  assert.equal(contentPart.layer, 1);
});

test('missing named slot is reported without blocking rendering', () => {
  const layers = [
    { layer: 1, content: { ghost: { text: '无人接收' }, header: { text: '标题' } } },
  ];
  const layout = buildLayout(slots, layers, fallbacks, ['ghost']);
  assert.deepEqual(layout.missing, [{ slotName: 'ghost', reason: 'missing_named_slot' }]);
  assert.equal(layout.parts.find((p) => p.slotName === 'header').mode, 'content');
  assert.equal(layout.parts.find((p) => p.slotName === 'footer').mode, 'fallback');
});

test('removing content restores fallback', () => {
  const first = buildLayout(slots, [
    { layer: 1, content: { footer: { text: '新页脚' } } },
  ], fallbacks);
  const afterRemoval = buildLayout(slots, [], fallbacks);
  const changes = diffLayout(first.parts, afterRemoval.parts);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].slotName, 'footer');
  assert.equal(changes[0].mode, 'fallback');
});

test('diff only reports changed parts', () => {
  const first = buildLayout(slots, [
    { layer: 1, content: { header: { text: '标题' } } },
  ], fallbacks);
  const second = buildLayout(slots, [
    { layer: 1, content: { header: { text: '标题' }, footer: { text: '页脚' } } },
  ], fallbacks);
  const changes = diffLayout(first.parts, second.parts);
  assert.deepEqual(changes.map((part) => part.slotName), ['footer']);
});
