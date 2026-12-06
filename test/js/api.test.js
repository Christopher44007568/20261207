import test from 'node:test';
import assert from 'node:assert/strict';

import { ApiClient } from '../../web/js/api.js';

function jsonResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return headers[name] ?? null;
      },
    },
    async json() {
      return body;
    },
  };
}

test('success carries data source, version and the request token', async () => {
  const fetcher = async () => jsonResponse(200, { version: '2.0.0', phase: 'landscape' }, {
    'X-Data-Source': 'fixture://beta/landscape/v2.0.0',
    'X-Version': '2.0.0',
  });
  const api = new ApiClient('', fetcher);
  const token = { id: 7, filter: 'beta', phase: 'landscape' };
  const result = await api.fetchSample({ filter: 'beta', phase: 'landscape', token });
  assert.equal(result.dataSource, 'fixture://beta/landscape/v2.0.0');
  assert.equal(result.version, '2.0.0');
  assert.equal(result.token, token);
});

test('HTTP error preserves the failing step and data source', async () => {
  const fetcher = async () => jsonResponse(400, {
    error: 'unknown phase "sideways"',
    atStep: 'request-validation',
  }, { 'X-Data-Source': '/api/sample' });
  const api = new ApiClient('', fetcher);
  await assert.rejects(
    () => api.fetchSample({ filter: 'stable', phase: 'sideways', token: {} }),
    (err) => {
      assert.equal(err.atStep, 'request-validation');
      assert.equal(err.dataSource, '/api/sample');
      assert.equal(err.status, 400);
      return true;
    },
  );
});

test('network failure is tagged with the step and source endpoint', async () => {
  const fetcher = async () => {
    throw new TypeError('Failed to fetch');
  };
  const api = new ApiClient('http://127.0.0.1:8080', fetcher);
  await assert.rejects(
    () => api.fetchVersionEvent({ filter: 'stable', phase: 'portrait', token: {} }),
    (err) => {
      assert.equal(err.atStep, 'background-version');
      assert.match(err.dataSource, /version-event/);
      return true;
    },
  );
});

test('malformed JSON reports a parse failure step', async () => {
  const fetcher = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'fixture://x' },
    async json() {
      throw new SyntaxError('Unexpected token');
    },
  });
  const api = new ApiClient('', fetcher);
  await assert.rejects(
    () => api.fetchSample({ filter: 'stable', phase: 'portrait', token: {} }),
    (err) => err.atStep === 'response-parse' && err.dataSource === 'fixture://x',
  );
});
