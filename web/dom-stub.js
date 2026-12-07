"use strict";

// Minimal DOM stub sufficient to load app.js logic in plain Node.
// It implements only the surface the viewer uses (no layout engine).

class StubElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this._text = "";
    this.hidden = false;
    this.className = "";
    this.classList = {
      _el: null,
      add(...names) {
        const set = new Set(this._el.className.split(/\s+/).filter(Boolean));
        names.forEach((n) => set.add(n));
        this._el.className = [...set].join(" ");
      },
      remove(...names) {
        const set = new Set(this._el.className.split(/\s+/).filter(Boolean));
        names.forEach((n) => set.delete(n));
        this._el.className = [...set].join(" ");
      },
      contains(name) {
        return this._el.className.split(/\s+/).includes(name);
      },
    };
    this.classList._el = this;
    this.listeners = new Map();
    this.parentElement = null;
    this.scrollTop = 0;
    this.scrollLeft = 0;
  }
  set textContent(v) { this._text = String(v); }
  get textContent() { return this._text; }
  set innerHTML(v) { if (v === "") this.children = []; }
  get innerHTML() { return this._text; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  removeAttribute(name) { this.attributes.delete(name); }
  hasAttribute(name) { return this.attributes.has(name); }
  append(...nodes) {
    nodes.forEach((node) => {
      node.parentElement = this;
      this.children.push(node);
    });
  }
  appendChild(node) { this.append(node); return node; }
  appendFragment(frag) { this.append(...frag.children); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatch(event) {
    event.target = this;
    (this.listeners.get(event.type) || []).forEach((fn) => fn(event));
  }
  focus() { StubDocument.activeElement = this; }
  scrollIntoView() { this._scrolledIntoView = true; }
  closest() { return null; }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  querySelectorAll(selector) {
    const out = [];
    const wantedClass = selector.startsWith(".") ? selector.slice(1).split(".")[0] : null;
    const idMatch = selector.match(/\[data-row-id="(.*?)"\]/);
    const walk = (node) => {
      for (const child of node.children) {
        if (wantedClass && child.className.split(/\s+/).includes(wantedClass)) out.push(child);
        if (idMatch && child.dataset.rowId === idMatch[1]) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

class StubDocumentFragment extends StubElement {
  constructor() { super("#fragment"); }
}

class StubDocument extends StubElement {
  constructor() {
    super("#document");
    this.documentElement = new StubElement("html");
    this.activeElement = null;
    this._ids = new Map();
  }
  getElementById(id) { return this._ids.get(id) || null; }
  registerId(id, node) {
    node.id = id;
    this._ids.set(id, node);
    this.append(node);
  }
  createElement(tag) { return new StubElement(tag); }
  createDocumentFragment() { return new StubDocumentFragment(); }
  querySelectorAll(selector) { return super.querySelectorAll(selector); }
}

function makeEvent(type, extra = {}) {
  const event = { type, target: null, preventDefault() { this.defaultPrevented = true; }, ...extra };
  return event;
}

global.CSS = { escape: (v) => String(v).replace(/"/g, '\\"') };

module.exports = { StubElement, StubDocument, StubDocumentFragment, makeEvent };
