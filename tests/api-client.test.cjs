const test = require('node:test');
const assert = require('node:assert/strict');

// Minimal in-memory stand-in for the Go HTTP API used in unit tests.
function createMockFetch() {
  const tasks = new Map();
  let sequence = 0;

  function jsonResponse(status, body) {
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(body),
    });
  }

  return {
    tasks,
    fetch: async (url, options = {}) => {
      const method = options.method ?? 'GET';
      if (method === 'POST' && url.endsWith('/api/tasks')) {
        const body = JSON.parse(options.body);
        const id = `task-${++sequence}`;
        const task = {
          id,
          businessNo: body.businessNo,
          status: 'running',
          result: undefined,
          error: '',
          failedStage: '',
        };
        tasks.set(id, task);
        return jsonResponse(202, task);
      }
      const cancelMatch = url.match(/\/api\/tasks\/([^/]+)\/cancel$/);
      if (method === 'POST' && cancelMatch) {
        const task = tasks.get(cancelMatch[1]);
        if (!task) return jsonResponse(404, { error: 'task not found' });
        task.status = 'canceled';
        task.failedStage = 'query';
        task.error = 'context canceled';
        return jsonResponse(200, task);
      }
      const getMatch = url.match(/\/api\/tasks\/([^/]+)$/);
      if (method === 'GET' && getMatch) {
        const task = tasks.get(getMatch[1]);
        if (!task) return jsonResponse(404, { error: 'task not found' });
        return jsonResponse(200, { ...task });
      }
      return jsonResponse(404, { error: 'unknown route' });
    },
    complete(id, result) {
      const task = tasks.get(id);
      task.status = 'succeeded';
      task.result = result;
    },
  };
}

async function settle(ms = 30) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test('each lookup can be canceled independently', async (t) => {
  const mock = createMockFetch();
  const { ApiClient } = await import('../web/js/api-client.js');
  const client = new ApiClient({ fetchImpl: mock.fetch, pollIntervalMs: 10 });

  const first = await client.startLookup('BIZ-1001');
  const second = await client.startLookup('BIZ-1002');
  await first.cancel();
  mock.complete(second.taskId, { businessNo: 'BIZ-1002', options: ['feed'], count: 1 });

  const firstResult = await first.promise;
  const secondResult = await second.promise;
  assert.equal(firstResult.status, 'canceled');
  assert.equal(firstResult.failedStage, 'query');
  assert.equal(secondResult.status, 'succeeded');
  assert.equal(client.listActive().length, 0);
});

test('runLookup records a trace with full provenance on cancellation', async (t) => {
  const mock = createMockFetch();
  const { ApiClient, runLookup } = await import('../web/js/api-client.js');
  const { SyncEngine } = await import('../web/js/sync-engine.js');
  const client = new ApiClient({ fetchImpl: mock.fetch, pollIntervalMs: 5 });
  const engine = new SyncEngine({ channelName: `trace-${Date.now()}-${Math.random().toString(36).slice(2)}` });
  t.after(() => engine.close());

  const traces = [];
  engine.addEventListener('trace', (event) => traces.push(event.detail));
  const controller = new AbortController();
  const promise = runLookup(engine, client, 'channel', 'BIZ-1001', { signal: controller.signal });
  controller.abort();
  const result = await promise;

  assert.equal(result.outcome, 'canceled');
  assert.equal(result.trace.fieldId, 'channel');
  assert.equal(result.trace.source, engine.tabId);
  assert.equal(typeof result.trace.taskId, 'string');
  assert.equal(result.trace.version, 1);
  assert.equal(result.trace.failedStage, 'query');
  assert.equal(traces[0].failedStage, 'query');
  assert.equal(traces[0].businessNo, 'BIZ-1001');
});

test('successful runLookup applies the sample and stale repeats stay in history', async (t) => {
  const mock = createMockFetch();
  const { ApiClient, runLookup } = await import('../web/js/api-client.js');
  const { SyncEngine } = await import('../web/js/sync-engine.js');
  const client = new ApiClient({ fetchImpl: mock.fetch, pollIntervalMs: 5 });
  const engine = new SyncEngine({ channelName: `lookup-${Date.now()}-${Math.random().toString(36).slice(2)}` });
  t.after(() => engine.close());

  // Two lookups of the same action run concurrently and capture the same
  // starting version. Whichever lands first wins; the other is stale.
  const earlier = runLookup(engine, client, 'channel', 'BIZ-1001');
  const lateRepeat = runLookup(engine, client, 'channel', 'BIZ-1001');
  await settle();

  const handles = client.listActive();
  assert.equal(handles.length, 2);
  mock.complete(handles[0].taskId, { businessNo: 'BIZ-1001', options: ['feed', 'search'], count: 2 });
  const firstResult = await earlier;
  assert.equal(firstResult.outcome, 'applied');
  assert.deepEqual(engine.getField('channel').selection, ['feed', 'search']);

  mock.complete(handles[1].taskId, { businessNo: 'BIZ-1001', options: ['old'], count: 1 });
  const secondResult = await lateRepeat;
  assert.equal(secondResult.outcome, 'stale');
  assert.ok(engine.history.some((entry) => entry.outcome === 'stale-history-only'));
  assert.deepEqual(engine.getField('channel').selection, ['feed', 'search']);
});

test('reprocessing after confirmation follows the final selection', async (t) => {
  const { SyncEngine } = await import('../web/js/sync-engine.js');
  const engine = new SyncEngine({ channelName: `confirm-${Date.now()}-${Math.random().toString(36).slice(2)}` });
  t.after(() => engine.close());
  engine.commitLocal('channel', { selection: ['final'], count: 1 });
  engine.confirm('channel');

  const repeated = engine.applyLookupResult('channel', { options: ['override'], count: 2 }, {
    version: 99, source: 'other-tab', status: 'succeeded',
  });
  assert.equal(repeated.outcome, 'confirmed');
  assert.deepEqual(engine.reprocess('channel').selection, ['final']);
});
