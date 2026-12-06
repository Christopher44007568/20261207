// SnapEngine drives the horizontal chapter reader.
// DOM access is funneled through small helpers so the same class runs against
// a browser or the lightweight fake DOM used by the Node test suite.

import {
	currentAndNext,
	nearestTarget,
	normalizeOptions,
	recomputeTargets,
	snapStatus,
	stepTarget,
	clampScroll,
} from './geometry.js';
import { createTelemetry, ORIGINS, INPUT_TYPES } from './telemetry.js';
import { createHistory } from './history.js';

const TICK_MS = 90;

export class SnapEngine {
	constructor({ container, chapters = [], options = {}, telemetry, history, timers } = {}) {
		if (!container) throw new Error('SnapEngine requires a scroll container');
		this.container = container;
		this.options = normalizeOptions(options);
		this.chapters = chapters.slice();
		this.targets = [];
		this.snapEnabled = true;
		this.activeChapterId = null;
		this.listeners = new Map();
		this.telemetry = telemetry || createTelemetry();
		this.history = history || createHistory();
		this.timers = timers || defaultTimers();
		this.pendingProgrammatic = null;
		this.lastUserInput = null;
		this.pendingInertia = false;
		this.lastInertiaAt = 0;
		this.settleTimer = null;
		this.lastSettledTarget = null;
		this.boundaryRevision = 0;
		this._onScroll = () => this.handleScroll();
		this.container.addEventListener('scroll', this._onScroll);
		this.recompute({ reason: 'init' });
	}

	// ---- measurement -----------------------------------------------------

	measureBoxes() {
		return this.chapters
			.filter((chapter) => chapter && !chapter.removed)
			.map((chapter) => {
				const element = chapter.element;
				return {
					id: chapter.id,
					offsetLeft: element.offsetLeft,
					offsetWidth: element.offsetWidth,
					offsetHeight: element.offsetHeight,
					viewportWidth: this.container.clientWidth,
					snapable: chapter.snapable !== false,
				};
			});
	}

	// recompute rebuilds snap points from actual element boundaries and
	// invalidates every previously issued target (revision bump).
	recompute({ reason = 'resize', preserveScroll = true } = {}) {
		const previousScroll = this.container.scrollLeft;
		this.boundaryRevision += 1;
		this.targets = recomputeTargets(
			this.measureBoxes(),
			this.container.clientWidth,
			this.options,
		);
		if (preserveScroll) {
			this.container.scrollLeft = clampScroll(
				previousScroll,
				this.maxScroll(),
			);
		}
		this.updateMarkers();
		this.emit('recompute', { reason, revision: this.boundaryRevision, targets: this.targets });
		return this.targets;
	}

	maxScroll() {
		const last = this.targets[this.targets.length - 1];
		if (!last) return 0;
		return Math.max(0, last.right - this.container.clientWidth);
	}

	// ---- state markers ---------------------------------------------------

	updateMarkers() {
		const { current, next } = currentAndNext(this.targets, this.container.scrollLeft);
		this.activeChapterId = current ? current.id : null;
		for (const chapter of this.chapters) {
			if (!chapter.element || !chapter.element.classList) continue;
			chapter.element.classList.toggle('snap-current', current && chapter.id === current.id);
			chapter.element.classList.toggle('snap-next', next && chapter.id === next.id);
		}
		this.emit('markers', { current, next });
		return { current, next };
	}

	getMarkers() {
		return currentAndNext(this.targets, this.container.scrollLeft);
	}

	// ---- scrolling -------------------------------------------------------

	handleScroll(event) {
		const scrollLeft = this.container.scrollLeft;
		this.updateMarkers();
		const status = this.snapEnabled
			? snapStatus(this.targets, scrollLeft, this.options)
			: 'disabled';
		this.emit('scroll', { scrollLeft, status, event });
		this.scheduleSettle(event);
	}

