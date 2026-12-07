import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildLayout } from '../web/js/slot-engine.js';
import {
  adoptDeclarativeTemplate,
  applyPlan,
  buildShadowRoot,
} from '../web/js/shadow-slot.js';
import { createFakeAdapter, createFakeDocument, FakeElement } from './fake-dom.js';

const slots = ['header', 'content'];
const fallbacks = { header: '默认标题', content: '暂无内容' };

function layoutWith(layers, unknown = []) {
  return buildLayout(slots, layers, fallbacks, unknown);
}

test('applyPlan inserts content nodes and removes them back to fallback', () => {
  const doc = createFakeDocument();
  const adapter = createFakeAdapter(doc);
  const host = doc.createElement('slot-host');

  const withContent = layoutWith([
    { layer: 1, content: { header: { text: '动态标题' } } },
  ]);
  const parts = applyPlan(adapter, host, [], withContent);
  assert.equal(host.childNodes.length, 1);
  assert.equal(host.childNodes[0].getAttribute('slot'), 'header');
  assert.equal(host.childNodes[0].textContent, '动态标题');

  const backToFallback = layoutWith([]);
  applyPlan(adapter, host, parts, backToFallback);
  assert.equal(host.childNodes.length, 0);
});

test('updates keep focus and text selection on the focused slot node', () => {
  const doc = createFakeDocument();
  const adapter = createFakeAdapter(doc);
  const host = doc.createElement('slot-host');

  const first = layoutWith([
    { layer: 1, content: { content: { text: '可编辑文本' } } },
  ]);
  let parts = applyPlan(adapter, host, [], first);
  const node = host.childNodes[0];
  node.selectionStart = 2;
  node.selectionEnd = 4;
  node.focus();

  const updated = layoutWith([
    { layer: 1, content: { content: { text: '可编辑文本已更新' } } },
  ]);
  parts = applyPlan(adapter, host, parts, updated);

  assert.equal(doc.activeElement, host.childNodes[0]);
  assert.equal(doc.activeElement.textContent, '可编辑文本已更新');
  assert.equal(doc.activeElement.selectionStart, 2);
  assert.equal(doc.activeElement.selectionEnd, 4);
});

test('focus on one slot is untouched when another slot updates', () => {
  const doc = createFakeDocument();
  const adapter = createFakeAdapter(doc);
  const host = doc.createElement('slot-host');

  const first = layoutWith([
    { layer: 1, content: { header: { text: '标题' }, content: { text: '正文' } } },
  ]);
  let parts = applyPlan(adapter, host, [], first);
  const headerNode = host.childNodes.find((n) => n.getAttribute('slot') === 'header');
  headerNode.focus();

  const updated = layoutWith([
    { layer: 1, content: { header: { text: '标题' }, content: { text: '正文变长了' } } },
  ]);
  parts = applyPlan(adapter, host, parts, updated);

  assert.equal(doc.activeElement, headerNode);
  const contentNode = host.childNodes.find((n) => n.getAttribute('slot') === 'content');
  assert.equal(contentNode.textContent, '正文变长了');
});

test('script mode and declarative fallback build equivalent shadow trees', () => {
  const doc = createFakeDocument();
  const adapter = createFakeAdapter(doc);

  const scriptHost = doc.createElement('slot-host');
  const scriptRoot = adapter.attachShadow(scriptHost);
  buildShadowRoot(adapter, scriptRoot, slots, fallbacks);

  const declarativeHost = doc.createElement('slot-host');
  const template = doc.createElement('template');
  template.setAttribute('shadowrootmode', 'open');
  declarativeHost.appendChild(template);
  const adoptedRoot = adoptDeclarativeTemplate(adapter, declarativeHost, slots, fallbacks);

  const summarize = (root) => root.childNodes
    .filter((node) => node instanceof FakeElement)
    .map((node) => ({
      tag: node.tagName,
      part: node.getAttribute('data-slot-part'),
      mode: node.getAttribute('data-mode'),
      hasSlot: !!node.childNodes.find((child) => child instanceof FakeElement && child.tagName === 'SLOT'),
    }));

  assert.deepEqual(summarize(adoptedRoot), summarize(scriptRoot));
  assert.equal(declarativeHost.querySelector('template[shadowrootmode]'), null);

  // Both roots contain real named slots with fallback text nodes.
  const slotWrappers = scriptRoot.childNodes.filter(
    (node) => node instanceof FakeElement && node.getAttribute('data-slot-part'),
  );
  assert.equal(slotWrappers.length, 2);
});

test('fallback text lives in shadow slot while light content slots in', () => {
  const doc = createFakeDocument();
  const adapter = createFakeAdapter(doc);
  const host = doc.createElement('slot-host');
  const root = adapter.attachShadow(host);
  buildShadowRoot(adapter, root, slots, fallbacks);

  const slot = root.querySelector('slot[name="header"]');
  assert.equal(slot.getAttribute('name'), 'header');
  assert.equal(slot.childNodes[0].textContent, '默认标题');

  applyPlan(adapter, host, [], layoutWith([
    { layer: 1, content: { header: { text: '新标题' } } },
  ]));
  assert.equal(host.childNodes[0].getAttribute('slot'), 'header');
});
