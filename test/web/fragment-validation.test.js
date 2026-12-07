import test from 'node:test';
import assert from 'node:assert/strict';

import { ContentComponent } from '../../web/js/content-component.js';
import { MODES } from '../../web/js/mode-engine.js';
import { StubElement, StubEvent, createStubDocument } from './stub-dom.js';

const payload = {
	identity: { requestId: 'req-fragment' },
	sample: {
		id: 'sample-001',
		title: '标题',
		body: '正文',
		choices: ['A'],
		draftKey: 'draft:fragment',
	},
};

test('hydrating an incomplete declarative root reports the missing parts', async () => {
	const doc = createStubDocument();
	const ports = {
		document: doc,
		storage: null,
		Event: StubEvent,
		fetchJSON: async () => structuredClone(payload),
		readRecoverable: () => null,
	};
	const host = new StubElement('content-card', doc);
	const root = host.attachShadow({ mode: 'open' });
	const partialForm = doc.createElement('form');
	partialForm.setAttribute('data-part', 'form');
	root.append(partialForm);

	const component = new ContentComponent(host, { ports, supportedOverride: true });
	await assert.rejects(
		() => component.start(MODES.DECLARATIVE),
		/declarative fragment missing parts: .*draft/,
	);
	assert.equal(component.ready, false);
});
