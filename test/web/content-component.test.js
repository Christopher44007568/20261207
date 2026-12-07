import test from 'node:test';
import assert from 'node:assert/strict';

import { ContentComponent, resetPayloadCache } from '../../web/js/content-component.js';
import { DraftStore } from '../../web/js/draft-store.js';
import { EVENTS, MODES } from '../../web/js/mode-engine.js';
import { StubElement, StubEvent, createStubDocument } from './stub-dom.js';

const samplePayload = {
	mode: 'script',
	source: '/api/content',
	identity: { requestId: 'req-test', userId: 'user-1', sessionId: 'sess-1' },
	sample: {
		id: 'sample-001',
		title: '卡片标题',
		body: '卡片正文',
		choices: ['方案 A', '方案 B', '方案 C'],
		draftKey: 'draft:test',
	},
};

test.beforeEach(() => resetPayloadCache());

function memoryStorage() {
	const map = new Map();
	return {
		getItem: (key) => (map.has(key) ? map.get(key) : null),
		setItem: (key, value) => map.set(key, String(value)),
		removeItem: (key) => map.delete(key),
		_map: map,
	};
}

function makePorts({ document: doc, fetchImpl, recoverable = null, supported = true } = {}) {
	return {
		document: doc,
		storage: memoryStorage(),
		Event: StubEvent,
		async fetchJSON(url, init = {}) {
			return fetchImpl ? fetchImpl(url, init) : Promise.resolve(structuredClone(samplePayload));
		},
		readRecoverable: () => recoverable,
	};
}

function componentPorts(options = {}) {
	const doc = createStubDocument();
	const ports = makePorts({ document: doc, ...options });
	return { doc, ports };
}

test('script mode attaches one shadow root and emits a single ready event', async () => {
	const { ports } = componentPorts();
	const host = new StubElement('content-card');
	const events = [];
	host.addEventListener(EVENTS.READY, (event) => events.push(event.detail));

	const component = new ContentComponent(host, { ports, identity: { requestId: 'req-test' } });
	await component.start(MODES.SCRIPT);

	assert.equal(component.ready, true);
	assert.equal(component.mode, MODES.SCRIPT);
	assert.ok(host.shadowRoot, 'shadow root attached');
	assert.equal(events.length, 1, 'ready fires once');
	assert.equal(host.getAttribute('data-mode'), 'script');
	assert.ok(component.elements.form);
	assert.equal(component.elements.title.textContent, '卡片标题');
});

test('hydrating a native declarative shadow root does not render twice', async () => {
	const { doc, ports } = componentPorts();
	const host = new StubElement('content-card', doc);
	host.attachShadow({ mode: 'open' });
	const preexistingRoot = host.shadowRoot;

	const component = new ContentComponent(host, { ports, supportedOverride: true });
	await component.start(MODES.DECLARATIVE);

	assert.equal(component.mode, MODES.DECLARATIVE);
	assert.equal(host.shadowRoot, preexistingRoot, 'root is hydrated, not replaced');
	assert.equal(preexistingRoot.children.length, 1, 'only the card is appended');
});

test('skipped declarative mode is recoverable and degrades once', async () => {
	const { ports } = componentPorts({
		supported: false,
		recoverable: { payload: structuredClone(samplePayload) },
	});
	const host = new StubElement('content-card');
	const recoveries = [];
	host.addEventListener(EVENTS.RECOVERY, (event) => recoveries.push(event.detail));

	const component = new ContentComponent(host, {
		ports,
		simulateUnsupported: true,
	});
	await component.start(MODES.DECLARATIVE);

	assert.equal(component.mode, MODES.SCRIPT);
	assert.equal(component.degraded, true);
	assert.equal(host.getAttribute('data-degraded'), 'true');
	assert.deepEqual(recoveries.map((event) => event.phase), ['skipped', 'recovered']);
	assert.equal(component.recovery.skipped, true);
	assert.equal(component.recovery.recovered, true);
	assert.ok(host.shadowRoot);
});

test('recovery reuses the fragment payload instead of refetching', async () => {
	const { ports } = componentPorts({
		recoverable: { payload: structuredClone(samplePayload) },
	});
	let fetchCalls = 0;
	ports.fetchJSON = async () => {
		fetchCalls += 1;
		return structuredClone(samplePayload);
	};
	const host = new StubElement('content-card');
	const component = new ContentComponent(host, { ports, simulateUnsupported: true });
	await component.start(MODES.DECLARATIVE);

	assert.equal(fetchCalls, 0, 'recoverable payload avoids a duplicate request');
});

