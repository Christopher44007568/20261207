// Minimal DOM stub covering exactly the surface used by ContentComponent.
// It intentionally models shadow roots, declarative templates and focus so
// the full component lifecycle is testable without a browser.

export class StubEvent {
	constructor(type, init = {}) {
		this.type = type;
		this.bubbles = Boolean(init.bubbles);
		this.composed = Boolean(init.composed);
		this.detail = init.detail ?? {};
		this.defaultPrevented = false;
	}

	preventDefault() {
		this.defaultPrevented = true;
	}
}

export class StubElement {
	constructor(tagName = 'div', ownerDocument = null) {
		this.tagName = tagName.toUpperCase();
		this.ownerDocument = ownerDocument;
		this.children = [];
		this.attributes = new Map();
		this.listeners = new Map();
		this.shadowRoot = null;
		this.textContent = '';
		this.innerHTML = '';
		this.value = '';
		this.rows = 0;
		this.type = '';
		this.focused = false;
		this.selectionStart = null;
		this.selectionEnd = null;
	}

	setAttribute(name, value) {
		this.attributes.set(name, String(value));
	}

	getAttribute(name) {
		return this.attributes.has(name) ? this.attributes.get(name) : null;
	}

	removeAttribute(name) {
		this.attributes.delete(name);
	}

	append(...nodes) {
		nodes.forEach((node) => {
			node.parentNode = this;
			this.children.push(node);
		});
	}

	replaceChildren(...nodes) {
		this.children = [];
		this.innerHTML = '';
		this.append(...nodes);
	}

	replaceWith(node) {
		if (!this.parentNode) {
			return;
		}
		const siblings = this.parentNode.children;
		const index = siblings.indexOf(this);
		siblings.splice(index, 1, node);
		node.parentNode = this.parentNode;
		this.parentNode = null;
	}

	cloneNode(deep) {
		const clone = new StubElement(this.tagName, this.ownerDocument);
		this.attributes.forEach((value, name) => clone.setAttribute(name, value));
		if (deep) {
			this.children.forEach((child) => clone.append(child.cloneNode(true)));
		}
		return clone;
	}

	attachShadow(init) {
		if (this.shadowRoot) {
			throw new Error('Shadow root already exists');
		}
		this.shadowRoot = new StubShadowRoot(init.mode, this.ownerDocument);
		this.shadowRoot.host = this;
		return this.shadowRoot;
	}

	addEventListener(type, handler) {
		if (!this.listeners.has(type)) {
			this.listeners.set(type, new Set());
		}
		this.listeners.get(type).add(handler);
	}

	removeEventListener(type, handler) {
		this.listeners.get(type)?.delete(handler);
	}

	dispatchEvent(event) {
		this.listeners.get(event.type)?.forEach((handler) => handler(event));
		if (event.bubbles && this.parentNode?.dispatchEvent) {
			this.parentNode.dispatchEvent(event);
		}
		return true;
	}

	focus() {
		this.focused = true;
		if (this.ownerDocument) {
			this.ownerDocument.activeElement = this;
		}
	}

	setSelectionRange(start, end) {
		this.selectionStart = start;
		this.selectionEnd = end;
	}

	querySelector(selector) {
		return this.querySelectorAll(selector)[0] ?? null;
	}

	querySelectorAll(selector) {
		const part = selector.match(/data-part="([^"]+)"/)?.[1];
		if (!part) {
			return [];
		}
		const matches = [];
		const walk = (node) => {
			node.children.forEach((child) => {
				if (child.getAttribute?.('data-part') === part) {
					matches.push(child);
				}
				walk(child);
			});
		};
		walk(this);
		return matches;
	}
}

export class StubShadowRoot extends StubElement {
	constructor(mode, ownerDocument) {
		super('#shadow-root', ownerDocument);
		this.mode = mode;
	}
}

export function createStubDocument() {
	const document_ = {
		activeElement: null,
		createElement(tagName) {
			return new StubElement(tagName, document_);
		},
	};
	return document_;
}
