export class ApiFailure extends Error {
  constructor(message, status, body, response) {
    super(message);
    this.name = 'ApiFailure';
    this.status = status;
    this.body = body;
    this.requestId = body?.requestId || response?.headers?.get('X-Request-ID') || '';
  }
}

async function requestJSON(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    throw new ApiFailure(body?.error?.message || `HTTP ${response.status}`,
      response.status, body, response);
  }
  return body;
}

export class WorkspaceApi {
  constructor(baseUrl = '') {
    this.baseUrl = baseUrl;
  }

  bootstrap(scope, filter) {
    const query = new URLSearchParams({
      device: scope.device,
      taskMode: scope.taskMode,
      breakpoint: scope.breakpoint,
      filter,
    });
    return requestJSON(`${this.baseUrl}/api/bootstrap?${query}`);
  }

  saveLayout(scope, expectedRevision, layout) {
    return requestJSON(`${this.baseUrl}/api/layouts`, {
      method: 'PUT',
      body: JSON.stringify({ scope, expectedRevision, layout }),
    });
  }

  openSession(scope, filter) {
    return requestJSON(`${this.baseUrl}/api/sessions`, {
      method: 'POST',
      body: JSON.stringify({ scope, filter }),
    });
  }

  failSession(sessionId, attemptId, step) {
    return requestJSON(`${this.baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/fail`, {
      method: 'POST',
      body: JSON.stringify({ attemptId, step }),
    });
  }

  reopenSession(sessionId) {
    return requestJSON(`${this.baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/reopen`, {
      method: 'POST',
      body: '{}',
    });
  }

  ingest(sessionId, attemptId, dataId, value) {
    return requestJSON(`${this.baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/ingest`, {
      method: 'POST',
      body: JSON.stringify({ attemptId, dataId, value }),
    });
  }
}
