// Client for the Go local service ("本地数据库读写操作"). Every call returns
// the structured envelope from internal/arbapi; operations are addressable by
// op id and can be cancelled independently.

export class TransportError extends Error {
  constructor(message, { status, envelope } = {}) {
    super(message);
    this.name = 'TransportError';
    this.status = status;
    this.envelope = envelope;
  }
}

export class GoTransport {
  constructor({ baseUrl = '', fetchImpl = globalThis.fetch, tabId = 'tab-unknown' } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    // Bind fetch to the global object: calling a detached Window fetch as a
    // method of the transport throws "Illegal invocation" in browsers.
    this.fetch = (fetchImpl || globalThis.fetch).bind(globalThis);
    this.tabId = tabId;
  }

  async _json(path, options = {}) {
    const resp = await this.fetch(this.baseUrl + path, {
      ...options,
      headers: { 'Content-Type': 'application/json', 'X-Client-Tab': this.tabId, ...(options.headers || {}) },
    });
    let envelope = null;
    const text = await resp.text();
    if (text) {
      try {
        envelope = JSON.parse(text);
      } catch {
        throw new TransportError(`非 JSON 响应 ${resp.status}: ${text.slice(0, 120)}`, { status: resp.status });
      }
    }
    if (!resp.ok && !(envelope && envelope.kind === 'canceled')) {
      throw new TransportError(`${path} HTTP ${resp.status}`, { status: resp.status, envelope });
    }
    return envelope;
  }

  async health() {
    return this._json('/healthz');
  }

  // Execute a versioned read/write operation. The body mirrors arbapi.OpRequest.
  async execute(op) {
    return this._json('/api/ops/execute', { method: 'POST', body: JSON.stringify(op) });
  }

  async cancelOp(opId) {
    return this._json(`/api/ops/${encodeURIComponent(opId)}/cancel`, { method: 'POST', body: '{}' });
  }

  async listOps() {
    return this._json('/api/ops?limit=100');
  }

  async getOp(opId) {
    return this._json(`/api/ops/${encodeURIComponent(opId)}`);
  }

  async getTargets() {
    return this._json('/api/targets');
  }

  async setFaults(payload) {
    return this._json('/api/faults', { method: 'POST', body: JSON.stringify(payload) });
  }

  async heartbeatIdentity(tabId, targets = []) {
    return this._json('/api/identities/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ tabId, targets }),
    });
  }

  async releaseIdentity(tabId) {
    return this._json('/api/identities/release', {
      method: 'POST',
      body: JSON.stringify({ tabId }),
    });
  }

  // sendBeacon is the reliable unload-path signal for queue identity release.
  beaconReleaseIdentity(tabId) {
    if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return false;
    try {
      const blob = new Blob([JSON.stringify({ tabId })], { type: 'application/json' });
      return navigator.sendBeacon(`${this.baseUrl}/api/identities/release`, blob);
    } catch {
      return false;
    }
  }

  beaconCancelOp(opId) {
    if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return false;
    try {
      return navigator.sendBeacon(`${this.baseUrl}/api/ops/${encodeURIComponent(opId)}/cancel`, new Blob([], { type: 'application/json' }));
    } catch {
      return false;
    }
  }
}

// Deterministic in-process transport used by Node tests.
export class FakeTransport {
  constructor({ seedRev = 1, latencyMs = 0 } = {}) {
    this.calls = [];
    this.canceled = new Set();
    this.latencyMs = latencyMs;
    this.targetRev = new Map();
    this.targetContent = new Map();
    this.seedRev = seedRev;
    /** @type {Map<string, {failFirstN:number, code:string, retryable:boolean}>} */
    this.faults = new Map();
    this.attempts = new Map();
    /** @type {Map<string, {resolve:(v:any)=>void, promise:Promise<any>}>} */
    this.gates = new Map();
    this.blocking = false;
    this.blockedTargets = new Set();
    /** @type {null | ((req: object) => boolean)} */
    this.blockPredicate = null;
  }

  setFault(requestId, fault) {
    this.faults.set(requestId, fault);
  }

  gate(opId) {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    this.gates.set(opId, { resolve, promise });
    return promise;
  }

  resolveGate(opId, value) {
    const gate = this.gates.get(opId);
    if (gate) gate.resolve(value);
  }

  // When blocking is on, every execute parks on a gate keyed by its op id;
  // tests inspect transport.gates and call releaseAllGates() to let responses
  // arrive in a controlled order.
  setBlocking(blocking) {
    this.blocking = blocking;
  }

  blockTarget(target) {
    this.blockedTargets.add(target);
  }

  setBlockPredicate(fn) {
    this.blockPredicate = fn;
  }

  async releaseAllGates() {
    for (const gate of this.gates.values()) gate.resolve();
    await Promise.resolve();
  }

  async execute(req) {
    this.calls.push(req);
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs));
    const gate = this.gates.get(req.opId || req.requestId);
    if (gate) await gate.promise;
    if (this.blocking || this.blockedTargets.has(req.target) || (this.blockPredicate && this.blockPredicate(req))) {
      const key = req.opId || req.requestId;
      if (!this.gates.has(key)) {
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        this.gates.set(key, { resolve, promise });
      }
      await this.gates.get(key).promise;
    }

    if (this.canceled.has(req.opId || req.requestId)) {
      return { ok: false, kind: 'canceled', requestVersion: req.requestVersion, error: { code: 'canceled', message: 'fake canceled', retryable: false } };
    }
    const n = (this.attempts.get(req.requestId) || 0) + 1;
    this.attempts.set(req.requestId, n);
    const fault = this.faults.get(req.requestId);
    if (fault && n <= fault.failFirstN) {
      return {
        ok: false, kind: 'error', requestVersion: req.requestVersion,
        error: { code: fault.code || 'write_failed', message: `fake failure #${n}`, retryable: fault.retryable !== false },
      };
    }
    const rev = (this.targetRev.get(req.target) ?? this.seedRev);
    if (req.kind === 'write') {
      const next = rev + 1;
      this.targetRev.set(req.target, next);
      this.targetContent.set(req.target, req.content);
      return { ok: true, kind: 'write_result', opId: req.opId, requestId: req.requestId, requestVersion: req.requestVersion, servedVersion: next, payload: { record: { target: req.target, lockVersion: next, content: req.content } } };
    }
    return { ok: true, kind: 'read_result', opId: req.opId, requestId: req.requestId, requestVersion: req.requestVersion, servedVersion: rev, payload: { record: { target: req.target, lockVersion: rev, content: this.targetContent.get(req.target) ?? '' } } };
  }

  async cancelOp(opId) {
    this.canceled.add(opId);
    return { ok: true, kind: 'cancel_ack', payload: { opId, status: 'canceled' } };
  }

  async health() {
    return { ok: true, service: 'fake' };
  }

  async listOps() {
    return { ok: true, payload: { operations: [] } };
  }
}
