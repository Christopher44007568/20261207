// Minimal DOM stub: just enough surface for <lifecycle-widget> to run its
// lifecycle logic under plain Node (no browser available in this env).

export class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.textContent = "";
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this._ownerDocument = null;
  }
  get isConnected() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node._connectedToDocument === true;
  }
  get ownerDocument() {
    return this._ownerDocument;
  }
  append(child) {
    child.parentElement = this;
    child._ownerDocument = this._ownerDocument;
    this.children.push(child);
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  closest() {
    return null;
  }
  querySelector() {
    return new FakeElement();
  }
  setAttribute() {}
}

export class FakeDocument {
  constructor(defaultView) {
    this.defaultView = defaultView;
    this.body = new FakeElement("body");
    this.body._connectedToDocument = true;
    this.body._ownerDocument = this;
    this._listeners = new EventTarget();
  }
  addEventListener(...args) {
    this._listeners.addEventListener(...args);
  }
  adoptNode(el) {
    el._ownerDocument = this;
    return el;
  }
}

export class FakeWindow extends EventTarget {
  constructor() {
    super();
    this.innerWidth = 1024;
    this.innerHeight = 768;
    this.timers = new Map();
    this._nextTimer = 1;
  }
  setInterval(fn, ms) {
    const id = this._nextTimer++;
    this.timers.set(id, { fn, ms, cleared: false, kind: "interval" });
    return id;
  }
  setTimeout(fn, ms) {
    const id = this._nextTimer++;
    this.timers.set(id, { fn, ms, cleared: false, kind: "timeout" });
    return id;
  }
  clearTimeout(id) {
    const t = this.timers.get(id);
    if (t) t.cleared = true;
  }
  clearInterval(id) {
    this.clearTimeout(id);
  }
  // Test helper: invoke a timer callback as if it fired late.
  fireTimer(id) {
    const t = this.timers.get(id);
    if (t && !t.cleared) t.fn();
  }
}

export class FakeObserver {
  constructor(callback) {
    this.callback = callback;
    this.observing = false;
    this.disconnectCount = 0;
  }
  observe() {
    this.observing = true;
  }
  disconnect() {
    this.observing = false;
    this.disconnectCount += 1;
  }
}

export function installDomStub() {
  const mainWindow = new FakeWindow();
  const mainDocument = new FakeDocument(mainWindow);
  const observerLog = [];

  globalThis.document = mainDocument;
  globalThis.MutationObserver = class extends FakeObserver {
    constructor(cb) {
      super(cb);
      observerLog.push({ kind: "mutation", observer: this });
    }
  };
  globalThis.ResizeObserver = class extends FakeObserver {
    constructor(cb) {
      super(cb);
      observerLog.push({ kind: "resize", observer: this });
    }
  };
  globalThis.customElements = { define() {} };
  globalThis.fetchCalls = [];
  globalThis.fetch = async (url, opts) => {
    globalThis.fetchCalls.push({ url, body: opts?.body });
    return { ok: true };
  };
  return { mainWindow, mainDocument, observerLog };
}
