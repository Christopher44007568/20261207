// DraftLockCoordinator coordinates cross-tab draft editing with the
// Web Locks API. The edit lock is bound to a draft version; a lease
// record in localStorage carries holder metadata and a heartbeat so a
// crashed holder can be detected and safely taken over.
//
// Events (EventTarget):
//   "acquired"   {version}                 lock granted, editable
//   "readonly"   {reason, holder, stale}   lock denied, read-only mode
//   "released"   {}                        lock released (leave/close)
//   "remote"     {version, holder}         lease changed in another tab
export class DraftLockCoordinator extends EventTarget {
  constructor({ draftId, clientId, label, heartbeatMs = 2000, staleMs = 7000 }) {
    super();
    this.draftId = draftId;
    this.clientId = clientId;
    this.label = label || clientId;
    this.heartbeatMs = heartbeatMs;
    this.staleMs = staleMs;
    this.lockName = `draft-edit:${draftId}`;
    this.leaseKey = `draft-lease:${draftId}`;
    this.version = null;       // draft version the lock is bound to
    this.holding = false;
    // Session generation: bumped on leave() so callbacks from a closed
    // session can never touch the current one.
    this._generation = 0;
    this._acquireAbort = null; // aborts a pending locks.request (wait queue)
    this._heartbeatTimer = null;
    this._releaseLock = null;
    this._listeners = [];      // {target, type, fn} for guaranteed cleanup
    this._webLocksSupported =
      typeof navigator !== "undefined" && !!navigator.locks;
  }

  _listen(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this._listeners.push({ target, type, fn });
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  readLease() {
    try {
      const raw = localStorage.getItem(this.leaseKey);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  _writeLease() {
    const lease = {
      holderId: this.clientId,
      holderLabel: this.label,
      version: this.version,
      heartbeatAt: Date.now(),
    };
    localStorage.setItem(this.leaseKey, JSON.stringify(lease));
  }

  _clearLeaseIfMine() {
    const lease = this.readLease();
    if (lease && lease.holderId === this.clientId) {
      localStorage.removeItem(this.leaseKey);
    }
  }

  // A lease is stale when its heartbeat stopped: the holding page lost
  // connection or crashed, so takeover is safe to offer.
  isHolderStale() {
    const lease = this.readLease();
    if (!lease) return true;
    return Date.now() - lease.heartbeatAt > this.staleMs;
  }

  holderInfo() {
    const lease = this.readLease();
    if (!lease) return null;
    return {
      id: lease.holderId,
      label: lease.holderLabel,
      version: lease.version,
      stale: Date.now() - lease.heartbeatAt > this.staleMs,
    };
  }

  // Enter a coordination session for the given draft version.
  async enter(version) {
    const gen = ++this._generation;
    this.version = version;
    this._listen(window, "pagehide", () => this.leave());
    this._listen(window, "storage", (e) => {
      if (e.key === this.leaseKey && gen === this._generation) {
        const lease = this.readLease();
        if (lease && lease.holderId !== this.clientId) {
          this._emit("remote", { version: lease.version, holder: lease.holderLabel });
        }
      }
    });
    await this._tryAcquire(gen, { steal: false });
  }

  async _tryAcquire(gen, { steal }) {
    if (!this._webLocksSupported) {
      // Fallback: no Web Locks — single-context edit, still version-bound.
      this.holding = true;
      this._writeLease();
      this._startHeartbeat(gen);
      this._emit("acquired", { version: this.version });
      return;
    }
    this._acquireAbort = new AbortController();
    const signal = this._acquireAbort.signal;
    // The promise returned by locks.request only settles when the lock
    // is released, so settle on grant/deny via `settled` instead.
    let settled;
    const settledP = new Promise((resolve) => (settled = resolve));
    navigator.locks
      .request(
        this.lockName,
        { ifAvailable: !steal, steal, signal },
        (lock) => {
          if (!lock || gen !== this._generation) {
            settled(false); // denied, or a stale session's callback
            return null;
          }
          this.holding = true;
          this._writeLease();
          this._startHeartbeat(gen);
          this._emit("acquired", { version: this.version });
          settled(true);
          return new Promise((resolve) => {
            this._releaseLock = resolve; // held until leave()
          });
        }
      )
      .then((result) => {
        if (result === null && gen === this._generation && !this.holding) {
          const holder = this.holderInfo();
          this._emit("readonly", {
            reason: steal ? "takeover-denied" : "lock-held",
            holder,
            stale: holder ? holder.stale : true,
          });
        }
      })
      .catch((err) => {
        if (err && err.name === "AbortError") return; // leave() flushed the wait queue
        settled(false);
        if (gen === this._generation) {
          this._emit("readonly", {
            reason: "lock-error",
            holder: this.holderInfo(),
            stale: this.isHolderStale(),
          });
        }
      });
    await settledP;
  }

  _startHeartbeat(gen) {
    clearInterval(this._heartbeatTimer);
    this._heartbeatTimer = setInterval(() => {
      if (gen !== this._generation || !this.holding) return;
      this._writeLease();
    }, this.heartbeatMs);
  }

  // Request a takeover. Only proceeds when the current holder's
  // heartbeat has stopped (old page lost connection / crashed).
  async requestTakeover() {
    if (this.holding) return { ok: true };
    if (!this.isHolderStale()) {
      return { ok: false, reason: "holder-alive", holder: this.holderInfo() };
    }
    const gen = this._generation;
    await this._tryAcquire(gen, { steal: true });
    return this.holding
      ? { ok: true }
      : { ok: false, reason: "steal-failed", holder: this.holderInfo() };
  }

  // Leave the session: release the lock, flush the wait queue, remove
  // listeners, and invalidate any in-flight callbacks of this session.
  leave() {
    this._generation++; // old session callbacks become no-ops
    clearInterval(this._heartbeatTimer);
    this._heartbeatTimer = null;
    if (this._acquireAbort) {
      this._acquireAbort.abort(); // releases a queued locks.request
      this._acquireAbort = null;
    }
    for (const { target, type, fn } of this._listeners.splice(0)) {
      target.removeEventListener(type, fn);
    }
    if (this.holding) {
      this.holding = false;
      this._clearLeaseIfMine();
      if (this._releaseLock) this._releaseLock();
      this._emit("released", {});
    }
    this._releaseLock = null;
  }
}