	scheduleSettle(event) {
		if (this.settleTimer) this.timers.clearTimeout(this.settleTimer);
		if (event && event.__inertia) this.pendingInertia = true;
		this.settleTimer = this.timers.setTimeout(() => this.onSettle(), TICK_MS);
	}

	onSettle() {
		this.settleTimer = null;
		if (this.restoring) {
			this.restoring = false;
			this.updateMarkers();
			this.emit('settle', { scrollLeft: this.container.scrollLeft, status: 'restored' });
			return;
		}
		const scrollLeft = this.container.scrollLeft;
		if (this.pendingProgrammatic) {
			const jump = this.pendingProgrammatic;
			this.pendingProgrammatic = null;
			this.finishSnap(jump.input, jump.origin, jump.fromTarget, scrollLeft, false);
			return;
		}
		if (!this.snapEnabled) {
			// While disabled, free resting is normal: no failure, no catch-up.
			this.emit('settle', { scrollLeft, status: 'disabled' });
			return;
		}
		const status = snapStatus(this.targets, scrollLeft, this.options);
		if (status === 'free') {
			this.emit('settle', { scrollLeft, status: 'free' });
			return;
		}
		const input = this.lastUserInput || INPUT_TYPES.WHEEL;
		const inertia = this.pendingInertia;
		this.pendingInertia = false;
		this.finishSnap(input, ORIGINS.GESTURE, this.lastSettledTarget, scrollLeft, inertia);
	}

	finishSnap(input, origin, fromTarget, scrollLeft, inertia) {
		const target = nearestTarget(this.targets, scrollLeft);
		const event = this.telemetry.recordSnap({
			input,
			origin,
			fromTarget: fromTarget ? fromTarget.id : null,
			toTarget: target ? target.id : null,
			scrollLeft,
			inertia,
		});
		if (event) {
			this.lastSettledTarget = target;
			this.emit('snap', { event, target, status: 'on-snap' });
		} else {
			this.emit('snap-deduped', { input, target });
		}
		this.emit('settle', { scrollLeft, status: 'on-snap', target });
		return event;
	}

	// scrollToTarget performs a programmatic jump and books a pending entry so
	// the resulting scroll events are attributed to code, not a user gesture.
	scrollToTarget(target, { input = INPUT_TYPES.API, origin = ORIGINS.PROGRAMMATIC } = {}) {
		if (!target) return null;
		const from = this.getMarkers().current;
		this.pendingProgrammatic = { input, origin, fromTarget: from };
		this.pendingInertia = false;
		this.container.scrollTo({ left: target.x, behavior: 'auto' });
		this.scheduleSettle(null);
		return target;
	}

	jumpBy(delta, input = INPUT_TYPES.KEYBOARD) {
		const current = this.getMarkers().current;
		const fromIndex = current ? current.index : -1;
		const target = stepTarget(this.targets, fromIndex, delta);
		if (!target) return null;
		this.lastUserInput = input;
		// Keyboard moves are user-initiated but executed programmatically;
		// keep the gesture origin while tagging the input channel.
		return this.scrollToTarget(target, { input, origin: ORIGINS.GESTURE });
	}

	keyboardStep(direction) {
		return this.jumpBy(direction * this.options.keyboardStep, INPUT_TYPES.KEYBOARD);
	}

	// ---- enable / disable -----------------------------------------------

	disableSnap() {
		if (!this.snapEnabled) return;
		this.snapEnabled = false;
		this.container.setSnapStrictness ? this.container.setSnapStrictness('none') : null;
		this.emit('snap-disabled', { scrollLeft: this.container.scrollLeft });
	}

	// enableSnap resumes from the nearest current chapter. Scroll performed
	// while disabled is never force-caught-up or logged chapter by chapter.
	enableSnap() {
		if (this.snapEnabled) return;
		this.snapEnabled = true;
		this.container.setSnapStrictness
			? this.container.setSnapStrictness(this.options.strictness || 'proximity')
			: null;
		const target = nearestTarget(this.targets, this.container.scrollLeft);
		if (target) {
			this.scrollToTarget(target, {
				input: INPUT_TYPES.RESUME,
				origin: ORIGINS.PROGRAMMATIC,
			});
		}
		this.emit('snap-enabled', { target });
	}

