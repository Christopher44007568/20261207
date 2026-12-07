// Minimal fake DOM + ResizeObserver + frame clock. It implements only the
// surface used by the layout guard, keeping tests dependency-free.

export class FakeElement {
	constructor(tag = 'div', doc = null) {
		this.tagName = tag.toUpperCase();
		this.doc = doc;
		this.children = [];
		this.parentElement = null;
		this.attributes = new Map();
		this.classList = new ClassList(this);
		this.dataset = {};
		this.style = {};
		this._rect = { width: 1000, height: 800, top: 0, left: 0, right: 1000, bottom: 800 };
		this.scrollTop = 0;
		this.scrollLeft = 0;
		this.scrollHeight = 1200;
		this.scrollWidth = 1200;
		this.clientHeight = this._rect.height;
		this.clientWidth = this._rect.width;
		this.isConnected = true;
		this.id = '';
		this.eventListeners = new Map();
	}

	setRect(rect) {
		this._rect = { ...this._rect, ...rect };
		if (rect.width !== undefined) this._rect.right = this._rect.left + rect.width;
		if (rect.height !== undefined) this._rect.bottom = this._rect.top + rect.height;
		this.clientWidth = this._rect.width;
		this.clientHeight = this._rect.height;
	}

	getBoundingClientRect() {
		return { ...this._rect };
	}

	appendChild(child) {
		child.parentElement?.removeChild(child);
		child.parentElement = this;
		child.doc = this.doc;
		this.children.push(child);
		return child;
	}

	removeChild(child) {
		const index = this.children.indexOf(child);
		if (index >= 0) {
			this.children.splice(index, 1);
			child.parentElement = null;
		}
		return child;
	}

	contains(node) {
		let current = node;
		while (current) {
			if (current === this) return true;
			current = current.parentElement;
		}
		return false;
	}

	setAttribute(name, value) {
		this.attributes.set(name, String(value));
		if (name === 'id') this.id = String(value);
		if (name === 'hidden') this._hidden = true;
	}

	getAttribute(name) {
		return this.attributes.has(name) ? this.attributes.get(name) : null;
	}

	hasAttribute(name) {
		return this.attributes.has(name);
	}

	toggleAttribute(name, force) {
		const shouldHave = force ?? !this.attributes.has(name);
		if (shouldHave) this.setAttribute(name, '');
		else this.removeAttribute(name);
		return shouldHave;
	}

	removeAttribute(name) {
		this.attributes.delete(name);
		if (name === 'id') this.id = '';
	}

	matches(selector) {
		return matchesSelector(this, selector);
	}

	querySelector(selector) {
		return this.querySelectorAll(selector)[0] || null;
	}

	querySelectorAll(selector) {
		const result = [];
		walk(this, (node) => {
			if (node !== this && matchesSelector(node, selector)) result.push(node);
		});
		return result;
	}

	addEventListener(type, handler) {
		if (!this.eventListeners.has(type)) this.eventListeners.set(type, new Set());
		this.eventListeners.get(type).add(handler);
	}

	removeEventListener(type, handler) {
		this.eventListeners.get(type)?.delete(handler);
	}

	dispatch(type, event) {
		this.eventListeners.get(type)?.forEach((handler) => handler(event));
	}

	focus(options = {}) {
		this._focusOptions = options;
		if (this.doc) this.doc.activeElement = this;
	}

	blur() {
		if (this.doc?.activeElement === this) this.doc.activeElement = this.doc.body;
	}
}

class ClassList {
	constructor(element) {
		this.element = element;
		this.set = new Set();
	}

	add(...names) {
		names.forEach((name) => this.set.add(name));
	}

	remove(...names) {
		names.forEach((name) => this.set.delete(name));
	}

	toggle(name, force) {
		const shouldHave = force ?? !this.set.has(name);
		shouldHave ? this.add(name) : this.remove(name);
		return shouldHave;
	}

	contains(name) {
		return this.set.has(name);
	}
}

function walk(element, visit) {
	for (const child of element.children) {
		visit(child);
		walk(child, visit);
	}
}

function matchesSelector(element, selector) {
	for (const part of selector.split(',').map((token) => token.trim())) {
		if (part.startsWith('[') && part.endsWith(']')) {
			const attr = part.slice(1, -1).split('=');
			const name = attr[0];
			if (attr.length === 1 && element.hasAttribute(name)) return true;
			if (attr.length === 2 && element.getAttribute(name) === attr[1].replaceAll('"', '')) {
				return true;
			}
		}
		if (part.startsWith('.') && element.classList.contains(part.slice(1))) return true;
		if (part.startsWith('#') && element.id === part.slice(1)) return true;
		if (part === element.tagName.toLowerCase()) return true;
	}
	return false;
}

export class FakeDocument {
	constructor() {
		this.body = new FakeElement('body', this);
		this.activeElement = this.body;
		this.listeners = new Map();
	}

	createElement(tag) {
		return new FakeElement(tag, this);
	}

	getElementById(id) {
		let found = null;
		walk(this.body, (node) => {
			if (node.id === id) found = node;
		});
		return found;
	}

	addEventListener(type, handler, capture) {
		const key = `${type}:${Boolean(capture)}`;
		if (!this.listeners.has(key)) this.listeners.set(key, new Set());
		this.listeners.get(key).add(handler);
	}

	removeEventListener(type, handler, capture) {
		this.listeners.get(`${type}:${Boolean(capture)}`)?.delete(handler);
	}

	dispatch(type, event) {
		this.listeners.forEach((handlers, key) => {
			if (key.startsWith(`${type}:`)) handlers.forEach((handler) => handler(event));
		});
	}
}

export class FakeResizeObserver {
	static instances = [];

	constructor(callback) {
		this.callback = callback;
		this.targets = new Set();
		this.disconnected = false;
		FakeResizeObserver.instances.push(this);
	}

	observe(target) {
		this.targets.add(target);
	}

	unobserve(target) {
		this.targets.delete(target);
	}

	disconnect() {
		this.disconnected = true;
	}

	deliver(target, width, height) {
		if (!this.targets.has(target)) return;
		target.setRect({ width, height });
		this.callback([{
			target,
			contentRect: { width, height, top: 0, left: 0 },
		}], this);
	}

	static reset() {
		FakeResizeObserver.instances = [];
	}
}

export function createEnv() {
	const doc = new FakeDocument();
	const queue = [];
	const win = {
		document: doc,
		Date,
		ResizeObserver: FakeResizeObserver,
		requestAnimationFrame: (callback) => {
			queue.push(callback);
			return queue.length;
		},
		cancelAnimationFrame: (handle) => {
			delete queue[handle - 1];
		},
	};
	win.flushFrames = () => {
		const pending = queue.filter(Boolean);
		queue.length = 0;
		pending.forEach((callback) => callback());
	};
	win.queueLength = () => queue.filter(Boolean).length;
	return { win, doc };
}
