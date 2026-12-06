// download-queue.js
// 并发受限的浏览器下载队列。
// 能力：并发上限、暂停（只停止派发新任务）、取消单项、按任务身份去重的失败重试、
// 完成汇总、取消/关闭后释放对象 URL、单个失败不影响其他独立下载。

const TASK_STATE = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  CANCELED: 'canceled',
});

const TERMINAL_STATES = new Set([
  TASK_STATE.SUCCEEDED,
  TASK_STATE.FAILED,
  TASK_STATE.CANCELED,
]);

// FNV-1a 32 位哈希：为“任务身份”生成稳定短标识，避免重试产生重复下载。
function hashIdentity(input) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function buildTaskId(url, options = {}) {
  const method = options.method || 'GET';
  const bodyKey = options.body ? String(options.body) : '';
  const identityKey = options.identityKey || '';
  return hashIdentity([method, url, bodyKey, identityKey].join('|'));
}

export class DownloadQueueError extends Error {
  constructor(message, { taskId, name, url, sourceId, sourceVersion } = {}) {
    super(message);
    this.name = 'DownloadQueueError';
    this.taskId = taskId;
    this.causeName = name;
    this.url = url;
    // 来源被移除后仍可定位输入来源与版本。
    this.sourceId = sourceId;
    this.sourceVersion = sourceVersion;
  }
}

export class DownloadQueue extends EventTarget {
  constructor({
    concurrency = 3,
    maxRetries = 3,
    retryBaseDelayMs = 500,
    retryMaxDelayMs = 8000,
    urlFactory = globalThis.URL,
    fetchImpl = globalThis.fetch,
  } = {}) {
    super();
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new TypeError('concurrency 必须是 >= 1 的整数');
    }
    this.concurrency = concurrency;
    this.maxRetries = maxRetries;
    this.retryBaseDelayMs = retryBaseDelayMs;
    this.retryMaxDelayMs = retryMaxDelayMs;
    this._urlFactory = urlFactory;
    this._fetchImpl = fetchImpl;

