// Resize Observer layout guard.
// Coalesces high-frequency ResizeObserver entries, preserves scroll anchor,
// focus and selection across relayouts, and refuses to silently merge
// contradictory layout inputs.

export const LayoutMode = Object.freeze({
  COMPACT: 'compact',
  FULL: 'full',
});

export class LayoutConflictError extends Error {
	constructor(message, details = {}) {
		super(message);
		this.name = 'LayoutConflictError';
		this.details = details;
	}
}

export class LayoutLoopError extends Error {
	constructor(message, details = {}) {
		super(message);
		this.name = 'LayoutLoopError';
		this.details = details;
	}
}

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const cssEscape = (value) =>
	(globalThis.CSS && globalThis.CSS.escape)
		? globalThis.CSS.escape(value)
		: String(value).replace(/["\\]/g, '\\$&');

const isHidden = (element) => {
	if (!element || !element.isConnected) return true;
	return element.hasAttribute('hidden') ||
		element.hasAttribute('inert') ||
		element.getAttribute('aria-hidden') === 'true';
};

// Restores keyboard focus after relayout and guarantees focus can never rest
// on a hidden/inert panel.
export class FocusKeeper {
	constructor(win, doc) {
		this.win = win;
		this.doc = doc;
		this.onFocusIn = this.onFocusIn.bind(this);
		doc.addEventListener('focusin', this.onFocusIn, true);
	}

	capture(root) {
		const active = this.doc.activeElement;
		this.snapshot = null;
		if (active && active !== this.doc.body && root.contains(active)) {
			this.snapshot = {
				element: active,
				id: active.id || null,
				anchor: active.getAttribute('data-focus-id'),
			};
		}
	}

	resolveTarget(root) {
		if (!this.snapshot) return null;
		const { element, id, anchor } = this.snapshot;
		if (element.isConnected && root.contains(element)) return element;
		if (id) {
			const byId = this.doc.getElementById(id);
			if (byId && root.contains(byId)) return byId;
		}
		if (anchor) {
			const byAnchor = root.querySelector(`[data-focus-id="${cssEscape(anchor)}"]`);
			if (byAnchor) return byAnchor;
		}
		return null;
	}

	restore(root, fallback) {
		const target = this.resolveTarget(root);
		if (target && !this.isInsideHidden(target)) {
			target.focus({ preventScroll: true });
			return target;
		}
		if (fallback && !isHidden(fallback)) {
			fallback.focus({ preventScroll: true });
			return fallback;
		}
		return null;
	}

	isInsideHidden(element) {
		let node = element;
		while (node && node !== this.doc) {
			if (isHidden(node)) return true;
			node = node.parentElement;
		}
		return false;
	}

	// Safety net for programmatic/autofocus attempts landing in a hidden panel.
	onFocusIn(event) {
		if (this.isInsideHidden(event.target)) {
			event.target.blur();
			const root = this.currentRoot;
			const fallback = root && this.currentFallback;
			if (fallback && !isHidden(fallback)) fallback.focus({ preventScroll: true });
		}
	}

	scope(root, fallback) {
		this.currentRoot = root;
		this.currentFallback = fallback;
	}

	destroy() {
		this.doc.removeEventListener('focusin', this.onFocusIn, true);
	}
}

// Keeps the selected item(s) stable while the DOM is rebuilt or compacted.
export class SelectionKeeper {
	constructor() {
		this.selectedKeys = [];
	}

	capture(root, selector = '[aria-selected="true"]') {
		this.selectedKeys = Array.from(root.querySelectorAll(selector))
			.map((element) => element.getAttribute('data-item-id'))
			.filter(Boolean);
	}

	apply(root) {
		const restored = [];
		for (const key of this.selectedKeys) {
			const element = root.querySelector(`[data-item-id="${cssEscape(key)}"]`);
			if (element) {
				element.setAttribute('aria-selected', 'true');
				element.classList.add('is-selected');
				restored.push(key);
			}
		}
		return restored;
	}
}

const DEFAULT_OPTIONS = {
	minWidth: 320,
	minHeight: 240,
	compactClass: 'is-compact',
	fullClass: 'is-full',
	hiddenSelector: '[data-hide-in-compact]',
	scrollableSelector: '[data-scrollable]',
	fallbackFocusSelector: '[data-focus-fallback]',
	maxNoopPasses: 3,
	measureNow: null,
};

export class LayoutGuard {
	constructor(element, options = {}) {
		if (!element || typeof element.getBoundingClientRect !== 'function') {
			throw new TypeError('LayoutGuard requires a DOM element');
		}
		this.element = element;
		this.options = { ...DEFAULT_OPTIONS, ...options };
		this.env = this.options.env || globalThis;

		const win = this.env;
		this.doc = this.options.document || win.document;
		this.ResizeObserverCtor = this.options.ResizeObserver || win.ResizeObserver;
		this.frameScheduler = this.options.frameScheduler || this.defaultScheduler(win);

		this.scrollKeeper = new ScrollKeeper(win);
		this.focusKeeper = new FocusKeeper(win, this.doc);
		this.selectionKeeper = new SelectionKeeper();

		this.generation = 0;
		this.externalMutation = false;
		this.destroyed = false;
		this.pending = null;
		this.scheduled = false;
		this.appliedSignature = '';
		this.noopPasses = 0;
		this.loopLocked = false;
		this.listeners = new Map();

		this.onResize = this.onResize.bind(this);
		this.runFrame = this.runFrame.bind(this);

		if (this.ResizeObserverCtor) {
			this.observer = new this.ResizeObserverCtor(this.onResize);
			this.observer.observe(this.element);
		}
		this.focusKeeper.scope(this.element, this.fallbackElement());
	}

	defaultScheduler(win) {
		return {
			schedule: (callback) => win.requestAnimationFrame(callback),
			cancel: (handle) => win.cancelAnimationFrame(handle),
		};
	}

	on(events, handler) {
		for (const name of events.split(/\s+/).filter(Boolean)) {
			if (!this.listeners.has(name)) this.listeners.set(name, new Set());
			this.listeners.get(name).add(handler);
		}
		return this;
	}

	off(event, handler) {
		this.listeners.get(event)?.delete(handler);
		return this;
	}

	emit(name, detail) {
		this.listeners.get(name)?.forEach((handler) => handler({ type: name, ...detail }));
	}

	fallbackElement() {
		return this.element.querySelector(this.options.fallbackFocusSelector) || this.element;
	}

	measure() {
		if (typeof this.options.measureNow === 'function') {
			return this.options.measureNow(this.element);
		}
		const rect = this.element.getBoundingClientRect();
		return {
			width: rect.width,
			height: rect.height,
		};
	}

	// ResizeObserver entries for one delivery are coalesced into a single
	// pending input. Entries arriving for the same target between frames only
	// update the latest measured size; they are the same signal source.
	onResize(entries) {
		if (this.destroyed) {
			this.emit('late-entry-ignored', { entries: entries.length });
			return;
		}
		let width;
		let height;
		for (const entry of entries) {
			if (entry.target !== this.element) continue;
			const box = entry.contentRect || {};
			width = box.width;
			height = box.height;
		}
		if (width === undefined) return;
		this.queueInput({
			source: 'resize',
			width,
			height,
			at: this.env.Date.now(),
		});
	}

	queueInput(input) {
		if (!this.pending) {
			this.pending = { inputs: [], width: null, height: null };
		}
		const pending = this.pending;

		if (input.source === 'resize') {
			// Same target, same signal: newest measurement replaces the old one.
			pending.width = input.width;
			pending.height = input.height;
			pending.inputs.push(input);
		} else {
			// Explicit requests must agree; contradictory ones are surfaced
			// instead of being silently merged.
			const conflict = pending.inputs.find((previous) =>
				previous.source === input.source &&
				(previous.mode !== input.mode ||
					previous.width !== input.width ||
					previous.height !== input.height));
			if (conflict) {
				throw new LayoutConflictError(
					`contradictory layout inputs from "${input.source}" coalesced in one frame`,
					{ first: conflict, second: input });
			}
			pending.inputs.push(input);
		}

		if (!this.scheduled) {
			this.scheduled = true;
			this.frameHandle = this.frameScheduler.schedule(this.runFrame);
		}
	}

	// Public entry point for explicit layout requests (e.g. data refresh).
	requestLayout(input = {}) {
		if (this.destroyed) {
			throw new LayoutConflictError('cannot request layout after the guard was destroyed',
				{ destroyed: true });
		}
		const request = {
			source: input.source || 'api',
			mode: input.mode || null,
			width: input.width ?? null,
			height: input.height ?? null,
			at: this.env.Date.now(),
		};
		this.queueInput(request);
	}

	runFrame() {
		if (this.destroyed) return;
		const frame = this.pending;
		this.pending = null;
		this.scheduled = false;
		this.frameHandle = null;
		if (!frame) return;

		const measured = this.measure();

		// Explicit dimensions never override a live resize measurement
		// implicitly. If they contradict the measured box, surface it.
		const explicit = frame.inputs.find((input) => input.source !== 'resize');
		let width = frame.width ?? measured.width;
		let height = frame.height ?? measured.height;
		if (explicit && (explicit.width !== null || explicit.height !== null)) {
			const requestedWidth = explicit.width ?? width;
			const requestedHeight = explicit.height ?? height;
			if (requestedWidth !== width || requestedHeight !== height) {
				const conflict = new LayoutConflictError(
					'explicit layout request contradicts the measured container size',
					{ measured: { width, height }, explicit });
				this.emit('conflict', { error: conflict });
				throw conflict;
			}
		}

		const mode = explicit?.mode || this.computeMode(width, height);
		const signature = `${width}x${height}|${mode}`;

		if (this.loopLocked && this.appliedSignature === signature) {
			return;
		}

		// An identical signature means the DOM already matches this layout;
		// touching it would re-trigger the observer (infinite reflow guard).
		if (signature === this.appliedSignature) {
			this.noopPasses += 1;
			if (this.noopPasses > this.options.maxNoopPasses) {
				this.loopLocked = true;
				const error = new LayoutLoopError(
					'layout failed to converge: identical signature applied repeatedly',
					{ signature });
				this.emit('loop', { error });
			}
			this.emit('noop', { signature, passes: this.noopPasses });
			return;
		}
		this.noopPasses = 0;

		this.generation += 1;
		this.captureState();
		this.applyLayout(mode, width, height);
		this.restoreState();

		const externallyMutated = this.externalMutation;
		this.externalMutation = false;
		this.appliedSignature = signature;
		this.loopLocked = false;
		this.emit('layout', {
			mode,
			width,
			height,
			inputs: frame.inputs.length,
			generation: this.generation,
			externalMutation: externallyMutated,
		});
	}

	computeMode(width, height) {
		const { minWidth, minHeight } = this.options;
		return width < minWidth || height < minHeight
			? LayoutMode.COMPACT
			: LayoutMode.FULL;
	}

	captureState() {
		const scrollables = this.element.matches(this.options.scrollableSelector)
			? [this.element]
			: Array.from(this.element.querySelectorAll(this.options.scrollableSelector));
		this.scrollKeeper.capture(scrollables);
		this.focusKeeper.capture(this.element);
		this.selectionKeeper.capture(this.element);
	}

	applyLayout(mode, width, height) {
		const { compactClass, fullClass, hiddenSelector } = this.options;
		this.element.classList.toggle(compactClass, mode === LayoutMode.COMPACT);
		this.element.classList.toggle(fullClass, mode === LayoutMode.FULL);
		this.element.dataset.layoutMode = mode;

		const hiddenPanels = Array.from(this.element.querySelectorAll(hiddenSelector));
		for (const panel of hiddenPanels) {
			const shouldHide = mode === LayoutMode.COMPACT;
			// Move focus out before disabling a panel so it cannot land on a
			// hidden/inert node.
			if (shouldHide && panel.contains(this.doc.activeElement)) {
				this.focusKeeper.restore(this.element, this.fallbackElement());
			}
			panel.toggleAttribute('hidden', shouldHide);
			panel.toggleAttribute('inert', shouldHide);
			panel.setAttribute('aria-hidden', String(shouldHide));
		}

		if (typeof this.options.onLayout === 'function') {
			this.options.onLayout({ mode, width, height, element: this.element });
		}
		this.lastLayout = { mode, width, height, hiddenPanels: hiddenPanels.length };
	}

	restoreState() {
		this.scrollKeeper.restore();
		const restoredSelection = this.selectionKeeper.apply(this.element);
		const restoredFocus = this.focusKeeper.restore(this.element, this.fallbackElement());
		this.emit('restore', { restoredSelection, restoredFocus: !!restoredFocus });
	}

	// Force a full recomputation after leaving an extreme size or after an
	// external mutation. Bypasses the no-op signature cache exactly once.
	// Call this when code outside the guard mutates the container DOM.
	notifyMutation() {
		if (this.destroyed) return;
		this.externalMutation = true;
		this.invalidate();
	}

	invalidate() {
		if (this.destroyed) return;
		this.appliedSignature = '';
		this.loopLocked = false;
		this.noopPasses = 0;
		this.generation += 1;
		this.queueInput({
			source: 'invalidate',
			mode: null,
			width: null,
			height: null,
			at: this.env.Date.now(),
		});
	}

	// Synchronously run one layout pass; useful when a ResizeObserver is
	// unavailable (test environments, older runtimes).
	runOnce() {
		const measured = this.measure();
		this.queueInput({ source: 'manual', ...measured, at: this.env.Date.now() });
		this.frameScheduler.cancel(this.frameHandle);
		this.runFrame();
	}

	destroy() {
		if (this.destroyed) return;
		this.destroyed = true;
		if (this.frameHandle !== null && this.frameHandle !== undefined) {
			this.frameScheduler.cancel(this.frameHandle);
		}
		if (this.observer) {
			this.observer.disconnect();
		}
		this.pending = null;
		this.scheduled = false;
		this.focusKeeper.destroy();
		this.listeners.clear();
	}
}

// Preserves scroll position relative to an anchored child so layout changes
// do not make the content visibly jump.
export class ScrollKeeper {
	constructor(win) {
		this.win = win;
	}

	capture(scrollables) {
		this.snapshots = scrollables.map((element) => {
			const anchor = this.findAnchor(element);
			const snapshot = {
				element,
				top: element.scrollTop,
				left: element.scrollLeft,
				anchor: null,
			};
			if (anchor) {
				const rect = anchor.getBoundingClientRect();
				const hostRect = element.getBoundingClientRect();
				snapshot.anchor = {
					element: anchor,
					offsetTop: rect.top - hostRect.top,
					offsetLeft: rect.left - hostRect.left,
				};
			}
			return snapshot;
		});
	}

	findAnchor(scrollable) {
		const hostRect = scrollable.getBoundingClientRect();
		const centerY = hostRect.top + hostRect.height / 2;
		const centerX = hostRect.left + hostRect.width / 2;
		const candidates = scrollable.querySelectorAll('[data-anchor-id]');
		let best = null;
		let bestDistance = Number.POSITIVE_INFINITY;
		candidates.forEach((candidate) => {
			const rect = candidate.getBoundingClientRect();
			if (rect.height === 0 || rect.width === 0) return;
			const distance = Math.abs(rect.top + rect.height / 2 - centerY) +
				Math.abs(rect.left + rect.width / 2 - centerX);
			if (distance < bestDistance) {
				bestDistance = distance;
				best = candidate;
			}
		});
		return best;
	}

	restore() {
		if (!this.snapshots) return;
		for (const snapshot of this.snapshots) {
			const { element } = snapshot;
			if (!element.isConnected) continue;
			if (snapshot.anchor && snapshot.anchor.element.isConnected) {
				const rect = snapshot.anchor.element.getBoundingClientRect();
				const hostRect = element.getBoundingClientRect();
				element.scrollTop = element.scrollTop +
					(rect.top - hostRect.top) - snapshot.anchor.offsetTop;
				element.scrollLeft = element.scrollLeft +
					(rect.left - hostRect.left) - snapshot.anchor.offsetLeft;
			} else {
				element.scrollTop = snapshot.top;
				element.scrollLeft = snapshot.left;
			}
			const maxTop = Math.max(0, element.scrollHeight - element.clientHeight);
			const maxLeft = Math.max(0, element.scrollWidth - element.clientWidth);
			element.scrollTop = clamp(element.scrollTop, 0, maxTop);
			element.scrollLeft = clamp(element.scrollLeft, 0, maxLeft);
		}
		this.snapshots = null;
	}
}
