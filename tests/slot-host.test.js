import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SlotHost } from '../web/js/slot-host.js';
import { createFakeAdapter, createFakeDocument } from './fake-dom.js';

// Minimal harness standing in for the browser custom-element lifecycle.
function createHost({ mode = 'script' } = {}) {
  const doc = createFakeDocument();
  const host = doc.createElement('slot-host');
  const proto = SlotHost.prototype;
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name !== 'constructor' && typeof proto[name] === 'function') {
      host[name] = proto[name];
    }
  }
  host.setAttribute('data-slots', 'header,content');
  host.setAttribute('data-mode', mode);
  host.adapter = createFakeAdapter(doc);
  host.layers = [];
  host.fallbacks = {};
  host.declaredSlots = [];
  host.prevParts = [];
  host.renderCount = 0;
  host.shadowReady = false;
  host.dataset = {
    slots: host.getAttribute('data-slots'),
    mode: host.getAttribute('data-mode'),
  };
  host.isConnected = true;
  host.connectedCallback();
  return host;
}

test('renders fallback for every declared slot on connect', () => {
  const host = createHost();
  assert.equal(host.shadowReady, true);
  const wrappers = host.shadowRoot.childNodes.filter(
    (node) => node.getAttribute && node.getAttribute('data-slot-part'),
  );
  assert.equal(wrappers.length, 2);
  assert.equal(host.renderCount, 1);
});

test('setLayers swaps fallback for content and back without losing mode', () => {
  const host = createHost();
  host.setLayers([
    { layer: 1, content: { header: { text: '动态标题' } } },
  ]);
  assert.equal(host.childNodes.length, 1);
  assert.equal(host.childNodes[0].textContent, '动态标题');

  host.setLayers([]);
  assert.equal(host.childNodes.length, 0);
});

test('missing named slots surface in event detail but never block render', () => {
  const host = createHost();
  const events = [];
  host.addEventListener('slot-rendered', (event) => events.push(event.detail));
  host.setLayers([
    { layer: 1, content: { ghost: { text: 'x' }, content: { text: '正文' } } },
  ]);
  const last = events[events.length - 1];
  assert.deepEqual(last.missing, [{ slotName: 'ghost', reason: 'missing_named_slot' }]);
  assert.equal(host.childNodes.length, 1);
});

test('switching between declarative and script mode renders content once each', () => {
  const host = createHost({ mode: 'script' });
  const before = host.renderCount;
  host.setMode('declarative');
  host.attributeChangedCallback('mode', 'script', 'declarative');
  assert.equal(host.renderCount, before + 1);

  // The already-attached shadow root is reused; no second root is created.
  const root = host.shadowRoot;
  host.setMode('script');
  host.attributeChangedCallback('mode', 'declarative', 'script');
  assert.equal(host.shadowRoot, root);
  assert.equal(host.renderCount, before + 2);
});

test('declarative mode without browser support falls back to script shadow root', () => {
  const host = createHost({ mode: 'declarative' });
  assert.ok(host.shadowRoot);
  const wrappers = host.shadowRoot.childNodes.filter(
    (node) => node.getAttribute && node.getAttribute('data-slot-part'),
  );
  assert.equal(wrappers.length, 2);
});

test('native DSD shadow root is reused and never built twice', () => {
  const doc = createFakeDocument();
  const host = doc.createElement('slot-host');
  const proto = SlotHost.prototype;
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name !== 'constructor' && typeof proto[name] === 'function') {
      host[name] = proto[name];
    }
  }
  host.setAttribute('data-slots', 'header,content');
  host.setAttribute('data-mode', 'declarative');
  // Simulate the browser having already parsed a DSD <template>.
  const nativeRoot = host.attachShadow();
  const nativeSlot = doc.createElement('slot');
  nativeSlot.setAttribute('name', 'header');
  nativeRoot.appendChild(nativeSlot);
  host.dsdSupported = true;
  host.adapter = createFakeAdapter(doc);
  host.layers = [];
  host.fallbacks = { header: '默认标题', content: '暂无内容' };
  host.declaredSlots = ['header', 'content'];
  host.prevParts = [];
  host.renderCount = 0;
  host.shadowReady = false;
  host.dataset = { slots: 'header,content', mode: 'declarative' };
  host.isConnected = true;

  host.connectedCallback();
  assert.equal(host.shadowRoot, nativeRoot);
  assert.equal(nativeRoot.childNodes.length, 1, 'native DSD tree must not be rebuilt');
  assert.equal(host.renderCount, 1);

  host.setLayers([{ layer: 1, content: { header: { text: '动态标题' } } }]);
  assert.equal(host.childNodes[0].getAttribute('slot'), 'header');
  assert.equal(nativeRoot.childNodes.length, 1);
});

test('slot-action events stay retargeted at the host boundary', () => {
  const host = createHost();
  let detail = null;
  host.addEventListener('slot-action', (event) => {
    detail = event.detail;
  });
  const inner = host.adapter.createElement('div');
  inner.setAttribute('slot', 'header');
  host.appendChild(inner);
  inner.dispatchEvent({ type: 'click', target: inner, bubbles: true });
  assert.deepEqual(detail, { slotName: 'header' });
});
