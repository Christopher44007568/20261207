// BroadcastChannel-based cross-tab selection synchronization engine.
//
// Three strategies are supported:
//   full      - synchronize both the selection and the count
//   count     - synchronize only the count, local selection stays untouched
//   isolated  - no state is applied from other tabs (messages remain in history)
//
// Every field carries a monotonically increasing version so that repeated
// operations on the same field converge: stale messages never overwrite newer
// state, they are only recorded in history.

export const SyncMode = Object.freeze({
  FULL: 'full',
  COUNT: 'count',
  ISOLATED: 'isolated',
});

export const MessageType = Object.freeze({
  STATE: 'state',
  SYNC_REQUEST: 'sync-request',
  SYNC_RESPONSE: 'sync-response',
  TRACE: 'trace',
  HELLO: 'hello',
});

const STORAGE_KEY = 'bcsync.state.v1';
const MODE_KEY = 'bcsync.mode.v1';
const HISTORY_LIMIT = 500;

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

let tabSequence = 0;

export class SyncEngine extends EventTarget {
  constructor({
    channelName = 'selection-sync',
    storage = undefined,
    channel = undefined,
    tabId = undefined,
    historyLimit = HISTORY_LIMIT,
  } = {}) {
    super();
    this.storage = storage ?? (typeof localStorage !== 'undefined' ? localStorage : createMemoryStorage());
    this.tabId = tabId ?? `tab-${Math.random().toString(36).slice(2, 8)}-${++tabSequence}`;
    this.historyLimit = historyLimit;
    this.mode = this.loadMode();
    this.fields = this.loadState();
    this.history = [];
    this.lastRemoteSnapshot = null;
    this.channel = channel ?? this.createChannel(channelName);
    this.closed = false;
  }

  createChannel(name) {
    if (typeof BroadcastChannel === 'undefined') {
      throw new Error('BroadcastChannel is not available in this environment');
    }
    const bc = new BroadcastChannel(name);
    bc.onmessage = (event) => this.handleMessage(event.data);
    return bc;
  }

  loadMode() {
    const saved = this.storage.getItem(MODE_KEY);
    return Object.values(SyncMode).includes(saved) ? saved : SyncMode.FULL;
  }

  loadState() {
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  persist() {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(this.fields));
  }

  emitChange(reason) {
    this.dispatchEvent(new CustomEvent('change', { detail: { reason } }));
  }

  getField(fieldId) {
    return this.fields[fieldId]
      ? JSON.parse(JSON.stringify(this.fields[fieldId]))
      : null;
  }

  // Local write: bumps the version, persists (so the final result survives a
  // closed source tab) and broadcasts the new state.
  commitLocal(fieldId, next, reason = 'local-update') {
    const previous = this.fields[fieldId];
    const version = (previous?.version ?? 0) + 1;
    const field = {
      id: fieldId,
      selection: Array.isArray(next.selection) ? [...next.selection] : [],
      count: Number.isFinite(next.count) ? next.count : (previous?.count ?? 0),
      version,
      origin: this.tabId,
      updatedAt: Date.now(),
      confirmed: next.confirmed ?? previous?.confirmed ?? false,
    };
    this.fields[fieldId] = field;
    this.persist();
    this.broadcast({
      type: MessageType.STATE,
      field: JSON.parse(JSON.stringify(field)),
      source: this.tabId,
      reason,
    });
    this.emitChange(reason);
    return this.getField(fieldId);
  }

  toggleOption(fieldId, option) {
    const current = this.fields[fieldId];
    const selection = new Set(current?.selection ?? []);
    if (selection.has(option)) {
      selection.delete(option);
    } else {
      selection.add(option);
    }
    const next = [...selection];
    return this.commitLocal(fieldId, {
      selection: next,
      count: next.length,
      confirmed: current?.confirmed ?? false,
    }, 'toggle-option');
  }

  setCount(fieldId, count) {
    const current = this.fields[fieldId];
    return this.commitLocal(fieldId, {
      selection: current?.selection ?? [],
      count: Math.max(0, Math.trunc(count)),
      confirmed: current?.confirmed ?? false,
    }, 'set-count');
  }

