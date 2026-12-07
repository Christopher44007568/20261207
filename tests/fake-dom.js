// Minimal DOM stub implementing just enough surface for the slot engine
// tests. It mirrors the adapter contract used by the real browser code.

let nodeSeq = 0;

export class FakeElement extends globalThis.HTMLElement {
  constructor(tag, doc) {
    super();
    this.tagName = tag.toUpperCase();
    this.doc = doc;
    this.attributes = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this._text = '';
    this.id = ++nodeSeq;
    this.selectionStart = null;
    this.selectionEnd = null;
    this.focused = false;
    this._shadowRoot = null;
    this.eventListeners = new Map();
  }

  get textContent() {
    if (this.childNodes.length) {
      return this.childNodes.map((child) => child.textContent).join('');
    }
    return this._text;
  }

  set textContent(value) {
    this.childNodes = [];
    this._text = String(value);
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  get shadowRoot() {
    return this._shadowRoot;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  appendChild(child) {
    if (child.parentNode) {
      const idx = child.parentNode.childNodes.indexOf(child);
      if (idx >= 0) {
        child.parentNode.childNodes.splice(idx, 1);
      }
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(node) {
    if (node === this) {
      return true;
    }
    return this.childNodes.some((child) => child instanceof FakeElement && child.contains(node));
  }

  attachShadow() {
    this._shadowRoot = new FakeElement('#shadow-root', this.doc);
    this._shadowRoot.host = this;
    return this._shadowRoot;
  }

  getRootNode() {
    return this.doc;
  }

  focus() {
    if (this.doc.activeElement) {
      this.doc.activeElement.focused = false;
    }
    this.focused = true;
    this.doc.activeElement = this;
  }

  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }

  addEventListener(type, fn) {
    if (!this.eventListeners.has(type)) {
      this.eventListeners.set(type, []);
    }
    this.eventListeners.get(type).push(fn);
  }

  dispatchEvent(event) {
    let node = this;
    while (node) {
      const listeners = node.eventListeners
        ? node.eventListeners.get(event.type) || []
        : [];
      for (const fn of listeners) {
        fn.call(node, event);
      }
      if (!event.bubbles) {
        break;
      }
      node = node.parentNode;
    }
    return true;
  }

  // Supports tag, [attr] and tag[attr="value"] selectors used by the engine.
  querySelector(selector) {
    const match = (node) => {
      const tagMatch = /^[a-z-]+/i.exec(selector);
      const attrMatch = /\[([^=]+)(?:="([^"]*)")?\]/.exec(selector);
      if (tagMatch && node.tagName !== tagMatch[0].toUpperCase()) {
        return false;
      }
      if (attrMatch) {
        const [, name, value] = attrMatch;
        if (!node.attributes.has(name)) {
          return false;
        }
        if (value !== undefined && node.getAttribute(name) !== value) {
          return false;
        }
      }
      return true;
    };
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child instanceof FakeElement) {
          if (match(child)) {
            return child;
          }
          const deeper = walk(child);
          if (deeper) {
            return deeper;
          }
        }
      }
      return null;
    };
    return walk(this);
  }
}

export class FakeTextNode {
  constructor(text) {
    this.textContent = String(text);
    this.parentNode = null;
  }
}

export function createFakeDocument() {
  const doc = {
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    createTextNode(text) {
      return new FakeTextNode(text);
    },
  };
  return doc;
}

// Adapter shaped exactly like createDomAdapter but backed by the fake DOM.
export function createFakeAdapter(doc) {
  return {
    createElement: (tag) => doc.createElement(tag),
    createTextNode: (text) => doc.createTextNode(text),
    appendChild: (parent, child) => parent.appendChild(child),
    removeChild: (parent, child) => parent.removeChild(child),
    clearChildren: (node) => {
      while (node.firstChild) {
        node.removeChild(node.firstChild);
      }
    },
    setText: (node, text) => {
      node.textContent = text;
    },
    attr: (node, name, value) => (value === undefined
      ? node.getAttribute(name)
      : node.setAttribute(name, value)),
    slotAttr(node, value) {
      if (!node || !node.getAttribute) {
        return null;
      }
      if (value === undefined) {
        return node.getAttribute('slot');
      }
      node.setAttribute('slot', value);
    },
    focusAttr: (node, value) => node.setAttribute('data-focus-id', value),
    focus: (node) => node.focus(),
    isDescendant: (ancestor, node) => ancestor.contains(node),
    getActiveElement: () => doc.activeElement,
    queryByFocusId: (root, focusId) => root.querySelector(`[data-focus-id="${focusId}"]`),
    selectionStart: (node) => node.selectionStart,
    selectionEnd: (node) => node.selectionEnd,
    setSelection: (node, start, end) => node.setSelectionRange(start, end),
    textLength: (node) => (node.textContent || '').length,
    attachShadow: (host) => host.attachShadow(),
  };
}
