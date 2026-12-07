import test from 'node:test';
import assert from 'node:assert/strict';

import { MockApiClient, ApiError } from '../js/api-client.js';

function jsonResponse(status, body) {
	return new globalThis.Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

test('returns items on success and an empty array on empty scenario', async () => {
	const calls = [];
	const fetchImpl = async (url) => {
		calls.push(url);
		return url.includes('empty')
			? jsonResponse(200, { ok: true, scenario: 'empty', items: [] })
			: jsonResponse(200, { ok: true, scenario: 'success', items: [{ id: 'item-1' }] });
	};
	const client = new MockApiClient('', { fetchImpl });

	const success = await client.fetchItems('panel');
	assert.equal(success.items.length, 1);

	const empty = await client.fetchItems('panel', { scenario: 'empty' });
	assert.deepEqual(empty.items, []);
	assert.equal(empty.scenario, 'empty');
});

test('maps failure responses to structured ApiError', async () => {
	const fetchImpl = async () => jsonResponse(503, {
		ok: false,
		error: { code: 'transient_failure', message: 'retry later' },
	});
	const client = new MockApiClient('', { fetchImpl });

	await assert.rejects(
		() => client.fetchItems('panel', { scenario: 'flaky' }),
		(error) => error instanceof ApiError && error.status === 503 &&
			error.code === 'transient_failure' && error.message === 'retry later',
	);
});

test('a newer request supersedes and aborts the in-flight one', async () => {
	let firstSignal;
	const fetchImpl = (url, init) => {
		if (!firstSignal) firstSignal = init.signal;
		return new Promise((resolve, reject) => {
			if (init.signal.aborted) {
				reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
				return;
			}
			init.signal.addEventListener('abort', () => {
				reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
			});
			if (firstSignal !== init.signal) {
				resolve(jsonResponse(200, { ok: true, items: [{ id: 'new' }] }));
			}
		});
	};
	const client = new MockApiClient('', { fetchImpl, timeoutMs: 60000 });

	const first = client.fetchItems('panel', { scenario: 'slow' });
	const second = client.fetchItems('panel', { scenario: 'success' });

	await assert.rejects(first, (error) => error.code === 'aborted');
	assert.equal(firstSignal.aborted, true);
	const settled = await second;
	assert.equal(settled.items[0].id, 'new');
});

test('abort() rejects with an aborted error and abortAll clears every key', async () => {
	const fetchImpl = (url, init) => new Promise((resolve, reject) => {
		init.signal.addEventListener('abort', () => {
			reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
		}, { once: true });
	});
	const client = new MockApiClient('', { fetchImpl, timeoutMs: 60000 });
	const pending = client.fetchItems('a');
	client.abort('a');
	await assert.rejects(pending, (error) => error.code === 'aborted' && !error.timedOut);

	const other = client.fetchItems('b');
	client.abortAll();
	await assert.rejects(other, (error) => error.code === 'aborted');
});

test('timeout aborts the request and flags it as timedOut', async (t) => {
	const fetchImpl = (url, init) => new Promise((resolve, reject) => {
		init.signal.addEventListener('abort', () => {
			reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
		});
	});
	const client = new MockApiClient('', { fetchImpl, timeoutMs: 25 });
	await assert.rejects(
		() => client.fetchItems('panel', { scenario: 'slow' }),
		(error) => error.code === 'timeout' && error.timedOut === true,
	);
});

test('retries transient failures then succeeds', async () => {
	let attempts = 0;
	const fetchImpl = async () => {
		attempts += 1;
		if (attempts < 3) {
			return jsonResponse(503, { ok: false, error: { code: 'transient_failure' } });
		}
		return jsonResponse(200, { ok: true, items: [{ id: 'item-9' }] });
	};
	const client = new MockApiClient('', { fetchImpl });
	const result = await client.fetchItemsWithRetry(
		'panel', { scenario: 'flaky' }, { retries: 3, baseDelayMs: 1 },
	);
	assert.equal(attempts, 3);
	assert.equal(result.items[0].id, 'item-9');
});

test('does not retry 4xx failures', async () => {
	let attempts = 0;
	const fetchImpl = async () => {
		attempts += 1;
		return jsonResponse(400, { ok: false, error: { code: 'bad_request' } });
	};
	const client = new MockApiClient('', { fetchImpl });
	await assert.rejects(
		() => client.fetchItemsWithRetry('panel', {}, { retries: 3, baseDelayMs: 1 }),
		(error) => error.status === 400,
	);
	assert.equal(attempts, 1);
});
