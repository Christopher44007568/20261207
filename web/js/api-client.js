// Thin fetch wrapper for the Go test/API server. All requests carry the
// client version; failures are normalised into Error objects with a status.

export class ApiClient {
  constructor({ baseUrl = '', clientVersion = '1.0.0', fetchRef = fetch } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.clientVersion = clientVersion;
    this.fetchRef = fetchRef;
  }

  async checkVersion(required) {
    const params = new URLSearchParams({ client: this.clientVersion });
    if (required) params.set('required', required);
    return this.#request(`/api/version?${params}`);
  }

  getSamples() {
    return this.#request('/api/samples');
  }

  evaluateBudget(body) {
    return this.#request('/api/budget/evaluate', { method: 'POST', body });
  }

  createTask(filter) {
    return this.#request('/api/tasks', { method: 'POST', body: filter });
  }

  listTasks() {
    return this.#request('/api/tasks');
  }

  getTask(id) {
    return this.#request(`/api/tasks/${encodeURIComponent(id)}`);
  }

  bumpEpoch(id) {
    return this.#request(`/api/tasks/${encodeURIComponent(id)}/epoch`, { method: 'POST', body: {} });
  }

  submitSnapshot(id, snapshot) {
    return this.#request(`/api/tasks/${encodeURIComponent(id)}/snapshots`, {
      method: 'POST',
      body: snapshot,
    });
  }

  completeTask(id) {
    return this.#request(`/api/tasks/${encodeURIComponent(id)}/complete`, { method: 'POST', body: {} });
  }

  saveDraft(id, draft) {
    return this.#request(`/api/tasks/${encodeURIComponent(id)}/draft`, {
      method: 'PUT',
      body: { ...draft, taskId: id },
    });
  }

  recoverDraft(id) {
    return this.#request(`/api/tasks/${encodeURIComponent(id)}/draft`);
  }

  deleteDraft(id) {
    return this.#request(`/api/tasks/${encodeURIComponent(id)}/draft`, { method: 'DELETE' });
  }

  async #request(path, { method = 'GET', body } = {}) {
    const init = { method, headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await this.fetchRef(this.baseUrl + path, init);
    if (res.status === 204) return null;
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(payload.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return payload;
  }
}