  // Re-confirming the current selection freezes it as the final confirmed
  // state that reprocessing must follow.
  confirm(fieldId) {
    const current = this.fields[fieldId];
    if (!current) return null;
    return this.commitLocal(fieldId, {
      selection: current.selection,
      count: current.count,
      confirmed: true,
    }, 'confirm');
  }

  broadcast(message) {
    this.channel.postMessage({ ...message, sentAt: Date.now() });
  }

  addHistory(entry) {
    this.history.push({ ...entry, recordedAt: Date.now() });
    if (this.history.length > this.historyLimit) {
      this.history.splice(0, this.history.length - this.historyLimit);
    }
    this.dispatchEvent(new CustomEvent('history', { detail: entry }));
  }

  handleMessage(message) {
    if (!message || message.source === this.tabId) return;

    // Every received message is recorded in history first. Even stale or
    // isolated-mode messages stay traceable without touching current state.
    this.addHistory({
      kind: 'message',
      type: message.type,
      source: message.source,
      fieldId: message.field?.id ?? null,
      version: message.field?.version ?? null,
      reason: message.reason ?? null,
      payload: message,
    });

    switch (message.type) {
      case MessageType.STATE:
        this.handleRemoteState(message);
        break;
      case MessageType.SYNC_REQUEST:
        this.handleSyncRequest(message);
        break;
      case MessageType.SYNC_RESPONSE:
        this.handleSyncResponse(message);
        break;
      case MessageType.TRACE:
        this.addHistory({
          kind: 'trace',
          fieldId: message.trace?.fieldId ?? null,
          version: message.trace?.version ?? null,
          outcome: message.trace?.status ?? 'trace',
          applied: false,
          payload: message,
        });
        this.dispatchEvent(new CustomEvent('trace', { detail: message.trace }));
        break;
      default:
        break;
    }
  }

  handleRemoteState(message) {
    if (this.mode === SyncMode.ISOLATED) {
      this.recordReconcile(message.field, 'ignored-isolated', false);
      return;
    }
    this.applyRemoteField(message.field, message.reason);
  }

  // Version-gated convergence. Returns true when current state changed.
  applyRemoteField(remote, reason) {
    if (!remote?.id) return false;
    const local = this.fields[remote.id];
    const localVersion = local?.version ?? 0;

    if (remote.version < localVersion) {
      this.recordReconcile(remote, 'stale-history-only', false);
      return false;
    }

    if (this.mode === SyncMode.COUNT) {
      if (local && remote.version === localVersion && remote.count === local.count) {
        this.recordReconcile(remote, 'already-current', false);
        return false;
      }
      const next = {
        id: remote.id,
        // Only the count is synchronized; the local selection is preserved.
        selection: local?.selection ?? [],
        count: remote.count,
        version: Math.max(localVersion, remote.version),
        origin: remote.origin ?? remote.id,
        updatedAt: Date.now(),
        confirmed: local?.confirmed ?? false,
      };
      this.fields[remote.id] = next;
      this.persist();
      this.recordReconcile(remote, 'applied-count', true);
      this.emitChange(reason ?? 'remote-count');
      return true;
    }

    if (local && remote.version === localVersion) {
      this.recordReconcile(remote, 'already-current', false);
      return false;
    }

    this.fields[remote.id] = {
      id: remote.id,
      selection: [...remote.selection],
      count: remote.count,
      version: remote.version,
      origin: remote.origin ?? remote.id,
      updatedAt: Date.now(),
      confirmed: remote.confirmed ?? false,
    };
    this.persist();
    this.recordReconcile(remote, 'applied-full', true);
    this.emitChange(reason ?? 'remote-state');
    return true;
  }

  recordReconcile(remote, outcome, applied) {
    this.addHistory({
      kind: 'reconcile',
      fieldId: remote?.id ?? null,
      version: remote?.version ?? null,
      mode: this.mode,
      outcome,
      applied,
    });
  }

  handleSyncRequest(message) {
    if (this.mode === SyncMode.ISOLATED) return;
    const fields = Object.values(this.fields).map((field) => {
      const clone = JSON.parse(JSON.stringify(field));
      if (this.mode === SyncMode.COUNT) {
        clone.selection = [];
      }
      return clone;
    });
    this.broadcast({
      type: MessageType.SYNC_RESPONSE,
      target: message.source,
      source: this.tabId,
      mode: this.mode,
      fields,
      reason: 'sync-response',
    });
  }

