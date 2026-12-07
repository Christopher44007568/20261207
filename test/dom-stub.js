// 最小 DOM 桩：只实现控件依赖的接口，配合 Node 内置 EventTarget/CustomEvent。

export class StubNode extends EventTarget {
  constructor() {
    super();
    this.childNodes = [];
    this.textContent = '';
    this.className = '';
    this.disabled = false;
    this.readOnly = false;
    this.value = '';
    this.attributes = new Map();
  }

  append(...children) {
    for (const child of children) {
      this.childNodes.push(child);
      child.parentNode = this;
    }
  }

 insertBefore(node, reference) {
    const idx = this.childNodes.indexOf(reference);
    if (idx === -1) this.childNodes.push(node);
    else this.childNodes.splice(idx, 0, node);
    node.parentNode = this;
    return node;
  }

  remove() {
    if (this.parentNode) {
      const list = this.parentNode.childNodes;
      const idx = list.indexOf(this);
      if (idx !== -1) list.splice(idx, 1);
      this.parentNode = null;
    }
  }

  querySelectorAll(selector) {
    const out = [];
    const cls = selector.replace(/^\./, '');
    const walk = (nodes) => {
      for (const node of nodes) {
        if (node.className && node.className.split(' ').includes(cls)) out.push(node);
        walk(node.childNodes);
      }
    };
    walk(this.childNodes);
    return out;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  toggleAttribute(name, force) {
    const exists = this.attributes.has(name);
    const next = force === undefined ? !exists : force;
    if (next) this.attributes.set(name, '');
    else this.attributes.delete(name);
    return next;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  dispatch(type, init = {}) {
    this.dispatchEvent(new CustomEvent(type, { bubbles: true, ...init }));
  }
}

export class StubElement extends StubNode {
  constructor(tagName = 'div') {
    super();
    this.tagName = tagName.toUpperCase();
    this.shadowRoot = null;
  }

  attachShadow() {
    this.shadowRoot = new StubNode();
    return this.shadowRoot;
  }
}

// classList 在控件里以 host.element.classList.toggle 形式使用
Object.defineProperty(StubElement.prototype, 'classList', {
  get() {
    const host = this;
    return {
      toggle(cls, force) {
        const set = new Set((host.className || '').split(' ').filter(Boolean));
        const on = force === undefined ? !set.has(cls) : force;
        on ? set.add(cls) : set.delete(cls);
        host.className = [...set].join(' ');
      },
      add(cls) {
        const set = new Set((host.className || '').split(' ').filter(Boolean));
        set.add(cls);
        host.className = [...set].join(' ');
      },
      remove(cls) {
        const set = new Set((host.className || '').split(' ').filter(Boolean));
        set.delete(cls);
        host.className = [...set].join(' ');
      },
      contains(cls) {
        return new Set((host.className || '').split(' ').filter(Boolean)).has(cls);
      },
    };
  },
});

export class StubInput extends StubNode {
  constructor() {
    super();
    this.tagName = 'INPUT';
  }
}

export function installDomGlobals() {
  globalThis.document = {
    createElement(tagName) {
      const node = new StubNode();
      node.tagName = String(tagName).toUpperCase();
      return node;
    },
  };
}

export class StubForm extends StubNode {
  constructor() {
    super();
    this.tagName = 'FORM';
  }
}

export class StubInternals {
  constructor() {
    this.formValue = undefined;
    this.validityFlags = {};
    this.validationMessage = '';
    this.anchor = null;
    this.form = null;
    this.validity = { valid: true, customError: false };
  }

  setFormValue(value) {
    this.formValue = value;
  }

  setValidity(flags, message, anchor) {
    this.validityFlags = flags || {};
    this.validationMessage = message || '';
    this.anchor = anchor || null;
    this.validity = {
      valid: Object.keys(flags || {}).length === 0,
      customError: Boolean(flags && flags.customError),
    };
  }

  checkValidity() {
    return this.validity.valid;
  }

  reportValidity() {
    return this.validity.valid;
  }
}

export function makeHost({ form = null, required = false, initialValue = '' } = {}) {
  const element = new StubElement('tag-input');
  if (required) element.setAttribute('required', '');
  if (initialValue) element.setAttribute('value', initialValue);

  const internals = new StubInternals();
  internals.form = form;

  const listEl = new StubNode();
  const inputEl = new StubInput();
  element.attachShadow();
  element.shadowRoot.append(listEl);
  listEl.append(inputEl);

  const host = {
    element,
    internals,
    refs: { listEl, inputEl, form },
    state: {
      tags: [],
      initialTags: initialValue ? initialValue.split(',').map((s) => s.trim()) : [],
      draft: '',
      composing: false,
      disabled: false,
      readonly: false,
      lastOrigin: 'init',
      validationMessage: '',
    },
    api: null,
    getValue() {
      return host.state.tags.join(',');
    },
    syncFormValue() {
      internals.setFormValue(host.state.tags.join(',') || null);
    },
  };
  return host;
}

export function listenerCount(target, type) {
  // Node 的 EventTarget 不暴露监听器数量，用包装方式统计
  return target.__counts?.[type] ?? 0;
}

// 包装 add/removeEventListener 以统计监听器数量，验证重载后无残留
export function trackListeners(target) {
  if (target.__counts) return target;
  target.__counts = {};
  const originalAdd = target.addEventListener.bind(target);
  const originalRemove = target.removeEventListener.bind(target);
  target.addEventListener = (type, handler, options) => {
    target.__counts[type] = (target.__counts[type] || 0) + 1;
    originalAdd(type, handler, options);
  };
  target.removeEventListener = (type, handler, options) => {
    target.__counts[type] = Math.max(0, (target.__counts[type] || 0) - 1);
    originalRemove(type, handler, options);
  };
  return target;
}
