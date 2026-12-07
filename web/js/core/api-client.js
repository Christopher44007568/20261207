export class ApiClientError extends Error {
  constructor(message, { status = 0, body = null, url = '' } = {}) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

export class ContractApiClient {
  constructor(options = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 8000;
    if (typeof this.fetchImpl !== 'function') {
      throw new Error('A fetch implementation is required');
    }
  }

  async request(path, options = {}) {
    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error(`request timeout after ${this.timeoutMs}ms`)), this.timeoutMs);
    const externalSignal = options.signal;
    const abortExternal = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort(externalSignal.reason);
      else externalSignal.addEventListener('abort', abortExternal, { once: true });
    }
    try {
      const response = await this.fetchImpl(url, {
        method: options.method ?? 'GET',
        headers: options.headers ?? {},
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal
      });
      const text = await response.text();
      let body = null;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
      }
      if (!response.ok) {
        throw new ApiClientError(`HTTP ${response.status} for ${options.method ?? 'GET'} ${path}`, {
          status: response.status,
          body,
          url
        });
      }
      return body;
    } catch (error) {
      if (error instanceof ApiClientError) throw error;
      if (error?.name === 'AbortError') {
        throw new ApiClientError(options.signal?.aborted ? 'request canceled' : 'request timeout', { status: 0, url });
      }
      throw new ApiClientError(error?.message ?? String(error), { status: 0, url });
    } finally {
      clearTimeout(timeout);
      externalSignal?.removeEventListener?.('abort', abortExternal);
    }
  }

  getSelfLoopSample(params = {}) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
    }
    return this.request(`/api/contract/self-loop/sample?${query.toString()}`);
  }

  getSelfLoopState() {
    return this.request('/api/self-loop/state');
  }

  createCheckpoint(body = {}) {
    return this.request('/api/self-loop/checkpoints', { method: 'POST', body });
  }

  listCheckpoints() {
    return this.request('/api/self-loop/checkpoints');
  }

  modifySelfLoop(body) {
    return this.request('/api/self-loop/modify', { method: 'POST', body });
  }

  rollbackCheckpoint(checkpointId, body = {}) {
    return this.request(`/api/self-loop/checkpoints/${encodeURIComponent(checkpointId)}/rollback`, {
      method: 'POST',
      body
    });
  }

  health() {
    return this.request('/healthz');
  }
}
