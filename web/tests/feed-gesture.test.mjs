import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire('/tmp/uitest/node_modules/');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><body><ul id="list"></ul><div id="status"></div><div id="menu" hidden></div></body>', {
  url: 'http://localhost/',
});
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: window.navigator });

let pointTarget = null;
window.document.elementFromPoint = () => pointTarget;

const { FeedView } = await import('../js/feed-view.js');
const { FeedStore } = await import('../js/api/client.js');
const { ContextMenu } = await import('../js/context-menu.js');

function pointerEvent(type, init = {}) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    pointerId: 3,
    pointerType: init.pointerType ?? 'touch',
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  }, init);
  return event;
}

function setup() {
  window.document.getElementById('list').innerHTML = '';
  const client = {
    reorderItem: async () => ({ ok: true, owner: 'child' }),
    markItem: async () => ({ ok: true, owner: 'child' }),
  };
  const store = new FeedStore(client);
  store.view = {
    status: 'ready',
    items: [
      { id: 'a', title: 'A', order: 0, updatedAt: 't' },
      { id: 'b', title: 'B', order: 1, updatedAt: 't' },
      { id: 'c', title: 'C', order: 2, updatedAt: 't' },
    ],
    error: null,
    meta: { owner: 'child' },
  };
  const logger = { log() {}, logActionResult() {} };
  const menu = new ContextMenu(window.document.getElementById('menu'), { onAction() {} });
  const view = new FeedView({
    listEl: window.document.getElementById('list'),
    statusEl: window.document.getElementById('status'),
    store,
    client,
    logger,
    menu,
    options: { onRetry() {}, requestConfig: () => ({ latencyMs: 0 }), owner: () => 'child' },
  });
  view.render(store.view);
  store.subscribe((nextView) => view.render(nextView));
  window.document.querySelectorAll('.feed-card').forEach((card) => {
    const held = new Set();
    card.setPointerCapture = (id) => held.add(id);
    card.hasPointerCapture = (id) => held.has(id);
    card.releasePointerCapture = (id) => held.delete(id);
  });
  view.engines.forEach((engine) => { engine.longPressMs = 30; });
  return { view, store };
}

test('touch long-press then drag reorders items via drop target', async () => {
  const { view, store } = setup();
  const cards = () => window.document.querySelectorAll('.feed-card');
  const first = cards()[0];
  const third = cards()[2];

  first.dispatchEvent(pointerEvent('pointerdown'));
  // Touch only becomes a drag after long press upgrades the state.
  assert.equal(first.classList.contains('is-pending'), true);
  await new Promise((resolve) => globalThis.setTimeout(resolve, 60));
  assert.equal(first.classList.contains('is-longpress'), true);
  first.dispatchEvent(pointerEvent('pointermove', { clientX: 4, clientY: 30 }));
  assert.equal(first.classList.contains('is-dragging'), true);

  pointTarget = third;
  first.dispatchEvent(pointerEvent('pointerup', { clientX: 4, clientY: 120 }));

  const ids = [...cards()].map((card) => card.dataset.id);
  assert.deepEqual(ids, ['b', 'c', 'a']);
  assert.equal(store.view.items[2].id, 'a');
  view.destroy();
});

test('drag released over empty space leaves order unchanged', () => {
  const { view } = setup();
  const cards = () => window.document.querySelectorAll('.feed-card');
  const first = cards()[0];
  first.dispatchEvent(pointerEvent('pointerdown'));
  first.dispatchEvent(pointerEvent('pointermove', { clientX: 4, clientY: 30 }));
  pointTarget = null;
  first.dispatchEvent(pointerEvent('pointerup', { clientX: 4, clientY: 200 }));
  const ids = [...cards()].map((card) => card.dataset.id);
  assert.deepEqual(ids, ['a', 'b', 'c']);
  view.destroy();
});

test('keyboard Alt+ArrowDown moves the focused card down', () => {
  const { view } = setup();
  const first = window.document.querySelectorAll('.feed-card')[0];
  first.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true,
  }));
  const ids = [...window.document.querySelectorAll('.feed-card')].map((card) => card.dataset.id);
  assert.deepEqual(ids, ['b', 'a', 'c']);
  view.destroy();
});

test('keyboard Enter triggers the same open action as a tap', () => {
  const { view } = setup();
  const first = window.document.querySelectorAll('.feed-card')[0];
  let opened = null;
  view.openItem = (item) => { opened = item.id; };
  first.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, cancelable: true,
  }));
  assert.equal(opened, 'a');
  view.destroy();
});