	// ---- chapter edits ---------------------------------------------------

	deleteChapter(chapterId) {
		const chapter = this.chapters.find((item) => item.id === chapterId);
		if (!chapter) return false;
		this.history.push(this.snapshot(`delete:${chapterId}`));
		chapter.removed = true;
		if (chapter.element && chapter.element.remove) chapter.element.remove();
		this.recompute({ reason: 'delete' });
		return true;
	}

	reorderChapters(orderedIds) {
		const byId = new Map(this.chapters.map((chapter) => [chapter.id, chapter]));
		const reordered = orderedIds
			.map((id) => byId.get(id))
			.filter(Boolean);
		if (reordered.length !== this.chapters.length) {
			throw new Error('reorder must keep every chapter id');
		}
		this.history.push(this.snapshot('reorder'));
		this.chapters = reordered;
		reordered.forEach((chapter, index) => {
			if (chapter.element && chapter.element.setOrder) {
				chapter.element.setOrder(index);
			}
		});
		this.recompute({ reason: 'reorder' });
	}

	// undo restores options, chapter order and scroll position together.
	undo() {
		const state = this.history.pop();
		if (!state) return null;
		this.restoreSnapshot(state);
		this.emit('undo', { state });
		return state;
	}

	snapshot(reason) {
		return {
			options: normalizeOptions(this.options),
			chapterIds: this.chapters.map((chapter) => chapter.id),
			scrollLeft: this.container.scrollLeft,
			activeChapterId: this.activeChapterId,
			snapEnabled: this.snapEnabled,
			reason,
			at: Date.now(),
		};
	}

	restoreSnapshot(state) {
		this.restoring = true;
		this.options = normalizeOptions(state.options);
		const byId = new Map(this.chapters.map((chapter) => [chapter.id, chapter]));
		this.chapters = state.chapterIds
			.map((id) => byId.get(id))
			.filter(Boolean);
		this.chapters.forEach((chapter, index) => {
			chapter.removed = false;
			if (chapter.element && chapter.element.setOrder) {
				chapter.element.setOrder(index);
			}
			if (chapter.element && !chapter.element.parentNode && this.container.appendChild) {
				this.container.appendChild(chapter.element);
			}
		});
		this.snapEnabled = state.snapEnabled !== false;
		this.recompute({ reason: 'undo', preserveScroll: false });
		this.container.scrollTo({ left: state.scrollLeft, behavior: 'auto' });
		this.lastSettledTarget = null;
		this.telemetry.resetInput(INPUT_TYPES.TOUCH);
	}

	updateOptions(patch, { record = true } = {}) {
		if (record) this.history.push(this.snapshot('options'));
		this.options = normalizeOptions({ ...this.options, ...patch });
		this.recompute({ reason: 'options' });
		return this.options;
	}

	// ---- events & lifecycle ---------------------------------------------

	on(event, handler) {
		if (!this.listeners.has(event)) this.listeners.set(event, new Set());
		this.listeners.get(event).add(handler);
		return () => this.listeners.get(event).delete(handler);
	}

	emit(event, payload) {
		const handlers = this.listeners.get(event);
		if (!handlers) return;
		for (const handler of handlers) handler(payload);
	}

	notifyUserInput(input, event) {
		this.lastUserInput = input;
		if (event) event.__snapInput = input;
	}

	notifyInertia(event) {
		if (event) event.__inertia = true;
		this.pendingInertia = true;
		this.lastInertiaAt = Date.now();
	}

	destroy() {
		if (this.settleTimer) this.timers.clearTimeout(this.settleTimer);
		this.container.removeEventListener('scroll', this._onScroll);
		this.listeners.clear();
}
}

function defaultTimers() {
	return {
		setTimeout: (...args) => setTimeout(...args),
		clearTimeout: (...args) => clearTimeout(...args),
	};
}
