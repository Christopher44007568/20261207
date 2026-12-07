// Pure mode-resolution and state-snapshot helpers shared by every mount path.
// No DOM access happens here except the optional document used for feature
// detection, which keeps the logic unit-testable.

export const MODES = Object.freeze({
	AUTO: 'auto',
	DECLARATIVE: 'declarative',
	SCRIPT: 'script',
});

export const EVENTS = Object.freeze({
	READY: 'content:ready',
	MODE_CHANGE: 'content:modechange',
	INPUT: 'content:input',
	SUBMIT: 'content:submit',
	RECOVERY: 'content:recovery',
	ERROR: 'content:error',
});

// Feature detection for declarative Shadow DOM. simulateUnsupported lets the
// demo exercise the unsupported-browser path without changing the browser.
export function supportsDeclarativeShadowDOM(
	doc = globalThis.document,
	{ simulateUnsupported = false, supportedOverride = null } = {},
) {
	if (simulateUnsupported) {
		return false;
	}
	if (supportedOverride !== null) {
		return Boolean(supportedOverride);
	}
	if (!doc) {
		return false;
	}
	const templateCtor = globalThis.HTMLTemplateElement;
	return templateCtor
		? Object.prototype.hasOwnProperty.call(templateCtor.prototype, 'shadowRootMode')
		: false;
}

export function resolveMode(requestedMode, options = {}) {
	const supported = supportsDeclarativeShadowDOM(options.document, {
		simulateUnsupported: options.simulateUnsupported === true,
		supportedOverride: options.supportedOverride ?? null,
	});
	if (requestedMode === MODES.SCRIPT) {
		return { mode: MODES.SCRIPT, supported, degraded: false };
	}
	if (requestedMode === MODES.DECLARATIVE) {
		return supported
			? { mode: MODES.DECLARATIVE, supported, degraded: false }
			: { mode: MODES.DECLARATIVE, supported, degraded: true };
	}
	return supported
		? { mode: MODES.DECLARATIVE, supported, degraded: false }
		: { mode: MODES.SCRIPT, supported, degraded: true };
}

// Render guard: a component instance renders exactly once per generation.
// Re-entrant or duplicate start() calls reuse the active generation instead
// of producing a second render.
export function createRenderGuard() {
	let generation = 0;
	let rendering = false;
	return {
		begin() {
			if (rendering) {
				return { generation, first: false };
			}
			rendering = true;
			generation += 1;
			return { generation, first: true };
		},
		end() {
			rendering = false;
		},
		get generation() {
			return generation;
		},
		get active() {
			return rendering;
		},
	};
}

// Capture user-visible state before a rebuild so drafts and focus survive.
export function snapshotState(root) {
	if (!root) {
		return { fields: {}, focusPart: null };
	}
	const fields = {};
	root.querySelectorAll('[data-part]').forEach((element) => {
		const part = element.getAttribute('data-part');
		if (isFormField(element)) {
			fields[part] = element.value;
		}
	});
	const active = root.activeElement || root.ownerDocument?.activeElement;
	const focusPart = active?.getAttribute?.('data-part') ?? null;
	return { fields, focusPart, selection: selectionSnapshot(active) };
}

export function restoreState(root, snapshot) {
	if (!root || !snapshot) {
		return null;
	}
	let restoredFocus = null;
	Object.entries(snapshot.fields || {}).forEach(([part, value]) => {
		const element = root.querySelector(`[data-part="${part}"]`);
		if (element && isFormField(element)) {
			element.value = value;
		}
	});
	if (snapshot.focusPart) {
		const target = root.querySelector(`[data-part="${snapshot.focusPart}"]`);
		if (target && typeof target.focus === 'function') {
			target.focus();
			restoreSelection(target, snapshot.selection);
			restoredFocus = snapshot.focusPart;
		}
	}
	return restoredFocus;
}

function isFormField(element) {
	return element && typeof element.value === 'string' && 'name' in element;
}

function selectionSnapshot(element) {
	if (!element || typeof element.selectionStart !== 'number') {
		return null;
	}
	return { start: element.selectionStart, end: element.selectionEnd };
}

function restoreSelection(element, selection) {
	if (!selection || typeof element.setSelectionRange !== 'function') {
		return;
	}
	try {
		element.setSelectionRange(selection.start, selection.end);
	} catch {
		// Some input types reject selection ranges; focus is still restored.
	}
}
