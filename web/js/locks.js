// Per-target lock arbitration.
//
// The visible lock state is an IndexedDB `locks` lease record with a monotonic
// lockVersion, owner tab and heartbeat. In browsers we additionally take the
// Web Locks API mutex: it is released automatically when the tab closes or
// crashes, which is the reliable "release queue identity on page close" path.
// When Web Locks is unavailable (or under Node tests), the IDB lease CAS with
// heartbeat/lease expiry provides the same mutual exclusion and takeover.

export class LockBusyError extends Error {
  constructor(target) {
    super(`target lock busy: ${target}`);
    this.name = 'LockBusyError';
    this.target = target;
  }
}

export class LockManager {
  constructor({ db, bus, tabId, clock = () => Date.now(), leaseMs = 5000, webLocks = undefined }) {
    this.db = db;
    this.bus = bus;
    this.tabId = tabId;
    this.clock = clock;
    this.leaseMs = leaseMs;
    this.webLocks = webLocks === undefined
      ? (typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null)
      : webLocks;
    /** @type {Set<string>} targets whose IDB lease is held by this tab */
    this.held = new Set();
    this._heartbeatTimer = null;
  }

  startHeartbeat(intervalMs = 1000) {
    if (this._heartbeatTimer) return;
    this._heartbeatTimer = setInterval(() => {
      this.heartbeat().catch((err) => console.warn('[locks] heartbeat failed', err));
    }, intervalMs);
    // Do not keep the Node test process alive.
    if (typeof this._heartbeatTimer.unref === 'function') this._heartbeatTimer.unref();
  }

  stopHeartbeat() {
    if (this._heartbeatTimer) clearInterval(this._heartbeatTimer);
    this._heartbeatTimer = null;
  }

  async heartbeat() {
    const now = this.clock();
    for (const target of [...this.held]) {
      const lock = await this.db.get('locks', target);
      if (lock && lock.ownerTab === this.tabId) {
        lock.heartbeatAt = now;
        await this.db.put('locks', target, lock);
      }
    }
  }

  // Compare-and-set acquisition of the IDB lease. Returns the lock record or
  // null when a live owner still holds it.
  async acquireIdb(target, requestId) {
    return this.db.tx(['locks', 'meta'], 'readwrite', async ({ locks, meta }) => {
      const existing = await locks.get(target);
      const now = this.clock();
      if (existing && existing.ownerTab !== this.tabId) {
        const age = now - (existing.heartbeatAt || existing.acquiredAt || 0);
        if (age < this.leaseMs) return null;
      }
      const seqKey = `lockver:${target}`;
      const seq = await meta.get(seqKey);
      const lockVersion = (seq?.value || existing?.lockVersion || 0) + 1;
      await meta.put(seqKey, { key: seqKey, value: lockVersion });
      const record = {
        target,
        ownerTab: this.tabId,
        ownerRequest: requestId,
        lockVersion,
        acquiredAt: now,
        heartbeatAt: now,
        leaseMs: this.leaseMs,
      };
      await locks.put(target, record);
      return record;
    });
  }

  async releaseIdb(target) {
    await this.db.tx(['locks'], 'readwrite', async ({ locks }) => {
      const current = await locks.get(target);
      if (current && current.ownerTab === this.tabId) await locks.del(target);
    });
    this.held.delete(target);
  }

  async releaseAll() {
    for (const target of [...this.held]) {
      try {
        await this.releaseIdb(target);
      } catch (err) {
        console.warn('[locks] release failed', target, err);
      }
    }
    this.held.clear();
  }

  // Remove leases whose owner heartbeat is older than the lease window.
  async reapStale() {
    const now = this.clock();
    const stale = [];
    for (const lock of await this.db.all('locks')) {
      if (lock.ownerTab === this.tabId) continue;
      const age = now - (lock.heartbeatAt || lock.acquiredAt || 0);
      if (age >= this.leaseMs) {
        await this.db.del('locks', lock.target);
        stale.push(lock.target);
        this.bus.emit({ type: 'lock-reaped', target: lock.target, ownerTab: lock.ownerTab });
      }
    }
    return stale;
  }

  // Run fn while holding the per-target lock. Throws LockBusyError when the
  // lease cannot be acquired; the scheduler requeues the request.
  async withTargetLock(target, requestId, fn) {
    if (this.webLocks && typeof this.webLocks.request === 'function') {
      return new Promise((resolve, reject) => {
        let settled = false;
        this.webLocks
          .request(`ldb-arb-target:${target}`, { mode: 'exclusive' }, async () => {
            const lock = await this.acquireIdb(target, requestId);
            if (!lock) throw new LockBusyError(target);
            this.held.add(target);
            this.bus.emit({ type: 'lock-acquired', target, lock });
            try {
              const result = await fn();
              settled = true;
              resolve(result);
            } catch (err) {
              reject(err);
            } finally {
              await this.releaseIdb(target);
              this.bus.emit({ type: 'lock-released', target });
            }
          })
          .catch((err) => {
            if (!settled) reject(err);
          });
      });
    }

    const lock = await this.acquireIdb(target, requestId);
    if (!lock) throw new LockBusyError(target);
    this.held.add(target);
    this.bus.emit({ type: 'lock-acquired', target, lock });
    try {
      return await fn();
    } finally {
      await this.releaseIdb(target);
      this.bus.emit({ type: 'lock-released', target });
    }
  }
}
