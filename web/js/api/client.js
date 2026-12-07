import { feedViewStatus } from '../gestures/logic.js';

// Thin fetch wrapper around the Go sample API. Failures produce a structured
// error state — never a silently empty list.
export class ApiClient {
  constructor(baseUrl) {
    const resolved = baseUrl
      ?? (typeof window !== 'undefined' && window.location ? window.location.origin : '');
    this.baseUrl = resolved.replace(/\/$/, '');
  }

  async request(path, options = {}) {
    let response;
    try {
      response = await fetch(this.baseUrl + path, {
        headers: { 'Content-Type': 'application/json' },
        ...options,
      });
    } catch (networkError) {
      throw new ApiError('NETWORK', `网络异常：${networkError.message}`);
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok || (payload && payload.ok === false)) {
      const detail = payload?.error?.message ?? `请求失败（HTTP ${response.status}）`;
      const code = payload?.error?.code ?? String(response.status);
      throw new ApiError(code, detail);
    }
    return payload;
  }

  fetchFeed({ owner = 'child', latencyMs = 500, fail = '' } = {}) {
    const params = new URLSearchParams({ latencyMs: String(latencyMs), owner });
    if (fail) params.set('fail', fail);
    return this.request(`/api/feed?${params}`);
  }

  markItem(id, owner, { latencyMs = 500, fail = '' } = {}) {
    const params = new URLSearchParams({ latencyMs: String(latencyMs) });
    if (fail) params.set('fail', fail);
    return this.request(`/api/items/${encodeURIComponent(id)}/mark?${params}`, {
      method: 'POST',
      body: JSON.stringify({ owner }),
    });
  }

  reorderItem(id, toOrder, owner, { latencyMs = 500, fail = '' } = {}) {
    const params = new URLSearchParams({ latencyMs: String(latencyMs), toOrder: String(toOrder) });
    if (fail) params.set('fail', fail);
    return this.request(`/api/items/${encodeURIComponent(id)}/reorder?${params}`, {
      method: 'POST',
      body: JSON.stringify({ owner }),
    });
  }
}

export class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

// FeedStore keeps the four-state view model and enforces ownership checks on
// late async results before touching the rendered content.
export class FeedStore {
  constructor(client) {
    this.client = client;
    this.activeSessionId = null;
    this.view = { status: feedViewStatus({ loading: false, error: null, items: [] }), items: [], error: null };
    this.listeners = new Set();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify() {
    this.listeners.forEach((listener) => listener(this.view));
  }

  async load(options) {
    const session = this.beginSession(options?.owner ?? 'child');
    this.view = { ...this.view, status: 'loading', error: null };
    this.notify();
    try {
      const payload = await this.client.fetchFeed(options ?? {});
      if (!this.stillCurrent(session, payload.owner)) {
        return { applied: false, reason: 'owner-mismatch-or-superseded' };
      }
      this.view = {
        status: feedViewStatus({ loading: false, error: null, items: payload.items }),
        items: payload.items,
        error: null,
        meta: { source: payload.source, durationMs: payload.durationMs, owner: payload.owner },
      };
      this.notify();
      return { applied: true };
    } catch (error) {
      if (!this.stillCurrent(session, session.owner)) {
        return { applied: false, reason: 'superseded' };
      }
      // Explicit error state: the UI shows retry guidance, not an empty list.
      this.view = { ...this.view, status: 'error', error, items: this.view.items };
      this.notify();
      return { applied: false, reason: 'error', error };
    }
  }

  // Runs an action triggered by a touch substitute. A late result is applied
  // only after verifying the original gesture owner is still authoritative.
  async runAction(session, request, apply) {
    try {
      const payload = await request();
      if (!this.stillCurrent(session, payload.owner)) {
        return { applied: false, reason: 'owner-mismatch-or-superseded', payload };
      }
      apply(payload);
      return { applied: true, payload };
    } catch (error) {
      return { applied: false, reason: 'error', error };
    }
  }

  beginSession(owner) {
    const id = `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.activeSessionId = id;
    return { id, owner, active: true };
  }

  stillCurrent(session, responseOwner) {
    return session.active
      && session.id === this.activeSessionId
      && session.owner === responseOwner;
  }

  replaceItems(items) {
    this.view = { ...this.view, status: 'ready', items, error: null };
    this.notify();
  }

  patchItem(item) {
    const items = this.view.items.map((current) => (current.id === item.id ? item : current));
    this.replaceItems(items);
  }
}
