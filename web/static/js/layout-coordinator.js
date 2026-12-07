import { LayoutGuard, LayoutConflictError } from './layout-guard.js';

// Manages several LayoutGuard instances sharing one animation-frame clock so
// that a window drag producing many ResizeObserver deliveries results in one
// batched measurement pass per container per frame.
export class LayoutCoordinator {
	constructor(win = globalThis) {
		this.win = win;
		this.guards = new Map();
		this.frameHandle = null;
		this.queued = new Set();
		this.listeners = new Map();
		this.runFrame = this.runFrame.bind(this);
	}

	observe(element, options = {}) {
		if (this.guards.has(element)) return this.guards.get(element);

		const frameScheduler = {
			schedule: () => {
				this.enqueue(guard);
				return guard;
			},
			cancel: () => this.dequeue(guard),
		};

		const guard = new LayoutGuard(element, {
			...options,
			env: this.win,
			frameScheduler,
		});
		this.forwardEvents(guard);
		this.guards.set(element, guard);
		return guard;
	}

	forwardEvents(guard) {
		for (const name of ['layout', 'noop', 'conflict', 'loop', 'restore',
			'late-entry-ignored']) {
			guard.on(name, (event) => {
				this.emit(name, { ...event, guard, element: guard.element });
			});
		}
	}

	enqueue(guard) {
		this.queued.add(guard);
		if (this.frameHandle === null) {
			this.frameHandle = this.win.requestAnimationFrame(this.runFrame);
		}
	}

	dequeue(guard) {
		this.queued.delete(guard);
		if (this.queued.size === 0 && this.frameHandle !== null) {
			this.win.cancelAnimationFrame(this.frameHandle);
			this.frameHandle = null;
		}
	}

	runFrame() {
		this.frameHandle = null;
		const batch = Array.from(this.queued);
		this.queued.clear();

		const failures = [];
		for (const guard of batch) {
			if (guard.destroyed) continue;
			try {
				guard.runFrame();
			} catch (error) {
				failures.push(error);
			}
		}
		if (failures.length > 0) {
			// Conflicts are never swallowed: the first failure is rethrown and
			// every failure is emitted with its owning guard.
			for (const [index, error] of failures.entries()) {
				this.emit('conflict', { error, guard: batch[index] });
			}
			throw failures[0];
		}
		this.emit('frame', { count: batch.length });
	}

	flush() {
		if (this.frameHandle !== null) {
			this.win.cancelAnimationFrame(this.frameHandle);
			this.runFrame();
		}
	}

	on(event, handler) {
		if (!this.listeners.has(event)) this.listeners.set(event, new Set());
		this.listeners.get(event).add(handler);
		return this;
	}

	emit(name, detail) {
		this.listeners.get(name)?.forEach((handler) => handler({ type: name, ...detail }));
	}

	destroy() {
		if (this.frameHandle !== null) {
			this.win.cancelAnimationFrame(this.frameHandle);
			this.frameHandle = null;
		}
		for (const guard of this.guards.values()) {
			guard.destroy();
		}
		this.guards.clear();
		this.queued.clear();
		this.listeners.clear();
	}
}

export { LayoutConflictError };
