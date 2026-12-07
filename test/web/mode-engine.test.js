import test from 'node:test';
import assert from 'node:assert/strict';

import {
	MODES,
	createRenderGuard,
	resolveMode,
	restoreState,
	snapshotState,
	supportsDeclarativeShadowDOM,
} from '../../web/js/mode-engine.js';

test('feature detection honors the unsupported simulation flag', () => {
	assert.equal(supportsDeclarativeShadowDOM(undefined, { simulateUnsupported: true }), false);
	assert.equal(supportsDeclarativeShadowDOM(undefined, { supportedOverride: true }), true);
	assert.equal(supportsDeclarativeShadowDOM(undefined, { simulateUnsupported: true, supportedOverride: true }), false);
});

test('auto mode degrades to script when declarative DOM is unsupported', () => {
	const degraded = resolveMode(MODES.AUTO, { simulateUnsupported: true });
	assert.deepEqual(degraded, { mode: MODES.SCRIPT, supported: false, degraded: true });

	const native = resolveMode(MODES.AUTO, { supportedOverride: true });
	assert.deepEqual(native, { mode: MODES.DECLARATIVE, supported: true, degraded: false });
});

test('explicit declarative request falls back without changing user intent silently', () => {
	const result = resolveMode(MODES.DECLARATIVE, { simulateUnsupported: true });
	assert.equal(result.mode, MODES.DECLARATIVE);
	assert.equal(result.degraded, true);
});

test('script mode never depends on declarative support', () => {
	const result = resolveMode(MODES.SCRIPT, { simulateUnsupported: false });
	assert.equal(result.mode, MODES.SCRIPT);
	assert.equal(result.degraded, false);
});

test('render guard allows one first render and reports re-entry', () => {
	const guard = createRenderGuard();
	const first = guard.begin();
	assert.equal(first.first, true);
	assert.equal(guard.active, true);
	const reentrant = guard.begin();
	assert.equal(reentrant.first, false);
	assert.equal(reentrant.generation, first.generation);
	guard.end();
	assert.equal(guard.active, false);
	const second = guard.begin();
	assert.equal(second.first, true);
	assert.equal(second.generation, first.generation + 1);
	guard.end();
});

test('snapshot and restore keep field values and focus part', () => {
	const draftField = makeField('draft', 'half-written');
	const choiceField = makeField('choice', '方案 B');
	const root = {
		activeElement: draftField,
		ownerDocument: { activeElement: draftField },
		querySelectorAll: () => [draftField, choiceField],
		querySelector: (selector) => {
			const part = selector.match(/"([^"]+)"/)[1];
			return part === 'draft' ? draftField : choiceField;
		},
	};

	const snapshot = snapshotState(root);
	assert.deepEqual(snapshot.fields, { draft: 'half-written', choice: '方案 B' });
	assert.equal(snapshot.focusPart, 'draft');

	draftField.value = '';
	const restored = restoreState(root, snapshot);
	assert.equal(draftField.value, 'half-written');
	assert.equal(restored, 'draft');
	assert.equal(draftField.focused, true);
});

function makeField(part, value) {
	return {
		value,
		name: part,
		focused: false,
		selectionStart: 0,
		selectionEnd: 0,
		getAttribute(name) {
			return name === 'data-part' ? part : null;
		},
		focus() {
			this.focused = true;
		},
	};
}
