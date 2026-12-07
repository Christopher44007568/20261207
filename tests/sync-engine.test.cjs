const test = require('node:test');
const assert = require('node:assert/strict');

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
}

async function settle(ms = 20) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function freshEngine(t, { mode, storage } = {}) {
  const { SyncEngine, SyncMode } = await import('../web/js/sync-engine.js');
  const name = t.channelName ?? (t.channelName = `test-${Date.now()}-${Math.random()}`);
  const engine = new SyncEngine({ channelName: name, storage });
  if (mode) engine.setMode(mode);
  t.after(() => engine.close());
  await settle();
  return { engine, SyncMode };
}

test('full mode synchronizes selection and count across engines', async (t) => {
  const a = await freshEngine(t);
  const b = await freshEngine(t);

  a.engine.toggleOption('channel', 'feed');
  a.engine.toggleOption('channel', 'search');
  await settle();

  const fieldB = b.engine.getField('channel');
  assert.deepEqual(fieldB.selection, ['feed', 'search']);
  assert.equal(fieldB.count, 2);
  assert.equal(fieldB.version, 2);
  assert.equal(fieldB.origin, a.engine.tabId);
});

test('count mode updates only the count and preserves local selection', async (t) => {
  const a = await freshEngine(t);
  const b = await freshEngine(t, { mode: 'count' });

  b.engine.commitLocal('channel', { selection: ['local-only'], count: 1 });
  a.engine.commitLocal('channel', { selection: ['feed', 'video'], count: 2 });
  await settle();

  const fieldB = b.engine.getField('channel');
  assert.deepEqual(fieldB.selection, ['local-only']);
  assert.equal(fieldB.count, 2);
});

test('isolated mode never applies remote state but keeps history', async (t) => {
  const a = await freshEngine(t);
  const b = await freshEngine(t, { mode: 'isolated' });

  a.engine.toggleOption('channel', 'feed');
  await settle();

  assert.equal(b.engine.getField('channel'), null);
  assert.ok(b.engine.history.some((entry) => entry.type === 'state'));
  assert.ok(b.engine.history.some((entry) => entry.outcome === 'ignored-isolated'));
});

test('stale messages only enter history and never overwrite newer state', async (t) => {
  const a = await freshEngine(t);
  const b = await freshEngine(t);
  const c = await freshEngine(t, { mode: 'isolated' });

  a.engine.commitLocal('channel', { selection: ['x'], count: 1 });
  await settle();
  b.engine.commitLocal('channel', { selection: ['y'], count: 1 });
  await settle();

  // The third tab re-broadcasts its stale version-1 snapshot directly.
  c.engine.channel.postMessage({
    type: 'state',
    source: c.engine.tabId,
    sentAt: Date.now(),
    field: {
      id: 'channel', selection: ['x'], count: 1, version: 1,
      origin: c.engine.tabId, confirmed: false,
    },
  });
  await settle();

  const current = b.engine.getField('channel');
  assert.equal(current.version, 2);
  assert.deepEqual(current.selection, ['y']);
  assert.ok(b.engine.history.some((entry) => entry.outcome === 'stale-history-only'));
});

test('repeated operations on the same field converge by version', async (t) => {
  const { engine, SyncMode } = await freshEngine(t);
  engine.toggleOption('channel', 'a');
  engine.toggleOption('channel', 'b');
  engine.toggleOption('channel', 'c');
  assert.equal(engine.getField('channel').version, 3);
  assert.equal(engine.getField('channel').count, 3);
  engine.toggleOption('channel', 'b');
  assert.equal(engine.getField('channel').version, 4);
  assert.deepEqual(engine.getField('channel').selection, ['a', 'c']);
});

test('final result is retained in storage after the source engine closes', async (t) => {
  const storage = memoryStorage();
  const engine = new (await import('../web/js/sync-engine.js')).SyncEngine({ storage });
  t.after(() => engine.close());
  engine.toggleOption('channel', 'feed');
  engine.confirm('channel');
  engine.close();

  const reopenedStorage = memoryStorage();
  for (const [key, value] of storage._map) reopenedStorage.setItem(key, value);
  const { SyncEngine } = await import('../web/js/sync-engine.js');
  const reopened = new SyncEngine({ storage: reopenedStorage });
  t.after(() => reopened.close());

  const field = reopened.getField('channel');
  assert.deepEqual(field.selection, ['feed']);
  assert.equal(field.confirmed, true);
});

test('mode switch triggers a re-audit sync request', async (t) => {
  const a = await freshEngine(t);
  const b = await freshEngine(t, { mode: 'isolated' });
  a.engine.commitLocal('channel', { selection: ['feed'], count: 1 });
  await settle();

  assert.equal(b.engine.getField('channel'), null);

  b.engine.setMode('full');
  await settle(30);
  assert.deepEqual(b.engine.getField('channel').selection, ['feed']);
});

test('reprocess follows the final confirmed selection', async (t) => {
  const { engine } = await freshEngine(t);
  engine.toggleOption('channel', 'feed');
  assert.equal(engine.reprocess('channel'), null);
  engine.confirm('channel');
  const confirmed = engine.reprocess('channel');
  assert.deepEqual(confirmed.selection, ['feed']);
  assert.equal(confirmed.confirmed, true);
});

test('stale lookup results are history-only while confirmed state is kept', async (t) => {
  const { engine } = await freshEngine(t);
  engine.commitLocal('channel', { selection: ['keep'], count: 1 });
  engine.confirm('channel');

  const stale = engine.applyLookupResult('channel', { options: ['late'], count: 9 }, {
    version: 1, baseVersion: 0, source: 'other-tab', status: 'succeeded',
  });
  assert.equal(stale.outcome, 'stale');
  assert.deepEqual(engine.getField('channel').selection, ['keep']);

  const freshResult = engine.applyLookupResult('channel', { options: ['late'], count: 9 }, {
    version: 5, baseVersion: engine.getField('channel').version, source: 'other-tab', status: 'succeeded',
  });
  assert.equal(freshResult.outcome, 'confirmed');
  assert.deepEqual(engine.getField('channel').selection, ['keep']);
});
