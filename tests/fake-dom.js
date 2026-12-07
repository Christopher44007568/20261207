/* Minimal fake DOM + MutationObserver for Node-based auditor tests. */
'use strict';

let nodeCounter = 0;

class FakeNode {
  constructor(nodeType, name) {
    this.nodeType = nodeType;
    this.nodeName = name || '#node';
    this.childNodes = [];
    this.parentNode = null;
    this.previousSibling = null;
    this.isConnected = false;
    this.ownerDocument = null;
  }

  get _root() {
    let cur = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur;
  }

  _markConnected() {
    const root = this._root;
    const connected = root.__isDocument === true || (root.nodeType === 1 && root.__rootConnected);
    this.isConnected = !!connected;
    this.childNodes.forEach((child) => child._markConnected());
  }
}

class FakeElement extends FakeNode {
  constructor(tagName, doc) {
    super(1, tagName.toUpperCase());
    this.tagName = tagName.toUpperCase();
    this._attrMap = new Map();
    this.id = '';
    this.ownerDocument = doc;
    this.__uid = 'el' + (++nodeCounter);
    this.attributes = {};
  }

  setAttribute(name, value) {
    const oldValue = this._attrMap.has(name) ? this._attrMap.get(name) : null;
    this._attrMap.set(name, String(value));
    this.attributes[name] = String(value);
    if (name === 'id') this.id = String(value);
    scheduleMutation(this, 'attributes', { attributeName: name, oldValue });
  }

  removeAttribute(name) {
    if (!this._attrMap.has(name)) return;
    const oldValue = this._attrMap.get(name);
    this._attrMap.delete(name);
    delete this.attributes[name];
    if (name === 'id') this.id = '';
    scheduleMutation(this, 'attributes', { attributeName: name, oldValue });
  }

  getAttribute(name) {
    return this._attrMap.has(name) ? this._attrMap.get(name) : null;
  }

  appendChild(child) {
    return this.insertChild(child, this.childNodes.length);
  }

  insertChild(child, index) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(index, 0, child);
    child.previousSibling = index > 0 ? this.childNodes[index - 1] : null;
    if (index + 1 < this.childNodes.length) {
      this.childNodes[index + 1].previousSibling = child;
    }
    this._markConnected();
    scheduleMutation(this, 'childList', { addedNodes: [child], removedNodes: [] });
    return child;
  }

  removeChild(child) {
    const index = this.childNodes.indexOf(child);
    if (index < 0) throw new Error('not a child');
    this.childNodes.splice(index, 1);
    if (this.childNodes[index]) {
      this.childNodes[index].previousSibling = index > 0 ? this.childNodes[index - 1] : null;
    }
    child.parentNode = null;
    child.isConnected = false;
    scheduleMutation(this, 'childList', { addedNodes: [], removedNodes: [child] });
    return child;
  }

  querySelector(selector) {
    const match = /\[data-audit-node-id="([^"]+)"\]/.exec(selector);
    if (!match) return null;
    const wanted = match[1];
    let found = null;
    const walk = (node) => {
      if (found) return;
      if (node.nodeType === 1 && node.isConnected !== false &&
          node.getAttribute('data-audit-node-id') === wanted) {
        found = node;
        return;
      }
      node.childNodes.forEach(walk);
    };
    walk(this);
    return found;
  }

 createElement(tag) {
    return new FakeElement(tag, this.ownerDocument || this);
  }
}

class FakeDocument {
  constructor() {
    this.__isDocument = true;
    this.nodeType = 9;
  }
  createElement(tag) {
    return new FakeElement(tag, this);
  }
}

const pendingBatches = new Map();
const activeObservers = new Set();

function scheduleMutation(target, type, extra) {
  if (type === 'attributes' && extra.attributeName === 'data-audit-node-id') return;
  const record = Object.assign({ target, type, at: Date.now() }, extra);
  for (const observer of activeObservers) {
    if (!observer.__observing) continue;
    if (!observer.__watches(target, type)) continue;
    const activeAuditor = globalThis.__activeAuditor;
    if (activeAuditor && activeAuditor._selfGuard > 0) continue;
    if (activeAuditor && typeof activeAuditor.captureSource === 'function') {
      let key = null;
      if (type === 'attributes') {
        key = 'attr:' + activeAuditor._existingNodeId(target) + ':' + extra.attributeName;
      } else if (extra.addedNodes && extra.addedNodes.length) {
        const added = extra.addedNodes[0];
        key = 'add:' + activeAuditor._nodeToken(added);
      } else if (extra.removedNodes && extra.removedNodes.length) {
        key = 'remove:' + activeAuditor._existingNodeId(extra.removedNodes[0]);
      }
      activeAuditor.captureSource(record, key);
    }
    let batch = pendingBatches.get(observer);
    if (!batch) {
      batch = [];
      pendingBatches.set(observer, batch);
      Promise.resolve().then(() => flushObserver(observer));
    }
    batch.push(record);
  }
}

function flushObserver(observer) {
  const batch = pendingBatches.get(observer) || [];
  pendingBatches.delete(observer);
  if (observer.__observing && batch.length) observer.__callback(batch.slice());
}

class FakeMutationObserver {
  constructor(callback) {
    this.__callback = callback;
    this.__observing = false;
    this.__target = null;
    this.__options = {};
    activeObservers.add(this);
  }

  observe(target, options) {
    this.__target = target;
    this.__options = options || {};
    this.__observing = true;
  }

  disconnect() {
    this.__observing = false;
    pendingBatches.delete(this);
  }

  __watches(target, type) {
    if (type === 'attributes' && !this.__options.attributes) return false;
    if (type === 'childList' && !this.__options.childList) return false;
    let cur = target;
    while (cur) {
      if (cur === this.__target) return true;
      if (!this.__options.subtree) break;
      cur = cur.parentNode;
    }
    return false;
  }
}

function install(globalObj) {
  globalObj.MutationObserver = FakeMutationObserver;
  globalObj.WeakMap = WeakMap;
  globalObj.document = new FakeDocument();
  globalObj.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalObj.cancelAnimationFrame = (id) => clearTimeout(id);
  globalObj.performance = { now: () => Date.now() };
  globalObj.__auditHostCaptures = true;
}

module.exports = { FakeElement, FakeDocument, FakeMutationObserver, install, activeObservers };
