import test from 'node:test';
import assert from 'node:assert/strict';

const { ApiClient, ApiError, FeedStore } = await import('../js/api/client.js');

function stubFetch({ ok = true, status = 200, body } = {}) {
  return async () => ({
    ok,
    status,
    json: async () => body,
  });
}

test('successful feed request returns parsed payload', async () => {
  const client = new ApiClient();
  globalThis.fetch = stubFetch({
    body: { ok: true, owner: 'child', items: [{ id: 'x' }] },
  });
  const payload = await client.fetchFeed({ owner: 'child' });
  assert.equal(payload.ok, true);
  assert.equal(payload.items[0].id, 'x');
});

test('HTTP failure throws a structured ApiError, never an empty-list success', async () => {
  const client = new ApiClient();
  globalThis.fetch = stubFetch({
    ok: false,
    status: 503,
    body: { ok: false, error: { code: '503', message: 'simulated timeout' } },
  });
  await assert.rejects(
    () => client.fetchFeed(),
    (error) => error instanceof ApiError && error.code === '503' && /timeout/.test(error.message),
  );
});

test('network failure is normalised into an ApiError', async () => {
  const client = new ApiClient();
  globalThis.fetch = async () => { throw new TypeError('failed to fetch'); };
  await assert.rejects(
    () => client.fetchFeed(),
    (error) => error instanceof ApiError && error.code === 'NETWORK',
  );
});

test('FeedStore.load enters error state and keeps prior items instead of blanking', async () => {
  const client = new ApiClient();
  globalThis.fetch = async () => { throw new TypeError('down'); };
  const store = new FeedStore(client);
  store.view = { status: 'ready', items: [{ id: 'old' }], error: null };

  const result = await store.load({ owner: 'child' });
  assert.equal(result.applied, false);
  assert.equal(store.view.status, 'error');
  assert.deepEqual(store.view.items, [{ id: 'old' }]);
});

test('FeedStore.load applies ready payload and reports distinct empty state', async () => {
  const client = new ApiClient();
  globalThis.fetch = stubFetch({ body: { ok: true, owner: 'child', items: [] } });
  const store = new FeedStore(client);
  await store.load({ owner: 'child' });
  assert.equal(store.view.status, 'empty');

  globalThis.fetch = stubFetch({ body: { ok: true, owner: 'child', items: [{ id: 'a' }] } });
  await store.load({ owner: 'child' });
  assert.equal(store.view.status, 'ready');
  assert.equal(store.view.items.length, 1);
});

test('a superseded session cannot apply its late response', async () => {
  const client = new ApiClient();
  const store = new FeedStore(client);
  globalThis.fetch = stubFetch({ body: { ok: true, owner: 'child', items: [{ id: 'late' }] } });
  const first = store.beginSession('child');
  store.beginSession('parent');

  const result = await store.runAction(
    first,
    () => client.request('/api/feed'),
    () => { throw new Error('must not apply'); },
  );
  assert.equal(result.applied, false);
  assert.equal(result.reason, 'owner-mismatch-or-superseded');
});