    this._tasks = new Map(); // taskId -> task
    this._waitQueue = []; // 等待派发的 taskId
    this._active = new Set(); // 运行中的 taskId
    this._paused = false;
    this._closed = false;
  }

  get size() {
    return this._tasks.size;
  }

  get activeCount() {
    return this._active.size;
  }

  get pendingCount() {
    return this._waitQueue.length;
  }

  get paused() {
    return this._paused;
  }

  get closed() {
    return this._closed;
  }

  has(taskId) {
    return this._tasks.has(taskId);
  }

  getTask(taskId) {
    const task = this._tasks.get(taskId);
    return task ? this._snapshot(task) : null;
  }

  listTasks() {
    return Array.from(this._tasks.values(), (task) => this._snapshot(task));
  }

  // 入队：同一任务身份只保留一个任务，重复调用返回既有任务，杜绝重复下载。
  enqueue(request) {
    if (this._closed) {
      throw new DownloadQueueError('队列已关闭，不能再入队');
    }
    if (!request || typeof request.url !== 'string' || request.url.length === 0) {
      throw new TypeError('request.url 必须是非空字符串');
    }
    const taskId = request.taskId || buildTaskId(request.url, request);
    const existing = this._tasks.get(taskId);
    if (existing) {
      return { task: this._snapshot(existing), duplicated: true };
    }

    // 快照来源信息：界面移除来源对象后，任务仍能定位输入来源与版本。
    const source = request.source
      ? {
          id: request.source.id,
          label: request.source.label,
          version: request.source.version,
          url: request.source.url || request.url,
        }
      : { id: taskId, label: request.filename || taskId, version: undefined, url: request.url };

    const task = {
      id: taskId,
      url: request.url,
      method: request.method || 'GET',
      headers: { ...(request.headers || {}) },
      body: request.body,
      filename: request.filename || this._deriveFilename(request.url),
      source,
      state: TASK_STATE.QUEUED,
      attempts: 0,
      maxRetries: Number.isInteger(request.maxRetries) ? request.maxRetries : this.maxRetries,
      objectUrl: null,
      blob: null,
      version: undefined,
      error: null,
      progress: 0,
      receivedBytes: 0,
      totalBytes: 0,
      enqueuedAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      _settle: null,
      _abort: null,
      _retryTimer: null,
      _promise: null,
    };
    task._promise = new Promise((resolve) => {
      task._settle = resolve;
    });

    this._tasks.set(taskId, task);
    this._waitQueue.push(taskId);
    this._emit('task-enqueued', this._snapshot(task));
    this._pump();
    return { task: this._snapshot(task), duplicated: false };
  }

  _deriveFilename(url) {
    try {
      const pathname = new URL(url, 'http://local.invalid').pathname;
      const last = pathname.split('/').filter(Boolean).pop();
      return last ? decodeURIComponent(last) : 'download';
    } catch {
      return 'download';
    }
  }

  _snapshot(task) {
    return {
      id: task.id,
      url: task.url,
      method: task.method,
      filename: task.filename,
      source: { ...task.source },
      state: task.state,
      attempts: task.attempts,
      maxRetries: task.maxRetries,
      objectUrl: task.objectUrl,
      version: task.version,
      error: task.error
        ? {
            message: task.error.message,
            name: task.error.causeName || task.error.name,
            sourceId: task.error.sourceId,
            sourceVersion: task.error.sourceVersion,
          }
        : null,
      progress: task.progress,
      receivedBytes: task.receivedBytes,
      totalBytes: task.totalBytes,
      enqueuedAt: task.enqueuedAt,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
    };
  }

  // 派发循环：仅在未暂停且有空余并发槽时启动新任务。
  _pump() {
    if (this._closed || this._paused) return;
    while (this._active.size < this.concurrency && this._waitQueue.length > 0) {
      const taskId = this._waitQueue.shift();
      const task = this._tasks.get(taskId);
      if (!task || task.state !== TASK_STATE.QUEUED) continue;
      this._active.add(taskId);
      task.state = TASK_STATE.RUNNING;
      task.startedAt = task.startedAt || Date.now();
      this._emit('task-started', this._snapshot(task));
      this._runTask(task);
    }
  }

  async _runTask(task) {
    try {
      const result = await this._attempt(task);
      task.blob = result.blob;
      task.version = result.version;
      task.objectUrl = this._urlFactory.createObjectURL(result.blob);
      task.progress = 1;
      task.receivedBytes = task.totalBytes || result.blob.size;
      this._finish(task, TASK_STATE.SUCCEEDED);
    } catch (error) {
      if (task.state === TASK_STATE.CANCELED) {
        if (!this._closed) this._releaseAfterActive(task);
        return;
      }
      if (task.attempts <= task.maxRetries) {
        this._scheduleRetry(task, error);
        return;
      }
      task.error = this._normalizeError(task, error);
      this._finish(task, TASK_STATE.FAILED);
    }
  }

  async _attempt(task) {
    task.attempts += 1;
    const controller = new AbortController();
    task._abort = controller;
    this._emit('task-attempt', this._snapshot(task));

    const response = await this._fetchImpl(task.url, {
      method: task.method,
      headers: task.headers,
      body: task.body,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new DownloadQueueError(`HTTP ${response.status} ${response.statusText}`, {
        taskId: task.id,
        name: 'HTTPError',
        url: task.url,
        sourceId: task.source.id,
        sourceVersion: task.source.version,
      });
    }
    const version =
      response.headers.get('X-Proxy-Version') ||
      response.headers.get('X-Response-Version') ||
      undefined;
    const totalBytes = Number(response.headers.get('Content-Length')) || 0;
    task.totalBytes = totalBytes;
    const blob = await this._readBody(task, response, totalBytes);
    return { blob, version };
  }

  async _readBody(task, response, totalBytes) {
    if (!response.body || !response.body.getReader) {
      return response.blob();
    }
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      task.receivedBytes = received;
      if (totalBytes > 0) task.progress = Math.min(received / totalBytes, 0.99);
      this._emit('task-progress', this._snapshot(task));
    }
    return new Blob(chunks, { type: response.headers.get('Content-Type') || '' });
  }

  _scheduleRetry(task, error) {
    this._active.delete(task.id);
    task.state = TASK_STATE.QUEUED;
    task._abort = null;
    const delay = Math.min(
      this.retryMaxDelayMs,
      this.retryBaseDelayMs * 2 ** (task.attempts - 1),
    );
    task.error = this._normalizeError(task, error);
    this._emit('task-retry', { task: this._snapshot(task), delayMs: delay });
    task._retryTimer = setTimeout(() => {
      if (task.state === TASK_STATE.CANCELED || this._closed) return;
      if (!this._waitQueue.includes(task.id)) this._waitQueue.push(task.id);
      this._pump();
    }, delay);
  }

  _normalizeError(task, error) {
    if (error instanceof DownloadQueueError) return error;
    return new DownloadQueueError(error?.message || String(error), {
      taskId: task.id,
      name: error?.name || 'Error',
      url: task.url,
      sourceId: task.source.id,
      sourceVersion: task.source.version,
    });
  }

  _finish(task, state) {
    task.state = state;
    task.finishedAt = Date.now();
    task._abort = null;
    this._active.delete(task.id);
    if (state === TASK_STATE.SUCCEEDED) {
      this._emit('task-succeeded', this._snapshot(task));
    } else {
      this._emit('task-failed', this._snapshot(task));
    }
    this._afterSettle(task);
  }

  _releaseAfterActive(task) {
    // 取消发生在一次尝试进行中：活动槽释放后走统一的取消结算。
    this._active.delete(task.id);
    task.finishedAt = Date.now();
    task._abort = null;
    this._revokeObjectUrl(task);
    this._afterSettle(task);
  }

  _afterSettle(task) {
    task._settle(this._snapshot(task));
    this._emit('task-done', this._snapshot(task));
    if (!this._hasPendingWork()) {
      this._emit('queue-drained', this.getSummary());
    }
    this._pump();
  }

  // 等待队列、运行槽、退避计时器中的任务都算未完成工作。
  _hasPendingWork() {
    if (this._active.size > 0 || this._waitQueue.length > 0) return true;
    for (const task of this._tasks.values()) {
      if (!TERMINAL_STATES.has(task.state)) return true;
    }
    return false;
  }

  _revokeObjectUrl(task) {
    if (task.objectUrl) {
      this._urlFactory.revokeObjectURL(task.objectUrl);
      task.objectUrl = null;
    }
  }

  // 取消单项：进行中则中止请求，等待中则移出等待队列；对象 URL 必须释放。
  cancel(taskId) {
    const task = this._tasks.get(taskId);
    if (!task || TERMINAL_STATES.has(task.state)) return false;
    task.state = TASK_STATE.CANCELED;
    task.error = new DownloadQueueError('任务已取消', {
      taskId: task.id,
      name: 'AbortError',
      url: task.url,
      sourceId: task.source.id,
      sourceVersion: task.source.version,
    });
    if (task._retryTimer) {
      clearTimeout(task._retryTimer);
      task._retryTimer = null;
    }
    const waitIndex = this._waitQueue.indexOf(taskId);
    if (waitIndex >= 0) {
      this._waitQueue.splice(waitIndex, 1);
      this._emit('task-canceled', this._snapshot(task));
      this._releaseAfterActive(task);
    } else if (task._abort) {
      task._abort.abort();
      this._emit('task-canceled', this._snapshot(task));
    }
    return true;
  }

  // 暂停只停止派发新任务，不中断运行中的任务，也不删除已完成结果。
  pause() {
    if (this._paused || this._closed) return;
    this._paused = true;
    this._emit('queue-paused', { activeCount: this._active.size, pendingCount: this._waitQueue.length });
  }

  resume() {
    if (!this._paused || this._closed) return;
    this._paused = false;
    this._emit('queue-resumed', { activeCount: this._active.size, pendingCount: this._waitQueue.length });
    this._pump();
  }

  // 手动重试：按任务身份去重。进行中的重复重试返回同一 Promise，不产生第二次下载。
  retry(taskId) {
    const task = this._tasks.get(taskId);
    if (!task) throw new DownloadQueueError(`未知任务 ${taskId}`);
    if (task.state === TASK_STATE.SUCCEEDED) return task._promise;
    if (task.state === TASK_STATE.RUNNING || task.state === TASK_STATE.QUEUED) {
      return task._promise;
    }
    this._revokeObjectUrl(task);
    task.state = TASK_STATE.QUEUED;
    task.error = null;
    task.attempts = 0;
    task.progress = 0;
    task.finishedAt = null;
    task._promise = new Promise((resolve) => {
      task._settle = resolve;
    });
    if (!this._waitQueue.includes(task.id)) this._waitQueue.push(task.id);
    this._emit('task-requeued', this._snapshot(task));
    this._pump();
    return task._promise;
  }

  whenDone(taskId) {
    const task = this._tasks.get(taskId);
    return task ? task._promise : Promise.reject(new DownloadQueueError(`未知任务 ${taskId}`));
  }

  getSummary() {
    const tasks = Array.from(this._tasks.values());
    const summary = {
      total: tasks.length,
      queued: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      canceled: 0,
      totalAttempts: 0,
      bytes: 0,
      activeCount: this._active.size,
      pendingCount: this._waitQueue.length,
      paused: this._paused,
      closed: this._closed,
      tasks: tasks.map((task) => this._snapshot(task)),
    };
    for (const task of tasks) {
      summary[task.state] += 1;
      summary.totalAttempts += task.attempts;
      summary.bytes += task.state === TASK_STATE.SUCCEEDED ? task.receivedBytes : 0;
    }
    return summary;
  }

  // 关闭：中止运行任务、清空等待队列、释放全部对象 URL；之后拒绝新入队。
  close() {
    if (this._closed) return;
    this._closed = true;
    this._paused = false;
    this._waitQueue.length = 0;
    for (const task of this._tasks.values()) {
      if (task._retryTimer) clearTimeout(task._retryTimer);
      if (!TERMINAL_STATES.has(task.state)) {
        task.state = TASK_STATE.CANCELED;
        task.finishedAt = Date.now();
        if (task._abort) task._abort.abort();
        this._revokeObjectUrl(task);
        task._settle(this._snapshot(task));
        this._emit('task-canceled', this._snapshot(task));
      } else {
        this._revokeObjectUrl(task);
      }
    }
    this._active.clear();
    this._emit('queue-closed', this.getSummary());
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

export default DownloadQueue;
