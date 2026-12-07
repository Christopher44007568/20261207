// ContentComponent renders the same card through either a declarative Shadow
// DOM hydration path or a script-created shadow root. Mode switches reuse
// cached data, preserve drafts/focus, roll back failed rebuilds and never
// render content twice.

import { buildCard, fillSample, bindEvents } from './card-builder.js';
import { DraftStore } from './draft-store.js';
import {
	EVENTS,
	MODES,
	createRenderGuard,
	resolveMode,
	restoreState,
	snapshotState,
} from './mode-engine.js';

const payloadCache = new Map();

// Test/teardown hook: production code never needs to clear the cache because
// reuse across rebuilds is the intended duplicate-request guard.
export function resetPayloadCache() {
	payloadCache.clear();
}

export class ContentComponent {
	constructor(host, options = {}) {
		if (!host) {
			throw new Error('ContentComponent requires a host element');
		}
		this.host = host;
		this.mountElement = options.mountElement ?? host;
		this.options = options;
		this.ports = options.ports ?? createDefaultPorts();
		this.draftStore = options.draftStore ?? new DraftStore(this.ports.storage);
		this.guard = createRenderGuard();
		this.shadowRoot = null;
		this.elements = null;
		this.payload = null;
		this.mode = null;
		this.degraded = false;
		this.ready = false;
		this.recovery = null;
		this._onInput = (event) => this.persistDraft(event);
	}

	async start(requestedMode = MODES.AUTO) {
		if (this.ready) {
			return this;
		}
		this.guard.begin();
		try {
			const resolution = resolveMode(requestedMode, {
				document: this.ports.document,
				simulateUnsupported: this.options.simulateUnsupported === true,
				supportedOverride: this.options.supportedOverride ?? null,
			});
			this.mode = resolution.mode;
			this.degraded = resolution.degraded;
			this.host.setAttribute('data-mode', this.mode);
			if (this.degraded) {
				this.host.setAttribute('data-degraded', 'true');
			}

			if (this.mode === MODES.DECLARATIVE) {
				await this.mountDeclarative();
			} else {
				await this.mountScript();
			}
			if (this.degraded) {
				this.mode = MODES.SCRIPT;
				this.host.setAttribute('data-mode', this.mode);
			}
			this.ready = true;
			this.emit(EVENTS.READY, { mode: this.mode, degraded: this.degraded });
			return this;
		} catch (error) {
			this.emit(EVENTS.ERROR, { phase: 'start', error: String(error?.message ?? error) });
			throw error;
		} finally {
			this.guard.end();
		}
	}

	async mountDeclarative() {
		const ports = this.ports;
		const existingRoot = this.mountElement.shadowRoot;
		if (existingRoot) {
			// Native declarative Shadow DOM already created the root from the
			// <template shadowrootmode>: hydrate it instead of rendering again.
			this.shadowRoot = existingRoot;
			const recoverable = ports.readRecoverable(this.mountElement);
			this.payload = recoverable?.payload
				? this.cachePayload(MODES.DECLARATIVE, recoverable.payload)
				: await this.obtainPayload(MODES.DECLARATIVE);
			const hasMarkup = Boolean(existingRoot.querySelector('[data-part="form"]'));
			if (!hasMarkup) {
				const built = buildCard(this.ports.document, '声明式 Shadow DOM');
				existingRoot.append(built.card);
				this.hydrate(existingRoot, this.payload, '声明式 Shadow DOM', built.elements);
			} else {
				this.hydrate(existingRoot, this.payload, '声明式 Shadow DOM');
			}
			return;
		}

		// Declarative mode was skipped: keep the template + recoverable payload
		// in a restorable state, then recover once through the script path.
		const recoverable = ports.readRecoverable(this.mountElement);
		this.recovery = {
			skipped: true,
			reason: 'declarative-shadow-dom-unsupported',
			payloadAvailable: Boolean(recoverable?.payload),
			recovered: false,
		};
		this.emit(EVENTS.RECOVERY, { ...this.recovery, phase: 'skipped' });
		this.payload = recoverable?.payload
			? this.cachePayload(MODES.DECLARATIVE, recoverable.payload)
			: await this.obtainPayload(MODES.DECLARATIVE);
		await this.buildScriptRoot(this.payload, '脚本挂载（声明式降级）');
		this.recovery.recovered = true;
		this.emit(EVENTS.RECOVERY, { ...this.recovery, phase: 'recovered' });
	}

	async mountScript() {
		this.payload = await this.obtainPayload(MODES.SCRIPT);
		await this.buildScriptRoot(this.payload, '脚本挂载');
	}

	async buildScriptRoot(payload, modeLabel) {
		if (this.ports.failNextBuild) {
			throw new Error('injected rebuild failure');
		}
		const root = this.mountElement.attachShadow({ mode: 'open' });
		const styleLink = this.ports.document.createElement('link');
		styleLink.rel = 'stylesheet';
		styleLink.href = '/styles/card.css';
		root.append(styleLink);

		const built = buildCard(this.ports.document, modeLabel);
		root.append(built.card);
		this.shadowRoot = root;
		this.hydrate(root, payload, modeLabel, built.elements);
	}

