import test from 'node:test';
import assert from 'node:assert/strict';

import { ContentComponent } from '../../web/js/content-component.js';
import { MODES } from '../../web/js/mode-engine.js';
import { StubElement, StubEvent, createStubDocument } from './stub-dom.js';

const base = process.env.SMOKE_BASE ?? 'http://127.0.0.1:18080';

test('live Go service: JSON identity + fragment recovery', async (t) => {
	if (!process.env.RUN_LIVE) {
		t.skip('set RUN_LIVE=1 with the Go server running');
	}
	const identity = {
		requestId: `req-live-${Date.now()}`,
		userId: 'user-live',
		sessionId: 'sess-live',
	};

	const jsonResponse = await fetch(`${base}/api/content`, {
		headers: {
			'X-Request-Id': identity.requestId,
			'X-User-Id': identity.userId,
			'X-Session-Id': identity.sessionId,
		},
	});
	assert.equal(jsonResponse.ok, true);
	const json = await jsonResponse.json();
	assert.equal(json.identity.requestId, identity.requestId);
	assert.equal(json.identity.userId, identity.userId);

	const fragmentResponse = await fetch(`${base}/api/content/declarative`, {
		headers: { 'X-Request-Id': identity.requestId, 'X-User-Id': identity.userId },
	});
	assert.equal(fragmentResponse.headers.get('x-content-mode'), 'declarative');
	const fragment = await fragmentResponse.text();
	assert.match(fragment, /shadowrootmode="open"/);

	const doc = createStubDocument();
	const ports = {
		document: doc,
		storage: null,
		Event: StubEvent,
		async fetchJSON(url) {
			const response = await fetch(`${base}${url}`, {
				headers: {
					'X-Request-Id': identity.requestId,
					'X-User-Id': identity.userId,
					'X-Session-Id': identity.sessionId,
				},
			});
			return response.json();
		},
		readRecoverable(host) {
			const match = host.innerHTML.match(
				/<script[^>]*data-part="recoverable-payload"[^>]*>([\s\S]*?)<\/script>/,
			);
			return match ? { payload: JSON.parse(match[1]) } : null;
		},
	};

	const host = new StubElement('content-card', doc);
	host.innerHTML = fragment;
	const component = new ContentComponent(host, { ports, simulateUnsupported: true, identity });
	await component.start(MODES.DECLARATIVE);

	assert.equal(component.mode, MODES.SCRIPT);
	assert.equal(component.degraded, true);
	assert.equal(component.recovery.skipped, true);
	assert.equal(component.recovery.recovered, true);
	assert.equal(component.payload.identity.requestId, identity.requestId);
	assert.equal(component.elements.title.textContent, json.sample.title);
});