  handleSyncResponse(message) {
    if (this.mode === SyncMode.ISOLATED || message.target !== this.tabId) return;
    let changed = false;
    for (const field of message.fields ?? []) {
      if (this.applyRemoteField(field, 'sync-response')) changed = true;
    }
    if (changed) this.emitChange('sync-response');
  }

  // Switching strategy persists the choice and re-audits current state:
  // full/count tabs ask peers for their latest state, isolated tabs stop
  // applying anything while keeping the history intact.
  setMode(mode) {
    if (!Object.values(SyncMode).includes(mode)) {
      throw new Error(`unknown sync mode: ${mode}`);
    }
    const previous = this.mode;
    this.mode = mode;
    this.storage.setItem(MODE_KEY, mode);
    this.addHistory({
      kind: 'mode-change',
      from: previous,
      to: mode,
      fieldId: null,
      version: null,
      outcome: mode === SyncMode.ISOLATED ? 'isolated-no-apply' : 'reaudit-requested',
      applied: false,
    });
    this.emitChange('mode-change');
    if (mode !== SyncMode.ISOLATED) {
      this.requestSync('mode-switch-reaudit');
    }
  }

  requestSync(reason = 'manual-sync') {
    if (this.mode === SyncMode.ISOLATED) return;
    this.broadcast({
      type: MessageType.SYNC_REQUEST,
      source: this.tabId,
      reason,
    });
  }

  // Reprocessing a field must follow the final confirmed selection. Returns
  // the confirmed field, or null when nothing was confirmed yet.
  reprocess(fieldId) {
    const field = this.fields[fieldId];
    this.addHistory({
      kind: 'reprocess',
      fieldId,
      version: field?.version ?? null,
      outcome: field?.confirmed ? 'follow-confirmed' : 'no-confirmation',
      applied: false,
    });
    return field?.confirmed ? this.getField(fieldId) : null;
  }

  // Entry point for lookup results. Stale results (older version, or a version
  // that no longer matches the current state) only enter history; a confirmed
  // field keeps its final selection.
  applyLookupResult(fieldId, data, meta = {}) {
    const local = this.fields[fieldId];
    // baseVersion is the generation the lookup started from. The response is
    // stale once the field has moved to any other generation in the meantime.
    const baseVersion = meta.baseVersion ?? local?.version ?? 0;
    const capturedVersion = meta.version ?? baseVersion + 1;
    const trace = {
      fieldId,
      taskId: meta.taskId ?? null,
      source: meta.source ?? this.tabId,
      version: capturedVersion,
      failedStage: meta.failedStage ?? null,
      status: meta.status ?? 'succeeded',
    };

    if (local && local.version !== baseVersion) {
      this.addHistory({ kind: 'lookup', ...trace, outcome: 'stale-history-only', applied: false });
      return { outcome: 'stale', field: this.getField(fieldId) };
    }
    if (local?.confirmed) {
      this.addHistory({ kind: 'lookup', ...trace, outcome: 'confirmed-kept', applied: false });
      return { outcome: 'confirmed', field: this.getField(fieldId) };
    }
    const field = this.commitLocal(fieldId, {
      selection: data?.options ?? local?.selection ?? [],
      count: data?.count ?? local?.count ?? 0,
      confirmed: false,
    }, 'lookup-applied');
    this.addHistory({ kind: 'lookup', ...trace, outcome: 'applied', applied: true });
    return { outcome: 'applied', field };
  }

  // Trace a canceled/failed lookup across tabs while retaining source,
  // version and the failure location.
  broadcastTrace(trace) {
    const payload = {
      type: MessageType.TRACE,
      source: this.tabId,
      trace: {
        source: this.tabId,
        fieldId: trace.fieldId,
        taskId: trace.taskId,
        businessNo: trace.businessNo,
        version: trace.version,
        status: trace.status,
        failedStage: trace.failedStage ?? null,
        error: trace.error ?? null,
        at: Date.now(),
      },
    };
    this.addHistory({
      kind: 'trace',
      fieldId: trace.fieldId,
      version: trace.version ?? null,
      outcome: trace.status,
      applied: false,
      payload,
    });
    this.broadcast(payload);
    this.dispatchEvent(new CustomEvent('trace', { detail: payload.trace }));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.channel.close();
  }
}
