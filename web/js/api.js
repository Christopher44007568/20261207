// Thin client for the Go request proxy. Every failure is normalised into a
// StageApiError carrying the failing node (failureNode/atStep) and the data
// source so the stage history/audit can record where the stage broke.

export class StageApiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'StageApiError';
    this.code = details.code || 'API_ERROR';
    this.status = details.status || 0;
    this.failureNode = details.failureNode || details.atStep || '';
    this.atStep = details.atStep || details.failureNode || '';
    this.dataSource = details.dataSource || '';
  }
}

export class SchedProxyClient {
  constructor(base = '', fetcher) {
    this.base = base || '';
    this.fetcher = fetcher || ((...args) => fetch(...args));
  }

  async _request(path, { atStep = 'request', signal, method = 'GET' } = {}) {
    let response;
    try {
      response = await this.fetcher(this.base + path, {
        method,
        headers: { Accept: 'application/json' },
        signal,
      });
    } catch (networkError) {
      if (networkError && networkError.name === 'AbortError') throw networkError;
      throw new StageApiError(`网络请求失败（${atStep}）：${networkError.message}`, {
        code: 'NETWORK_ERROR',
        atStep,
        failureNode: atStep,
        dataSource: this.base + path,
        cause: networkError,
      });
    }

    const dataSource = response.headers.get('X-Data-Source') || this.base + path;
    const version = response.headers.get('X-Version') || '';
    const requestId = response.headers.get('X-Request-Id') || '';

    let body = null;
    const text = await response.text();
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }

    if (!response.ok) {
      const failureNode = body?.failureNode || body?.atStep || atStep;
      throw new StageApiError(body?.error || `HTTP ${response.status}（${atStep}）`, {
        code: body?.code || `HTTP_${response.status}`,
        status: response.status,
        failureNode,
        atStep: body?.atStep || failureNode,
        dataSource: body?.source || dataSource,
      });
    }

    return { data: body, dataSource, version, requestId, headers: response.headers };
  }

  health() {
    return this._request('/api/health', { atStep: 'health' });
  }

  fetchDescriptor({ omit = '' } = {}) {
    const query = omit ? `?omit=${encodeURIComponent(omit)}` : '';
    return this._request(`/api/stages/multi-density${query}`, { atStep: 'load-descriptor' });
  }

  fetchGrid({ density = 'standard', delay = 0, fail = '', token = null, signal } = {}) {
    const params = new URLSearchParams({ density });
    if (delay) params.set('delay', String(delay));
    if (fail) params.set('fail', fail);
    return this._request(`/api/stages/multi-density/grid?${params.toString()}`, {
      atStep: 'load-grid',
      signal,
    }).then((result) => ({ ...result, token }));
  }

  listSources() {
    return this._request('/api/sources', { atStep: 'list-sources' });
  }

  removeSource(id) {
    return this._request(`/api/sources/${encodeURIComponent(id)}/remove`, {
      atStep: 'remove-source',
      method: 'POST',
    });
  }

  reset() {
    return this._request('/api/reset', { atStep: 'reset-proxy', method: 'POST' });
  }
}
