import test from 'node:test';
import assert from 'node:assert/strict';

import { ApiClient } from '../js/api-client.js';

function fakeFetch(routes) {
  return async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const route = routes.find(([matcher, routeMethod]) => {
      const matchesUrl = matcher instanceof RegExp ? matcher.test(url) : url.includes(matcher);
      return matchesUrl && (routeMethod === undefined || routeMethod === method);
    });
    assert.ok(route, `unexpected request ${init.method ?? 'GET'} ${url}`);
    return route[2](url, init);
  };
}

function jsonResponse(status, payload) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => payload,
  };
}

test('version check sends client and required versions', async () => {
  let seen = '';
  const client = new ApiClient({
    clientVersion: '1.2.0',
    fetchRef: fakeFetch([
      [/\/api\/version/, 'GET', (url) => {
        seen = url;
        return jsonResponse(200, { compare: -1, satisfies: false });
      }],
    ]),
  });
  const result = await client.checkVersion('1.5.0');
  assert.equal(result.satisfies, false);
  assert.ok(seen.includes('client=1.2.0'));
  assert.ok(seen.includes('required=1.5.0'));
});

test('submit snapshot surfaces 409 for stale epochs', async () => {
  const client = new ApiClient({
    fetchRef: fakeFetch([
      ['/snapshots', 'POST', () => jsonResponse(409, { error: 'stale epoch' })],
    ]),
  });
  await assert.rejects(
    () => client.submitSnapshot('task-1', { epoch: 3, paragraphs: [] }),
    (err) => err.status === 409 && /stale epoch/.test(err.message),
  );
});

test('draft routes always bind to the given task id', async () => {
  const seen = [];
  const client = new ApiClient({
    fetchRef: fakeFetch([
      [/\/draft$/, 'PUT', (url, init) => {
        seen.push([url, JSON.parse(init.body)]);
        return jsonResponse(200, JSON.parse(init.body));
      }],
      [/\/draft$/, 'DELETE', (url) => {
        seen.push([url, null]);
        return { status: 204, ok: true, json: async () => ({}) };
      }],
    ]),
  });
  const saved = await client.saveDraft('task-7', { body: 'note' });
  assert.equal(saved.taskId, 'task-7');
  assert.ok(seen[0][0].includes('/api/tasks/task-7/draft'));
  assert.equal(await client.deleteDraft('task-7'), null);
});
