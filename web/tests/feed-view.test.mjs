import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire('/tmp/uitest/node_modules/');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><body><ul id="list"></ul><div id="status"></div></body>', {
  url: 'http://localhost/',
});
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: window.navigator });

const { FeedView } = await import('../js/feed-view.js');
const { FeedStore, ApiError } = await import('../js/api/client.js');

function makeView(store) {
  const logger = { log() {}, logActionResult() {} };
  const menu = { openFor() {}, openAt() {} };
  return new FeedView({
    listEl: window.document.getElementById('list'),
    statusEl: window.document.getElementById('status'),
    store,
    client: {},
    logger,
    menu,
    options: { onRetry() {}, requestConfig: () => ({ latencyMs: 0 }), owner: () => 'child' },
  });
}

test('error state renders retry panel instead of an empty list', () => {
  const store = new FeedStore({});
  const view = makeView(store);
  view.render({ status: 'error', items: [], error: new ApiError('503', 'simulated timeout') });

  const cards = window.document.querySelectorAll('.feed-card');
  assert.equal(cards.length, 0);
  const panel = window.document.querySelector('.state-panel.error');
  assert.ok(panel, 'error panel must be present');
  assert.match(panel.textContent, /simulated timeout/);
  assert.ok(panel.querySelector('button.retry'));
});

test('empty state is distinct from the error state', () => {
  const store = new FeedStore({});
  const view = makeView(store);
  view.render({ status: 'empty', items: [], error: null });
  assert.equal(window.document.querySelectorAll('.feed-card').length, 0);
  assert.equal(window.document.querySelector('.state-panel.error'), null);
  assert.match(window.document.getElementById('status').textContent, /空态/);
});

test('ready state renders one actionable card per item', () => {
  const store = new FeedStore({});
  const view = makeView(store);
  const items = [
    { id: 'a', title: 'A', order: 0, updatedAt: 'now' },
    { id: 'b', title: 'B', order: 1, updatedAt: 'now' },
  ];
  view.render({ status: 'ready', items, error: null, meta: { source: 'go-sample-api', owner: 'child' } });
  const cards = window.document.querySelectorAll('.feed-card');
  assert.equal(cards.length, 2);
  assert.equal(cards[0].getAttribute('role'), 'button');
  assert.equal(cards[0].tabIndex, 0);
});

test('late result with a foreign owner is rejected before touching content', async () => {
  const client = {
    markItem: async () => ({ ok: true, owner: 'parent', item: { id: 'x', title: 'late' } }),
  };
  const store = new FeedStore(client);
  store.view = { status: 'ready', items: [{ id: 'x', title: 'original' }], error: null };

  const session = { id: store.activeSessionId ?? 's1', owner: 'child', active: true };
  store.activeSessionId = session.id;
  let applied = false;
  const result = await store.runAction(
    session,
    () => client.markItem(),
    () => { applied = true; },
  );

  assert.equal(result.applied, false);
  assert.equal(result.reason, 'owner-mismatch-or-superseded');
  assert.equal(applied, false);
  assert.equal(store.view.items[0].title, 'original');
});

test('matching owner applies the result and updates the item', async () => {
  const client = {
    markItem: async () => ({ ok: true, owner: 'child', item: { id: 'x', title: 'updated', order: 0, updatedAt: 't2' } }),
  };
  const store = new FeedStore(client);
  store.view = { status: 'ready', items: [{ id: 'x', title: 'original', order: 0, updatedAt: 't1' }], error: null };
  const session = { id: 's2', owner: 'child', active: true };
  store.activeSessionId = 's2';

  const result = await store.runAction(
    session,
    () => client.markItem(),
    (payload) => store.patchItem(payload.item),
  );
  assert.equal(result.applied, true);
  assert.equal(store.view.items[0].title, 'updated');
});
