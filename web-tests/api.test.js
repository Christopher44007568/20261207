import test from 'node:test';
import assert from 'node:assert/strict';

import { SchedProxyClient, StageApiError } from '../web/js/api.js';
import { DESCRIPTOR, gridEnvelope } from './helpers/fixtures.js';

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  const map = new Map(Object.entries(headers));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (key) => map.get(key) ?? null },
    text: async () => JSON.stringify(body),
  };
}

test('fetchDescriptor and fetchGrid normalize the fixed contract', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options });
    if (url.includes('/api/stages/multi-density') && !url.includes('/grid')) {
      return jsonResponse(DESCRIPTOR, { headers: { 'X-Version': DESCRIPTOR.version, 'X-Data-Source': DESCRIPTOR.source.uri } });
    }
    return jsonResponse(gridEnvelope(), { headers: { 'X-Version': DESCRIPTOR.version, 'X-Request-Id': 'req-test-0001' } });
  };
  const client = new SchedProxyClient('http://proxy', fetcher);
  const desc = await client.fetchDescriptor();
  assert.equal(desc.data.failureNode, 'build-layout');
  assert.equal(desc.version, 'sched-grid/v1.3.0');
  assert.equal(desc.dataSource, DESCRIPTOR.source.uri);

  const token = { id: 7, epoch: 0 };
  const grid = await client.fetchGrid({ density: 'compact', delay: 250, fail: '', token });
  assert.equal(grid.token, token);
  assert.match(calls[1].url, /density=compact/);
  assert.match(calls[1].url, /delay=250/);
  assert.equal(calls[1].options.headers.Accept, 'application/json');
});

test('error responses become StageApiError with the failure node', async () => {
  const fetcher = async () => jsonResponse(
    { code: 'NODE_FAILURE', error: 'boom', failureNode: 'build-layout', atStep: 'build-layout' },
    { status: 500 },
  );
  const client = new SchedProxyClient('', fetcher);
  await assert.rejects(() => client.fetchGrid({ fail: 'build-layout' }), (err) => {
    assert.ok(err instanceof StageApiError);
    assert.equal(err.status, 500);
    assert.equal(err.failureNode, 'build-layout');
    assert.equal(err.atStep, 'build-layout');
    assert.equal(err.code, 'NODE_FAILURE');
    return true;
  });
});

test('network failures are normalized with the request step', async () => {
  const fetcher = async () => { throw new TypeError('fetch failed'); };
  const client = new SchedProxyClient('', fetcher);
  await assert.rejects(() => client.fetchDescriptor(), (err) => {
    assert.equal(err.code, 'NETWORK_ERROR');
    assert.equal(err.failureNode, 'load-descriptor');
    return true;
  });
});

test('removeSource issues POST to the source removal route', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, method: options.method });
    return jsonResponse({ removed: { id: 'src-sched-fixture' }, sources: [] });
  };
  const client = new SchedProxyClient('', fetcher);
  const result = await client.removeSource('src-sched-fixture');
  assert.equal(result.data.removed.id, 'src-sched-fixture');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, '/api/sources/src-sched-fixture/remove');
});
