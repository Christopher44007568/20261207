const test = require('node:test');
const assert = require('node:assert/strict');

// End-to-end style test with two "tabs" sharing one BroadcastChannel name and
// separate localStorage instances, mirroring two real browser tabs.
function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function createMockFetch() {
  const tasks = new Map();
  let sequence = 0;
  const json = (status, body) => ({
    ok: status < 300, status, json: () => Promise.resolve(body),
  });
  const catalogue = {
    'BIZ-1001': { businessNo: 'BIZ-1001', options: ['feed', 'search'], count: 2 },
  };
  return {
    fetch: async (url, options = {}) => {
      const method = options.method ?? 'GET';
      if (method === 'POST' && url.endsWith('/api/tasks')) {
        const body = JSON.parse(options.body);
        const id = `task-${++sequence}`;
        tasks.set(id, { id, businessNo: body.businessNo, status: 'running' });
        return json(202, tasks.get(id));
      }
      const cancelMatch = url.match(/\/api\/tasks\/([^/]+)\/cancel$/);
      if (method === 'POST' && cancelMatch) {
        const task = tasks.get(cancelMatch[1]);
        task.status = 'canceled';
        task.failedStage = 'query';
        task.error = 'context canceled';
        return json(200, task);
      }
      const getMatch = url.match(/\/api\/tasks\/([^/]+)$/);
      if (method === 'GET' && getMatch) return json(200, { ...tasks.get(getMatch[1]) });
      return json(404, { error: 'not found' });
    },
    succeed(id) {
      const task = tasks.get(id);
      task.status = 'succeeded';
      task.result = catalogue[task.businessNo];
    },
  };
}

async function settle(ms = 25) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 2000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await settle(10);
  }
  throw new Error('waitFor timed out');
}

test('two tabs converge, retain final result after source closes, and keep cancel provenance', async (t) => {
  const channelName = `e2e-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const { SyncEngine } = await import('../web/js/sync-engine.js');
  const { ApiClient, runLookup } = await import('../web/js/api-client.js');

  const sourceStorage = memoryStorage();
  const source = new SyncEngine({ channelName, storage: sourceStorage });
  const peer = new SyncEngine({ channelName, storage: memoryStorage() });
  t.after(() => { peer.close(); });

  // Continuous operations on the same field converge through versions.
  for (const option of ['feed', 'search', 'display']) {
    source.toggleOption('channel', option);
  }
  await settle();
  assert.equal(peer.getField('channel').version, 3);

  // A Go-service lookup applies to the source and syncs to the peer.
  const mock = createMockFetch();
  const client = new ApiClient({ fetchImpl: mock.fetch, pollIntervalMs: 5 });
  const lookup = runLookup(source, client, 'channel', 'BIZ-1001', {
    onTask: () => {},
  });
  await settle();
  const [handle] = client.listActive();
  mock.succeed(handle.taskId);
  const outcome = await lookup;
  assert.equal(outcome.outcome, 'applied');
  await settle();
  assert.deepEqual(peer.getField('channel').selection, ['feed', 'search']);

  // Confirm the final selection, then close the source tab.
  source.confirm('channel');
  await settle();
  source.close();

  // The final result survives in the source's storage and a reopened tab.
  const reopened = new SyncEngine({ channelName, storage: sourceStorage });
  t.after(() => reopened.close());
  const retained = reopened.getField('channel');
  assert.equal(retained.confirmed, true);
  assert.deepEqual(retained.selection, ['feed', 'search']);
});

test('canceled task trace is broadcast with source, version and failure stage', async (t) => {
  const channelName = `trace-e2e-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const { SyncEngine } = await import('../web/js/sync-engine.js');
  const { ApiClient, runLookup } = await import('../web/js/api-client.js');

  const a = new SyncEngine({ channelName, storage: memoryStorage() });
  const b = new SyncEngine({ channelName, storage: memoryStorage() });
  t.after(() => { a.close(); b.close(); });

  const received = [];
  b.addEventListener('trace', (event) => received.push(event.detail));

  const mock = createMockFetch();
  const client = new ApiClient({ fetchImpl: mock.fetch, pollIntervalMs: 5 });
  const controller = new AbortController();
  const promise = runLookup(a, client, 'channel', 'BIZ-1001', { signal: controller.signal });
  controller.abort();
  const result = await promise;
  await waitFor(() => received.length === 1);

  assert.equal(result.outcome, 'canceled');
  assert.equal(received.length, 1);
  assert.equal(received[0].source, a.tabId);
  assert.equal(typeof received[0].version, 'number');
  assert.equal(received[0].failedStage, 'query');
  assert.equal(received[0].fieldId, 'channel');
});
