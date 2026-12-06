// Request guard and audit log.
//
// Every orientation-phase request is tagged with the current filter and a
// monotonic request id. Responses arriving after a newer request (or after a
// filter switch) are classified stale and may never replace a confirmed
// result. Background new-version processing for a (filter, phase) pair runs
// exactly once and always records the data source plus the failing step.

export class RequestGuard {
  constructor() {
    this.seq = 0;
    this.filter = 'stable';
    this.lastAcceptedId = 0;
    this.archives = [];
  }

  setFilter(filter) {
    if (filter === this.filter) return;
    this.archives.push({
      previousFilter: this.filter,
      nextFilter: filter,
      lastAcceptedId: this.lastAcceptedId,
      at: new Date().toISOString(),
    });
    this.filter = filter;
    // New filter generation invalidates every in-flight request from the
    // previous filter; only requests stamped afterwards may apply.
    this.seq += 1;
  }

  begin(phase, extra) {
    this.seq += 1;
    return {
      id: this.seq,
      filter: this.filter,
      phase,
      startedAt: new Date().toISOString(),
      ...extra,
    };
  }

  isStale(token) {
    if (!token) return true;
    if (token.filter !== this.filter) return true;
    return token.id < this.lastAcceptedId || token.id > this.seq;
  }

  // A response is applied only when it is still the newest live request.
  accept(token) {
    if (this.isStale(token)) return false;
    this.lastAcceptedId = token.id;
    return true;
  }

  // Confirmed results are immutable: an older request can never overwrite
  // them even if it passes the freshness check.
  canApply(token, confirmed) {
    if (confirmed) return false;
    return this.accept(token);
  }
}

export class AuditLog {
  constructor(storage) {
    this.storage = storage || null;
    this.key = 'exhibit-control-audit-v1';
    this.entries = this._load();
    this.handled = new Set(this.entries.map((e) => this._dedupKey(e)));
  }

  _dedupKey(entry) {
    return `${entry.kind}|${entry.filter}|${entry.phase}|${entry.version ?? ''}`;
  }

  _load() {
    if (!this.storage) return [];
    try {
      return JSON.parse(this.storage.getItem(this.key) || '[]');
    } catch {
      return [];
    }
  }

  _save() {
    if (!this.storage) return;
    this.storage.setItem(this.key, JSON.stringify(this.entries));
  }

  list() {
    return [...this.entries];
  }

  record(entry) {
    const full = {
      at: new Date().toISOString(),
      ...entry,
    };
    this.entries.push(full);
    this._save();
    return full;
  }

  // One-shot processing of a background new version per (filter, phase).
  // Returns null when the same event was already handled.
  recordVersionOnce(event) {
    const key = `version|${event.filter}|${event.phase}|${event.version}`;
    if (this.handled.has(key)) return null;
    this.handled.add(key);
    return this.record({
      kind: 'background-version',
      filter: event.filter,
      phase: event.phase,
      version: event.version,
      dataSource: event.dataSource,
      atStep: event.atStep || null,
      status: event.status || 'processed',
      error: event.error || null,
    });
  }
}
