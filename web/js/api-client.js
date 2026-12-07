// Client for the Go local service. Each sample lookup is an independent task
// with its own cancel handle, so one canceled lookup never affects another.

export class ApiClient {
  constructor({ baseUrl = '', fetchImpl = undefined, pollIntervalMs = 120 } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.fetch = fetchImpl ?? fetch;
    this.pollIntervalMs = pollIntervalMs;
    this.active = new Map();
  }

  async request(path, options = {}) {
    const response = await this.fetch(`${this.baseUrl}${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(body.error || `HTTP ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }

  async createTask(businessNo) {
    return this.request('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ businessNo }),
    });
  }

  getTask(taskId) {
    return this.request(`/api/tasks/${encodeURIComponent(taskId)}`);
  }

  async cancelTask(taskId) {
    return this.request(`/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: 'POST',
    });
  }

  getSample(businessNo) {
    return this.request(`/api/samples/${encodeURIComponent(businessNo)}`);
  }

  wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Starts a lookup and returns a handle whose cancel() aborts only this task.
  async startLookup(businessNo) {
    const task = await this.createTask(businessNo);
    const handle = {
      taskId: task.id,
      businessNo,
      canceled: false,
      cancel: async () => {
        handle.canceled = true;
        return this.cancelTask(task.id);
      },
      promise: null,
    };
    this.active.set(task.id, handle);
    handle.promise = this.pollUntilDone(handle);
    // A cancellation racing with task creation must never surface as an
    // unhandled rejection; pollUntilDone still resolves with the final task.
    handle.promise.catch(() => {});
    return handle;
  }

  async pollUntilDone(handle) {
    for (;;) {
      const task = await this.getTask(handle.taskId);
      if (task.status !== 'running') {
        this.active.delete(handle.taskId);
        return task;
      }
      if (handle.canceled) {
        // Cancellation was requested but the server has not flipped the
        // status yet; keep polling rather than resolving prematurely.
      }
      await this.wait(this.pollIntervalMs);
    }
  }

  cancelActive(taskId) {
    const handle = this.active.get(taskId);
    return handle ? handle.cancel() : null;
  }

  listActive() {
    return [...this.active.values()];
  }
}

// Runs a lookup against the engine with version-based convergence. The
// captured version makes late responses detectable: stale data only enters
// history, while a confirmed field keeps its final selection.
export async function runLookup(engine, client, fieldId, businessNo, options = {}) {
  const before = engine.getField(fieldId);
  const baseVersion = before?.version ?? 0;
  const version = baseVersion + 1;
  const handle = await client.startLookup(businessNo);
  if (typeof options.onTask === 'function') options.onTask(handle);

  const traceBase = {
    fieldId,
    taskId: handle.taskId,
    businessNo,
    version,
    source: engine.tabId,
  };

  const onAbort = () => {
    if (!handle.canceled) handle.cancel().catch(() => {});
  };
  if (options.signal) {
    if (options.signal.aborted) {
      onAbort();
    } else {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  try {
    const task = await handle.promise;
    if (task.status === 'canceled') {
      const trace = {
        ...traceBase,
        status: 'canceled',
        failedStage: task.failedStage ?? 'unknown',
        error: task.error ?? 'task canceled',
      };
      engine.broadcastTrace(trace);
      return { outcome: 'canceled', trace };
    }
    if (task.status === 'failed') {
      const trace = {
        ...traceBase,
        status: 'failed',
        failedStage: task.failedStage ?? 'unknown',
        error: task.error ?? 'lookup failed',
      };
      engine.broadcastTrace(trace);
      return { outcome: 'failed', trace };
    }
    const result = engine.applyLookupResult(fieldId, task.result, {
      taskId: handle.taskId,
      source: engine.tabId,
      version,
      baseVersion,
      status: 'succeeded',
    });
    return { outcome: result.outcome, field: result.field, trace: { ...traceBase, status: 'succeeded' } };
  } catch (error) {
    const trace = {
      ...traceBase,
      status: 'error',
      failedStage: 'transport',
      error: error.message,
    };
    engine.broadcastTrace(trace);
    return { outcome: 'error', trace, error };
  }
}