	hydrate(root, payload, modeLabel, prebuilt = null) {
		const elements = prebuilt ?? this.collectElements(root);
		elements.badge.textContent = modeLabel;
		fillSample(elements, payload);
		this.applyDraft(elements, payload);
		bindEvents(root, this.host, elements, (type, detail) => this.emit(type, detail));
		root.addEventListener(EVENTS.INPUT, this._onInput);
		this.elements = elements;
	}

	collectElements(root) {
		const get = (part) => root.querySelector(`[data-part="${part}"]`);
		const elements = {
			badge: get('mode-badge'),
			requestBadge: get('request-id'),
			title: get('title'),
			body: get('body'),
			form: get('form'),
			choice: get('choice'),
			draft: get('draft'),
			submit: get('submit'),
			status: get('status'),
		};
		const missing = Object.entries(elements)
			.filter(([, element]) => !element)
			.map(([part]) => part);
		if (missing.length) {
			throw new Error(`declarative fragment missing parts: ${missing.join(', ')}`);
		}
		return elements;
	}

	async obtainPayload(mode) {
		const cacheKey = this.options.cacheKey ?? 'default';
		const cached = payloadCache.get(`${cacheKey}:${mode}`) ?? payloadCache.get(`${cacheKey}:any`);
		if (cached) {
			return cached;
		}
		const response = await this.ports.fetchJSON('/api/content', {
			method: 'GET',
			identity: this.options.identity ?? {},
		});
		return this.cachePayload(mode, response, cacheKey);
	}

	cachePayload(mode, payload, cacheKey = this.options.cacheKey ?? 'default') {
		payloadCache.set(`${cacheKey}:${mode}`, payload);
		payloadCache.set(`${cacheKey}:any`, payload);
		return payload;
	}

	draftKey(payload = this.payload) {
		return payload?.sample?.draftKey ?? `content-card:${this.host.id || 'anon'}`;
	}

	applyDraft(elements, payload) {
		const draft = this.draftStore.load(this.draftKey(payload));
		if (!draft) {
			return;
		}
		if (typeof draft.choice === 'string' && draft.choice) {
			elements.choice.value = draft.choice;
		}
		if (typeof draft.draft === 'string') {
			elements.draft.value = draft.draft;
		}
	}

	persistDraft() {
		if (!this.elements) {
			return;
		}
		this.draftStore.save(this.draftKey(), {
			choice: this.elements.choice.value,
			draft: this.elements.draft.value,
		});
	}

	getDraft() {
		return this.draftStore.load(this.draftKey());
	}

	// Atomic mode switch: build the replacement before removing the working
	// version. On failure the last known-good component stays mounted, so the
	// user never sees a blank card or a duplicate render.
	async switchMode(requestedMode) {
		if (!this.ready) {
			throw new Error('cannot switch mode before component is ready');
		}
		if (requestedMode === this.mode && !this.degraded) {
			return this;
		}
		const previousMode = this.mode;
		const stateSnapshot = snapshotState(this.shadowRoot);
		this.persistDraft();

		try {
			const cloneMount = this.mountElement.cloneNode(false);
			this.host.removeAttribute('data-rollback');
			const replacement = new ContentComponent(this.host, {
				...this.options,
				mountElement: cloneMount,
				draftStore: this.draftStore,
			});
			await replacement.start(requestedMode);
			restoreState(replacement.shadowRoot, stateSnapshot);
			this.mountElement.replaceWith(cloneMount);
			this.mountElement = cloneMount;
			this.mode = replacement.mode;
			this.degraded = replacement.degraded;
			this.shadowRoot = replacement.shadowRoot;
			this.elements = replacement.elements;
			this.payload = replacement.payload;
			this.recovery = replacement.recovery;
			this.ready = replacement.ready;
			this.emit(EVENTS.MODE_CHANGE, {
				from: previousMode,
				to: replacement.mode,
				degraded: replacement.degraded,
			});
			return this;
		} catch (error) {
			// The detached clone (and any partial shadow root) is discarded;
			// the original mounted component remains the last known-good version.
			this.emit(EVENTS.ERROR, {
				phase: 'mode-switch',
				error: String(error?.message ?? error),
				rollback: true,
			});
			this.host.setAttribute('data-rollback', 'true');
			return this;
		}
	}

	emit(type, detail = {}) {
		const event = new this.ports.Event(type, {
			bubbles: true,
			composed: true,
			detail,
		});
		this.host.dispatchEvent(event);
	}
}

export function createDefaultPorts() {
	return {
		document: globalThis.document,
		storage: globalThis.localStorage,
		Event: globalThis.CustomEvent,
		async fetchJSON(url, init = {}) {
			const headers = { Accept: 'application/json' };
			const identity = init.identity ?? {};
			if (identity.requestId) headers['X-Request-Id'] = identity.requestId;
			if (identity.userId) headers['X-User-Id'] = identity.userId;
			if (identity.sessionId) headers['X-Session-Id'] = identity.sessionId;
			const response = await fetch(url, { method: init.method ?? 'GET', headers });
			if (!response.ok) {
				throw new Error(`data service responded ${response.status}`);
			}
			return response.json();
		},
		readRecoverable(host) {
			const script = host.querySelector('script[data-part="recoverable-payload"]');
			if (!script) {
				return null;
			}
			try {
				return { payload: JSON.parse(script.textContent), source: 'declarative-fragment' };
			} catch {
				return null;
			}
		},
	};
}
