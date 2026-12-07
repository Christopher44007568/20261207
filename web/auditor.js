/*
 * DOMAuditor — local MutationObserver-based DOM change auditor.
 * Plain script (no module imports) so the page also runs from file://.
 */
(function (global) {
  'use strict';

  var ID_ATTR = 'data-audit-node-id';
  var DEFAULT_NOTIFY_MS = 120;
  var SOURCE_TTL_MS = 1000;

  function nowTs() {
    return (global.performance && global.performance.now) ? global.performance.now() : Date.now();
  }

  function DOMAuditor(target, options) {
    if (!target || target.nodeType !== 1) {
      throw new TypeError('DOMAuditor requires an Element target');
    }
    options = options || {};
    this._target = target;
    this._observeOptions = {
      childList: true,
      subtree: options.subtree !== false,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: options.attributeFilter || null
    };
    this._idAttribute = options.idAttribute || ID_ATTR;
    this._notifyMs = options.notifyMs != null ? options.notifyMs : DEFAULT_NOTIFY_MS;
    this._listener = options.onChange || null;

    this._observer = null;
    this._destroyed = false;
    this._paused = false;
    this._selfGuard = 0;
    this._seq = 0;
    this._nodeSeq = 0;
    this._nodeIds = new global.WeakMap();
    this._tokens = new global.WeakMap();
    this._records = [];
    this._runs = [];
    this._filter = { types: null, attributeName: null, source: null };

    this._sourceStack = [];
    this._actionRing = [];
    this._notifyTimer = null;
    this._dirty = false;
    this._listeners = Object.create(null);
  }

  DOMAuditor.prototype.on = function (event, fn) {
    (this._listeners[event] = this._listeners[event] || []).push(fn);
    return this;
  };

  DOMAuditor.prototype.off = function (event, fn) {
    var list = this._listeners[event];
    if (!list) return this;
    this._listeners[event] = list.filter(function (cb) { return cb !== fn; });
    return this;
  };

  DOMAuditor.prototype.emit = function (event, payload) {
    var list = this._listeners[event] || [];
    for (var i = 0; i < list.length; i++) {
      try { list[i](payload); } catch (err) { /* listener isolation */ }
    }
  };

  DOMAuditor.prototype._self = function (fn) {
    this._selfGuard++;
    try { return fn.call(this); } finally { this._selfGuard--; }
  };

  DOMAuditor.prototype._nodeId = function (node) {
    if (!node || node.nodeType !== 1) return null;
    var id = this._nodeIds.get(node);
    if (!id) {
      id = 'n' + (++this._nodeSeq);
      this._nodeIds.set(node, id);
      try { node.setAttribute(this._idAttribute, id); } catch (e) { /* detached */ }
    }
    return id;
  };

  DOMAuditor.prototype._existingNodeId = function (node) {
    if (!node || node.nodeType !== 1) return null;
    var id = this._nodeIds.get(node);
    if (id) return id;
    return node.getAttribute ? node.getAttribute(this._idAttribute) : null;
  };

  DOMAuditor.prototype._nodeToken = function (node) {
    if (!node || node.nodeType !== 1) return 'new';
    var token = this._tokens.get(node);
    if (!token) {
      token = 't' + (++this._nodeSeq);
      this._tokens.set(node, token);
    }
    return token;
  };

  DOMAuditor.prototype._describe = function (node) {
    if (!node || node.nodeType !== 1) return { id: null, name: '#unknown', path: '' };
    var id = this._nodeId(node);
    var name = node.tagName ? node.tagName.toLowerCase() : '#unknown';
    if (node.id) name += '#' + node.id;
    var pathParts = [];
    var cur = node;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 6 && cur !== this._target.parentNode) {
      var part = cur.tagName ? cur.tagName.toLowerCase() : '#node';
      if (cur.id) part += '#' + cur.id;
      pathParts.unshift(part);
      cur = cur.parentNode;
      depth++;
    }
    return { id: id, name: name, path: pathParts.join(' > ') };
  };

  DOMAuditor.prototype._attrSnapshot = function (node) {
    var snap = {};
    if (!node || !node.attributes) return snap;
    if (typeof node.attributes.length === 'number') {
      for (var i = 0; i < node.attributes.length; i++) {
        var attr = node.attributes[i];
        snap[attr.name] = attr.value;
      }
    } else {
      for (var name in node.attributes) {
        if (Object.prototype.hasOwnProperty.call(node.attributes, name)) {
          snap[name] = node.attributes[name];
        }
      }
    }
    return snap;
  };

  DOMAuditor.prototype.withSource = function (label, fn) {
    var entry = { label: String(label || 'anonymous'), until: nowTs() + SOURCE_TTL_MS };
    this._sourceStack.push(entry);
    try { return fn(); } finally {
      var idx = this._sourceStack.indexOf(entry);
      if (idx >= 0) this._sourceStack.splice(idx, 1);
    }
  };

  DOMAuditor.prototype._currentSource = function () {
    var t = nowTs();
    while (this._sourceStack.length && this._sourceStack[0].until < t) {
      this._sourceStack.shift();
    }
    if (this._sourceStack.length) return this._sourceStack[this._sourceStack.length - 1].label;
    var pending = this._actionRing.find(function (action) { return action.used !== true; });
    if (pending) {
      pending.used = true;
      return pending.source;
    }
    return 'external/unknown';
  };

  DOMAuditor.prototype._sourceForKey = function (key) {
    var t = nowTs();
    while (this._sourceStack.length && this._sourceStack[0].until < t) {
      this._sourceStack.shift();
    }
    if (this._sourceStack.length) return this._sourceStack[this._sourceStack.length - 1].label;
    for (var i = this._actionRing.length - 1; i >= 0; i--) {
      var action = this._actionRing[i];
      if (!action.used && action.key === key) {
        action.used = true;
        return action.source;
      }
    }
    return this._currentSource();
  };

  // Called by DOM method hooks at the exact synchronous instant of the
  // mutation, preserving per-mutation attribution despite batched delivery.
  DOMAuditor.prototype.captureSource = function (detail, key) {
    if (this._selfGuard > 0) return;
    var t = nowTs();
    while (this._sourceStack.length && this._sourceStack[0].until < t) {
      this._sourceStack.shift();
    }
    var source = this._sourceStack.length
      ? this._sourceStack[this._sourceStack.length - 1].label
      : 'external/unknown';
    var ttl = t - SOURCE_TTL_MS;
    while (this._actionRing.length && this._actionRing[0].at < ttl) {
      this._actionRing.shift();
    }
    this._actionRing.push({ source: source, detail: detail || null, key: key || null, at: t });
    if (this._actionRing.length > 200) this._actionRing.shift();
  };

  DOMAuditor.prototype._scheduleNotify = function () {
    this._dirty = true;
    if (this._paused || this._notifyTimer) return;
    var self = this;
    var schedule = global.requestAnimationFrame || function (cb) { return global.setTimeout(cb, self._notifyMs); };
    this._notifyTimer = schedule(function () {
      self._notifyTimer = null;
      if (self._dirty) {
        self._dirty = false;
        self.emit('change', { paused: self._paused, count: self._records.length });
        if (self._listener) self._listener(self._records.length);
      }
    });
  };

  DOMAuditor.prototype.start = function () {
    if (this._destroyed) throw new Error('auditor has been destroyed');
    if (this._observer) return this;
    var Ctor = global.MutationObserver || global.WebKitMutationObserver;
    if (!Ctor) throw new Error('MutationObserver is not available in this environment');
    var self = this;
    this._observer = new Ctor(function (mutations) { self._handleMutations(mutations); });
    this._installSourceHooks();
    this._self(function () {
      this._nodeId(this._target);
      var options = {
        childList: this._observeOptions.childList,
        subtree: this._observeOptions.subtree,
        attributes: this._observeOptions.attributes,
        attributeOldValue: this._observeOptions.attributeOldValue
      };
      if (this._observeOptions.attributeFilter) {
        options.attributeFilter = this._observeOptions.attributeFilter;
      }
      this._observer.observe(this._target, options);
    });
    return this;
  };

  DOMAuditor.prototype._installSourceHooks = function () {
    if (this._hooksInstalled) return;
    this._hooksInstalled = true;
    if (global.__auditHostCaptures === true) return;
    var self = this;
    var doc = this._target.ownerDocument || global.document;
    var proto = doc && doc.createElement ? Object.getPrototypeOf(doc.createElement('div')) : null;
    if (!proto || !proto.setAttribute || this._hookedProto === proto) return;
    this._hookedProto = proto;

    function wrap(name, detailFn) {
      var original = proto[name];
      if (typeof original !== 'function' || original.__auditWrapped) return;
      self._restorers = self._restorers || [];
      self._restorers.push(function () { proto[name] = original; });
      var wrapped = function () {
        var detail = detailFn(this, arguments);
        self.captureSource(detail.text, detail.key);
        return original.apply(this, arguments);
      };
      wrapped.__auditWrapped = true;
      proto[name] = wrapped;
    }

    wrap('setAttribute', function (node, args) {
      return {
        text: 'setAttribute:' + args[0] + '@' + (node.tagName || 'node').toLowerCase(),
        key: 'attr:' + (self._existingNodeId(node) || 'new') + ':' + args[0]
      };
    });
    wrap('removeAttribute', function (node, args) {
      return {
        text: 'removeAttribute:' + args[0] + '@' + (node.tagName || 'node').toLowerCase(),
        key: 'attr:' + (self._existingNodeId(node) || 'new') + ':' + args[0]
      };
    });
    wrap('appendChild', function (node) {
      return {
        text: 'appendChild@' + (node.tagName || 'node').toLowerCase(),
        key: 'add:' + self._nodeToken(node)
      };
    });
    wrap('removeChild', function (node) {
      return {
        text: 'removeChild@' + (node.tagName || 'node').toLowerCase(),
        key: 'remove:' + (self._existingNodeId(node) || 'new')
      };
    });
    wrap('insertBefore', function (node) {
      return {
        text: 'insertBefore@' + (node.tagName || 'node').toLowerCase(),
        key: 'add:' + self._nodeToken(node)
      };
    });
  };

  DOMAuditor.prototype._handleMutations = function (mutations) {
    if (this._destroyed || this._selfGuard > 0) return;
    var before = this._records.length;
    for (var i = 0; i < mutations.length; i++) {
      var mutation = mutations[i];
      if (mutation.type === 'attributes') {
        if (mutation.attributeName === this._idAttribute) continue;
        this._pushAttribute(mutation);
      } else if (mutation.type === 'childList') {
        this._pushChildList(mutation);
      }
    }
    if (this._records.length !== before) this._scheduleNotify();
  };

  DOMAuditor.prototype._pushAttribute = function (mutation) {
    var node = mutation.target;
    var currentValue = node.getAttribute ? node.getAttribute(mutation.attributeName) : null;
    var source = this._sourceForKey('attr:' + this._nodeId(node) + ':' + mutation.attributeName);
    var record = {
      seq: ++this._seq,
      type: 'attribute',
      attributeName: mutation.attributeName,
      oldValue: mutation.oldValue,
      newValue: currentValue,
      node: this._describe(node),
      attrsBefore: this._snapshotWith(mutation.oldValue, mutation),
      attrsAfter: this._attrSnapshot(node),
      source: source,
      paused: this._paused,
      ts: Date.now()
    };
    this._records.push(record);
  };

  DOMAuditor.prototype._snapshotWith = function (oldValue, mutation) {
    var snap = this._attrSnapshot(mutation.target);
    if (oldValue == null) {
      delete snap[mutation.attributeName];
    } else {
      snap[mutation.attributeName] = oldValue;
    }
    return snap;
  };

  DOMAuditor.prototype._pushChildList = function (mutation) {
    var self = this;
    var parent = this._describe(mutation.target);
    mutation.addedNodes && Array.prototype.forEach.call(mutation.addedNodes, function (node) {
      if (node.nodeType !== 1) return;
      var addKey = 'add:' + self._nodeToken(node);
      var source = self._sourceForKey(addKey);
      self._records.push({
        seq: ++self._seq,
        type: 'added',
        parent: parent,
        node: self._describe(node),
        attrs: self._attrSnapshot(node),
        source: source,
        paused: self._paused,
        ts: Date.now()
      });
    });
    mutation.removedNodes && Array.prototype.forEach.call(mutation.removedNodes, function (node) {
      if (node.nodeType !== 1) return;
      var source = self._sourceForKey('remove:' + self._nodeId(node));
      var previousSibling = self._describe(node.previousSibling);
      self._records.push({
        seq: ++self._seq,
        type: 'removed',
        parent: parent,
        node: self._describe(node),
        previousSibling: previousSibling && previousSibling.id ? previousSibling : null,
        attrs: self._attrSnapshot(node),
        source: source,
        paused: self._paused,
        ts: Date.now()
      });
    });
  };

  DOMAuditor.prototype.pause = function () {
    if (this._destroyed || this._paused) return this;
    this._paused = true;
    this._actionRing.push({ at: nowTs(), source: 'auditor:pause' });
    this.emit('paused', {});
    return this;
  };

  DOMAuditor.prototype.resume = function () {
    if (this._destroyed || !this._paused) return this;
    this._paused = false;
    this._actionRing.push({ at: nowTs(), source: 'auditor:resume' });
    var buffered = this._records.filter(function (record) { return record.paused; });
    buffered.forEach(function (record) { record.paused = false; });
    this._dirty = true;
    this._scheduleNotify();
    this.emit('resumed', { flushed: buffered.length });
    return this;
  };

  DOMAuditor.prototype.getRecords = function (filter) {
    filter = filter || {};
    return this._records.filter(function (record) {
      if (filter.types && filter.types.length && filter.types.indexOf(record.type) < 0) return false;
      if (filter.attributeName && record.attributeName !== filter.attributeName) return false;
      if (filter.source && record.source !== filter.source) return false;
      if (filter.onlyPaused && !record.paused) return false;
      return true;
    });
  };

  DOMAuditor.prototype.setFilter = function (filter) {
    filter = filter || {};
    this._filter = {
      types: filter.types ? filter.types.slice() : null,
      attributeName: filter.attributeName || null,
      source: filter.source || null
    };
    this.emit('filter', this._filter);
    return this;
  };

  DOMAuditor.prototype.getFilter = function () {
    return {
      types: this._filter.types ? this._filter.types.slice() : null,
      attributeName: this._filter.attributeName,
      source: this._filter.source
    };
  };

  DOMAuditor.prototype.clearRecords = function () {
    this._records = [];
    this._dirty = true;
    this._scheduleNotify();
    this.emit('cleared', {});
    return this;
  };

  DOMAuditor.prototype._findLiveNode = function (desc) {
    if (!desc || !desc.id) return null;
    if (this._target.getAttribute && this._target.getAttribute(this._idAttribute) === desc.id) {
      if (this._target.isConnected !== false) return this._target;
    }
    try {
      var match = this._target.querySelector('[' + this._idAttribute + '="' + desc.id + '"]');
      if (match && match.isConnected !== false) return match;
    } catch (e) { /* bad selector */ }
    return null;
  };

  // Replay one class of changes (added / removed / attribute). Replay
  // mutations run inside the self guard, so they never produce new audit
  // records. Returns the replay manifest, including skipped entries.
  DOMAuditor.prototype.replayType = function (type) {
    if (this._destroyed) throw new Error('auditor has been destroyed');
    if (['added', 'removed', 'attribute'].indexOf(type) < 0) {
      throw new TypeError('replay type must be added, removed or attribute');
    }
    var self = this;
    var matched = this.getRecords(this._filter).filter(function (r) { return r.type === type; });
    var manifest = { type: type, applied: [], skipped: [] };

    this._self(function () {
      matched.forEach(function (record) {
        var node = self._findLiveNode(record.node);
        if (type === 'attribute') {
          if (!node || !node.isConnected) {
            manifest.skipped.push({ seq: record.seq, reason: 'node-detached' });
            return;
          }
          if (record.newValue == null) {
            node.removeAttribute(record.attributeName);
          } else {
            node.setAttribute(record.attributeName, record.newValue);
          }
          manifest.applied.push({ seq: record.seq, nodeId: record.node.id });
        } else if (type === 'added') {
          if (node && node.isConnected) {
            manifest.skipped.push({ seq: record.seq, reason: 'already-present' });
            return;
          }
          var parent = self._findLiveNode(record.parent) || self._target;
          var clone = self._cloneForReplay(record);
          parent.appendChild(clone);
          manifest.applied.push({ seq: record.seq, nodeId: record.node.id });
        } else {
          if (!node || !node.isConnected) {
            manifest.skipped.push({ seq: record.seq, reason: 'already-removed' });
            return;
          }
          node.parentNode.removeChild(node);
          manifest.applied.push({ seq: record.seq, nodeId: record.node.id });
        }
      });
    });

    this.emit('replay', manifest);
    return manifest;
  };

  DOMAuditor.prototype._cloneForReplay = function (record) {
    var doc = this._target.ownerDocument || global.document;
    var tag = (record.node.name || 'div').split('#')[0];
    var clone = doc.createElement(tag);
    Object.keys(record.attrs || {}).forEach(function (name) {
      if (name === this._idAttribute) return;
      clone.setAttribute(name, record.attrs[name]);
    }, this);
    clone.setAttribute(this._idAttribute, record.node.id);
    clone.setAttribute('data-audit-replayed', String(record.seq));
    return clone;
  };

  DOMAuditor.prototype.createRun = function (label) {
    if (this._destroyed) throw new Error('auditor has been destroyed');
    var filter = this.getFilter();
    var steps = this.getRecords(filter).map(function (record) {
      return {
        id: 's' + record.seq,
        seq: record.seq,
        type: record.type,
        status: 'pending',
        attempts: 0,
        result: null
      };
    });
    var run = {
      id: 'run-' + (this._runs.length + 1) + '-' + Date.now(),
      label: label || ('run #' + (this._runs.length + 1)),
      filter: filter,
      steps: steps,
      createdAt: Date.now(),
      closed: false
    };
    this._runs.push(run);
    this.emit('run-created', run);
    return run;
  };

  DOMAuditor.prototype.getRuns = function () {
    return this._runs.slice();
  };

  DOMAuditor.prototype.getRun = function (runId) {
    return this._runs.find(function (run) { return run.id === runId; }) || null;
  };

  // Adjusting the filter or replacing the audited object must not merge
  // pass/fail history: close the current run and open a fresh one.
  DOMAuditor.prototype.resetForNewContext = function (label) {
    var open = this._runs.find(function (run) { return !run.closed; });
    if (open) {
      open.closed = true;
      open.closedAt = Date.now();
      this.emit('run-closed', open);
    }
    return this.createRun(label);
  };

  DOMAuditor.prototype._validateStepLocally = function (step) {
    var record = this._records.find(function (candidate) { return candidate.seq === step.seq; });
    if (!record) return { pass: false, reason: 'record-missing' };
    if (record.type !== step.type) return { pass: false, reason: 'type-mismatch' };
    if (!record.node || !record.node.id) return { pass: false, reason: 'node-identity-missing' };
    if (record.type === 'attribute') {
      if (!record.attributeName) return { pass: false, reason: 'attribute-name-missing' };
      var node = this._findLiveNode(record.node);
      if (!node) return { pass: true, reason: 'node-detached-attribute-history-kept' };
      if (node.getAttribute(record.attributeName) !== record.newValue) {
        return { pass: false, reason: 'attribute-value-drift' };
      }
    }
    if (record.type === 'added' && record.attrs && !record.node.name) {
      return { pass: false, reason: 'added-node-unnamed' };
    }
    return { pass: true, reason: 'local-shape-ok' };
  };

  // Retry only executes steps still in "pending": passed and failed steps
  // are frozen and the two outcome groups are never merged.
  DOMAuditor.prototype.retryRun = function (runId, verifyFn) {
    var run = this.getRun(runId);
    if (!run) throw new Error('unknown run: ' + runId);
    var self = this;
    var pending = run.steps.filter(function (step) { return step.status === 'pending'; });
    return pending.reduce(function (chain, step) {
      return chain.then(function () { return self._executeStep(run, step, verifyFn); });
    }, Promise.resolve()).then(function () {
      self.emit('run-finished', run);
      return run;
    });
  };

  DOMAuditor.prototype._executeStep = function (run, step, verifyFn) {
    var self = this;
    step.attempts += 1;
    var local = this._validateStepLocally(step);
    var record = this._records.find(function (candidate) { return candidate.seq === step.seq; });
    var payload = {
      runId: run.id,
      stepId: step.id,
      seq: step.seq,
      type: step.type,
      record: record
    };

    if (!local.pass) {
      step.status = 'failed';
      step.result = { stage: 'local', reason: local.reason, response: null };
      this.emit('step-failed', { run: run, step: step });
      return Promise.resolve(step);
    }

    if (typeof verifyFn !== 'function') {
      step.status = 'passed';
      step.result = { stage: 'local', reason: local.reason, response: null };
      this.emit('step-passed', { run: run, step: step });
      return Promise.resolve(step);
    }

    return Promise.resolve()
      .then(function () { return verifyFn(payload); })
      .then(function (response) {
        // The local Go service always returns a failure envelope.
        if (response && response.ok === true) {
          step.status = 'passed';
        } else {
          step.status = 'failed';
        }
        step.result = { stage: 'remote', reason: local.reason, response: response };
      })
      .catch(function (error) {
        step.status = 'failed';
        step.result = {
          stage: 'remote',
          reason: local.reason,
          response: { ok: false, code: 'network_error', message: String(error && error.message || error) }
        };
      })
      .then(function () {
        self.emit(step.status === 'passed' ? 'step-passed' : 'step-failed',
          { run: run, step: step });
        return step;
      });
  };

  DOMAuditor.prototype.destroy = function () {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this._observer) {
      this._observer.disconnect();
      this._observer = null;
    }
    if (this._restorers) {
      this._restorers.forEach(function (restore) { restore(); });
      this._restorers = [];
    }
    if (this._notifyTimer && global.cancelAnimationFrame) {
      try { global.cancelAnimationFrame(this._notifyTimer); } catch (e) { /* noop */ }
    }
    if (this._notifyTimer && global.clearTimeout) {
      global.clearTimeout(this._notifyTimer);
    }
    this._notifyTimer = null;
    this._records = [];
    this._runs = [];
    this._sourceStack = [];
    this._actionRing = [];
    this._listeners = Object.create(null);
    this.emit('destroyed', {});
  };

  global.DOMAuditor = DOMAuditor;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { DOMAuditor: DOMAuditor };
  }
})(typeof window !== 'undefined' ? window : globalThis);
