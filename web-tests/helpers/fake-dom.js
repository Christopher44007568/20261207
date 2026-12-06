// Minimal DOM stand-in: just enough surface for SnapEngine and dom-adapter.

export class FakeClassList {
	constructor() {
		this._set = new Set();
	}

	toggle(name, force) {
		const shouldAdd = force === undefined ? !this._set.has(name) : force;
		if (shouldAdd) this._set.add(name);
		else this._set.delete(name);
	}

	contains(name) {
		return this._set.has(name);
	}
}

export class FakeElement {
	constructor(tagName = 'div') {
		this.tagName = tagName.toUpperCase();
		this.children = [];
		this.classList = new FakeClassList();
		this.style = {};
		this.dataset = {};
		this.innerHTML = '';
		this.offsetLeft = 0;
		this.offsetWidth = 0;
		this.offsetHeight = 0;
		this.order = 0;
		this.removed = false;
		this._listeners = new Map();
	}

	appendChild(child) {
		this.children.push(child);
		child.parentNode = this;
		return child;
	}

	remove() {
		this.removed = true;
		if (this.parentNode) {
			this.parentNode.children = this.parentNode.children.filter((item) => item !== this);
		}
	}

	setOrder(order) {
		this.order = order;
		this.style.order = String(order);
	}

	addEventListener(type, handler) {
		if (!this._listeners.has(type)) this._listeners.set(type, new Set());
		this._listeners.get(type).add(handler);
	}

	removeEventListener(type, handler) {
		this._listeners.get(type)?.delete(handler);
	}

	dispatch(event) {
		const handlers = this._listeners.get(event.type);
		if (!handlers) return;
		for (const handler of Array.from(handlers)) handler(event);
	}

	querySelectorAll(selector) {
		if (selector === '.chapter') return this.children.slice();
		return [];
	}
}

export class FakeContainer extends FakeElement {
	constructor(clientWidth = 800) {
		super('div');
		this.clientWidth = clientWidth;
		this.scrollLeft = 0;
		this.snapStrictness = 'proximity';
	}

	scrollTo({ left }) {
		const next = Math.max(0, left);
		if (next === this.scrollLeft) return;
		this.scrollLeft = next;
		this.dispatch({ type: 'scroll', target: this });
	}

	setSnapStrictness(value) {
		this.snapStrictness = value;
		this.style.scrollSnapType = value === 'none' ? 'none' : `x ${value}`;
	}
}

export function createManualTimers() {
	const pending = new Map();
	let nextId = 1;
	return {
		setTimeout(fn) {
			const id = nextId++;
			pending.set(id, fn);
			return id;
		},
		clearTimeout(id) {
			pending.delete(id);
		},
		flush() {
			while (pending.size) {
				const [id, fn] = pending.entries().next().value;
				pending.delete(id);
				fn();
			}
		},
		pendingCount: () => pending.size,
	};
}

// layoutChapters assigns deterministic offset geometry, mirroring the Go stub:
// each chapter is width wide and chapters are separated by gap.
export function layoutChapters(chapters, { width = 320, gap = 24, heights = [220, 260, 180] } = {}) {
	chapters.forEach((chapter, index) => {
		chapter.element.offsetLeft = index * (width + gap);
		chapter.element.offsetWidth = width;
		chapter.element.offsetHeight = heights[index % heights.length];
	});
	return chapters;
}

export function makeChapters(count, { width = 320 } = {}) {
	const chapters = [];
	for (let index = 0; index < count; index += 1) {
		const element = new FakeElement('section');
		element.offsetWidth = width;
		chapters.push({
			id: `ch-${String(index + 1).padStart(2, '0')}`,
			index,
			title: `第 ${index + 1} 章`,
			offsetX: index * (width + 24),
			width,
			height: 220,
			snapable: true,
			element,
		});
	}
	layoutChapters(chapters);
	return chapters;
}

export function makeEngineDeps({ clientWidth = 800 } = {}) {
	const container = new FakeContainer(clientWidth);
	const timers = createManualTimers();
	return { container, timers };
}
