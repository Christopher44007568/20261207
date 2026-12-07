// Request guard + stage history for the multi-density stage.
//
// Every grid request carries a monotonic token tagged with the current stage
// epoch. Removing the source object opens a new epoch (old in-flight
// responses become stale) and the accepted response is archived into the
// stage history. A completed confirmation locks the confirmed token: any
// response from an older/equal token arriving afterwards is classified
// `late-after-confirm` and can never overwrite the confirmed state.

export const REJECT_REASONS = Object.freeze({
  STALE: 'stale',
  LATE_AFTER_CONFIRM: 'late-after-confirm',
  MISSING_TOKEN: 'missing-token',
});

export class StageGuard {
  constructor() {
    this.seq = 0;
    this.epoch = 0;
    this.lastAcceptedId = 0;
    this.confirmed = false;
    this.confirmedTokenId = 0;
    this.epochLog = [];
  }

  begin(kind = 'grid', extra = {}) {
    this.seq += 1;
    return {
      id: this.seq,
      epoch: this.epoch,
      kind,
      startedAt: new Date().toISOString(),
      ...extra,
    };
  }

  // Opens a new request generation. Used when the source object is removed
  // or the stage is explicitly reset; every previous token is invalidated.
  invalidate(reason) {
    this.epoch += 1;
    const entry = { epoch: this.epoch, reason: reason || 'invalidate', at: new Date().toISOString() };
    this.epochLog.push(entry);
    return entry;
  }

  isStale(token) {
    if (!token || typeof token.id !== 'number') return true;
    if (token.epoch !== this.epoch) return true;
    if (token.id < this.lastAcceptedId) return true;
    if (token.id > this.seq) return true;
    return false;
  }

  // Returns { apply, reason } for an incoming response token.
  classify(token) {
    if (!token) return { apply: false, reason: REJECT_REASONS.MISSING_TOKEN };
    if (this.isStale(token)) return { apply: false, reason: REJECT_REASONS.STALE };
    if (this.confirmed && token.id <= this.confirmedTokenId) {
      return { apply: false, reason: REJECT_REASONS.LATE_AFTER_CONFIRM };
    }
    return { apply: true, reason: 'ok' };
  }

  // Marks a token as the newest accepted response.
  markAccepted(token) {
    if (!token) return false;
    this.lastAcceptedId = Math.max(this.lastAcceptedId, token.id);
    return true;
  }

  // Locks the current confirmed state against older/equal late responses.
  markConfirmed(token, confirmation = {}) {
    this.confirmed = true;
    this.confirmedTokenId = token ? token.id : this.lastAcceptedId;
    return {
      id: confirmation.id || `cfm-${this.confirmedTokenId}`,
      selectedId: confirmation.selectedId || null,
      at: confirmation.at || new Date().toISOString(),
      tokenId: this.confirmedTokenId,
      source: confirmation.source || null,
      version: confirmation.version || null,
    };
  }

  clearConfirmation() {
    this.confirmed = false;
    this.confirmedTokenId = 0;
  }
}

export class HistoryStore {
  constructor(storage = null, key = 'sched-grid-stage-history-v1') {
    this.storage = storage;
    this.key = key;
    this.seq = 0;
    this.items = this._load();
  }

  _load() {
    if (!this.storage) return [];
    try {
      const parsed = JSON.parse(this.storage.getItem(this.key) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  _save() {
    if (!this.storage) return;
    try {
      this.storage.setItem(this.key, JSON.stringify(this.items.slice(0, 50)));
    } catch {
      // Storage is best-effort (private mode / quota); the in-memory list
      // still drives the history area for the current session.
    }
  }

  add(entry) {
    this.seq += 1;
    const record = {
      id: entry.id || `his-${Date.now().toString(36)}-${this.seq}`,
      at: entry.at || new Date().toISOString(),
      ...entry,
    };
    this.items.unshift(record);
    if (this.items.length > 50) this.items.length = 50;
    this._save();
    return record;
  }

  list() {
    return [...this.items];
  }

  clear() {
    this.items = [];
    this._save();
  }
}
