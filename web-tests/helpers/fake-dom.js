// Minimal DOM stand-in for dom-adapter tests: enough surface for rendering
// the grid, event blocks, panels and delegated clicks/scroll.

export class FakeClassList {
  constructor() {
    this._set = new Set();
  }
  add(...names) {
    for (const name of names) if (name) this._set.add(name);
  }
  remove(...names) {
    for (const name of names) this._set.delete(name);
  }
  toggle(name, force) {
    const shouldAdd = force === undefined ? !this._set.has(name) : Boolean(force);
    if (shouldAdd) this._set.add(name);
    else this._set.delete(name);
    return shouldAdd;
  }
  contains(name) {
    return this._set.has(name);
  }
}

function matchesSelector(element, selector) {
  const trimmed = selector.trim();
  if (trimmed === '*') return true;
  // Compound selector support: tag#id.class[attr="value"]...
  const tagMatch = /^[a-zA-Z][\w-]*/.exec(trimmed);
  let rest = trimmed;
  if (tagMatch && !trimmed[0].match(/[.#\[]/)) {
    if (element.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = trimmed.slice(tagMatch[0].length);
  }
  const idMatch = /#([\w-]+)/.exec(rest);
  if (idMatch && element.id !== idMatch[1]) return false;
  for (const classMatch of rest.matchAll(/\.([\w-]+)/g)) {
    if (!element.classList.contains(classMatch[1])) return false;
  }
  for (const attrMatch of rest.matchAll(/\[([\w-]+)(?:=["']?([^\]"'"]*)["']?)?\]/g)) {
    const [, attr, value] = attrMatch;
    if (value === undefined) {
      const present = element.hasAttribute?.(attr) || (attr.startsWith('data-') && attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) in element.dataset);
      if (!present) return false;
    } else if (attr.startsWith('data-')) {
      const datasetKey = attr.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
      if (element.dataset[datasetKey] !== value) return false;
    } else if (element.attributes[attr] !== value) {
      return false;
    }
  }
  // No recognized conditions but a plain tag selector was handled above.
  return true;
}

export class FakeElement {
  constructor(tagName = 'div', doc = null) {
    this.tagName = tagName.toUpperCase();
    this.doc = doc;
    this.id = '';
    this.children = [];
    this.parentNode = null;
    this.classList = new FakeClassList();
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this._text = '';
    this.listeners = new Map();
    this.clientWidth = 900;
    this.clientHeight = 600;
    this.scrollLeft = 0;
    this.scrollTop = 0;
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.tabIndex = null;
    this._rect = { width: this.clientWidth, height: this.clientHeight, left: 0, top: 0 };
  }

  get className() {
    return [...this.classList._set].join(' ');
  }
  set className(value) {
    this.classList = new FakeClassList();
    for (const name of String(value || '').split(/\s+/).filter(Boolean)) this.classList.add(name);
  }

  get textContent() {
    const childText = this.children.map((child) => child.textContent).join('');
    return this._text + childText;
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'id') this.id = String(value);
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[key] = String(value);
    }
  }

  getAttribute(name) {
    if (name === 'id') return this.id || null;
    return this.attributes[name] ?? null;
  }

  hasAttribute(name) {
    return name in this.attributes;
  }

  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }

  removeChild(child) {
    this.children = this.children.filter((item) => item !== child);
    child.parentNode = null;
    return child;
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
  }

  removeEventListener(type, handler) {
    this.listeners.get(type)?.delete(handler);
  }

  dispatch(event) {
    const full = { target: this, currentTarget: this, ...event };
    const handlers = this.listeners.get(event.type);
    if (handlers) for (const handler of Array.from(handlers)) handler(full);
    return true;
  }

  click() {
    return this.dispatch({ type: 'click' });
  }

  scrollTo(options = {}) {
    if (typeof options === 'number') {
      this.scrollLeft = options;
    } else {
      if (Number.isFinite(options.left)) this.scrollLeft = options.left;
      if (Number.isFinite(options.top)) this.scrollTop = options.top;
    }
    this.dispatch({ type: 'scroll' });
  }

  focus() {}

  getBoundingClientRect() {
    return { ...this._rect };
  }

  closest(selector) {
    let current = this;
    while (current) {
      if (matchesSelector(current, selector)) return current;
      current = current.parentNode;
    }
    return null;
  }

  _collectAll(out = []) {
    for (const child of this.children) {
      out.push(child);
      child._collectAll(out);
    }
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    // Support simple descendant selectors by matching the last compound and
    // checking ancestry for the preceding path.
    const parts = selector.trim().split(/\s+/);
    const all = this._collectAll();
    if (parts.length === 1) {
      return all.filter((el) => matchesSelector(el, parts[0]));
    }
    const last = parts.at(-1);
    return all.filter((el) => matchesSelector(el, last) && this._hasAncestorMatch(el, parts.slice(0, -1)));
  }

  _hasAncestorMatch(el, path) {
    let current = el.parentNode;
    let depth = path.length - 1;
    while (current && depth >= 0) {
      if (matchesSelector(current, path[depth])) {
        depth -= 1;
        if (depth < 0) return true;
      }
      current = current.parentNode;
    }
    return false;
  }
}

export class FakeDocument {
  constructor() {
    this.registry = new Map();
    this.all = [];
    this.listeners = new Map();
  }

  createElement(tagName) {
    const element = new FakeElement(tagName, this);
    this.all.push(element);
    return element;
  }

  getElementById(id) {
    if (!this.registry.has(id)) {
      const element = new FakeElement('div', this);
      element.id = id;
      this.registry.set(id, element);
      this.all.push(element);
    }
    return this.registry.get(id);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const parts = selector.trim().split(/\s+/);
    if (parts.length === 1) return this.all.filter((el) => matchesSelector(el, parts[0]));
    const last = parts.at(-1);
    return this.all.filter((el) => matchesSelector(el, last));
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
  }
}

// Builds the static skeleton the adapter expects, with #gridCanvas nested in
// #gridScroll so descendant queries and scroll behaviour work.
export function createAdapterSkeleton() {
  const doc = new FakeDocument();
  const app = doc.getElementById('app');
  const gridScroll = doc.getElementById('gridScroll');
  gridScroll.clientWidth = 1100;
  gridScroll.clientHeight = 640;
  const gridCanvas = doc.getElementById('gridCanvas');
  gridScroll.appendChild(gridCanvas);
  app.appendChild(gridScroll);

  const densityGroup = doc.getElementById('densityGroup');
  for (const density of ['compact', 'standard', 'loose']) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'density-btn';
    button.setAttribute('data-density', density);
    button.textContent = density === 'compact' ? '紧凑' : density === 'standard' ? '标准' : '宽松';
    densityGroup.appendChild(button);
  }

  for (const id of [
    'stageSourceValue', 'stageVersionValue', 'stageFailureNodeValue',
    'sourceBanner', 'eventDetail', 'historyList', 'noticeBar',
    'errorPanel', 'errorMessage', 'errorNode', 'dismissErrorBtn',
    'gridStatus', 'stageStateBadge',
  ]) {
    doc.getElementById(id);
  }
  return { doc, app, gridScroll, gridCanvas, densityGroup };
}