test('drafts survive a script -> declarative -> script switch', async () => {
	const { ports } = componentPorts();
	const host = new StubElement('content-card');
	const component = new ContentComponent(host, {
		ports,
		draftStore: new DraftStore(ports.storage),
		supportedOverride: true,
	});
	await component.start(MODES.SCRIPT);

	component.elements.draft.value = '未完成的想法';
	component.elements.choice.value = '方案 B';
	component.persistDraft();

	await component.switchMode(MODES.DECLARATIVE);
	assert.equal(component.mode, MODES.DECLARATIVE);
	assert.equal(component.elements.draft.value, '未完成的想法');
	assert.equal(component.elements.choice.value, '方案 B');

	await component.switchMode(MODES.SCRIPT);
	assert.equal(component.elements.draft.value, '未完成的想法');
});

test('a failed rebuild rolls back to the last mounted version', async () => {
	const { ports } = componentPorts();
	const host = new StubElement('content-card');
	const component = new ContentComponent(host, { ports, supportedOverride: true });
	await component.start(MODES.SCRIPT);
	const goodRoot = host.shadowRoot;

	ports.failNextBuild = true;
	const errors = [];
	host.addEventListener(EVENTS.ERROR, (event) => errors.push(event.detail));

	const returned = await component.switchMode(MODES.DECLARATIVE);

	assert.equal(returned, component);
	assert.equal(component.mode, MODES.SCRIPT);
	assert.equal(host.shadowRoot, goodRoot, 'last known-good root remains mounted');
	assert.equal(host.getAttribute('data-rollback'), 'true');
	assert.equal(errors.some((detail) => detail.phase === 'mode-switch' && detail.rollback), true);
});

test('both modes dispatch the same input and submit events', async () => {
	const { ports } = componentPorts();
	const host = new StubElement('content-card');
	const component = new ContentComponent(host, { ports });
	await component.start(MODES.SCRIPT);

	const inputs = [];
	const submits = [];
	host.addEventListener(EVENTS.INPUT, (event) => inputs.push(event.detail));
	host.addEventListener(EVENTS.SUBMIT, (event) => submits.push(event.detail));

	component.elements.draft.value = '草稿内容';
	component.elements.draft.dispatchEvent(new StubEvent('input', { bubbles: true }));

	const submitEvent = new StubEvent('submit', { bubbles: true });
	component.elements.form.dispatchEvent(submitEvent);

	assert.equal(inputs[0]?.part, 'draft');
	assert.equal(submitEvent.defaultPrevented, true);
	assert.equal(submits.length, 1);
	assert.equal(submits[0].draft, '草稿内容');

	await component.switchMode(MODES.DECLARATIVE);
	const declarativeInputs = [];
	host.addEventListener(EVENTS.INPUT, (event) => declarativeInputs.push(event.detail));
	component.elements.draft.value = '第二个模式';
	component.elements.draft.dispatchEvent(new StubEvent('input', { bubbles: true }));
	assert.equal(declarativeInputs[0]?.part, 'draft');
});

test('fetch requests carry the preserved request identity headers', async () => {
	const { ports } = componentPorts();
	const seen = [];
	ports.fetchJSON = async (url, init) => {
		seen.push({ url, init });
		return structuredClone(samplePayload);
	};
	const host = new StubElement('content-card');
	const component = new ContentComponent(host, {
		ports,
		identity: { requestId: 'req-42', userId: 'u-42', sessionId: 's-42' },
	});
	await component.start(MODES.SCRIPT);

	assert.equal(seen[0].url, '/api/content');
	assert.equal(seen[0].init.identity.requestId, 'req-42');
});

test('repeated start calls do not create a second render', async () => {
	const { ports } = componentPorts();
	const host = new StubElement('content-card');
	const component = new ContentComponent(host, { ports });
	await component.start(MODES.SCRIPT);
	const firstRoot = host.shadowRoot;

	await component.start(MODES.SCRIPT);
	assert.equal(host.shadowRoot, firstRoot);
});
