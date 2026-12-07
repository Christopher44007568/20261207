import { createIdleCompatibility } from "./idle.js";

let schedulerSerial = 0;

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function normalizeError(error) {
  if (!error) {
    return "未知错误";
  }
  if (typeof error === "string") {
    return error;
  }
  return error.reason || error.message || String(error);
}

export class LongListSliceScheduler {
  constructor(options) {
    if (typeof options?.fetchSlice !== "function") {
      throw new TypeError("fetchSlice 必须是一个函数");
    }
    this.fetchSlice = options.fetchSlice;
    this.idle = options.idle ?? createIdleCompatibility(options.scope ?? globalThis);
    this.onChange = options.onChange ?? (() => {});
    this.onEvent = options.onEvent ?? (() => {});
    this.now = options.now ?? (() => Date.now());
    this.setTimer = options.setTimeout ?? ((fn, delay) => setTimeout(fn, delay));
    this.queueTask = options.queueMicrotask ?? ((fn) => queueMicrotask(fn));
    this.createController = options.createAbortController
      ?? (() => new AbortController());

    this.sliceSize = Math.max(1, options.sliceSize ?? 120);
    this.rowHeight = Math.max(1, options.rowHeight ?? 46);
    this.overscanRows = Math.max(0, options.overscanRows ?? 7);
    this.backgroundSlices = Math.max(0, options.backgroundSlices ?? 4);
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 3);
    this.inputQuietMs = Math.max(0, options.inputQuietMs ?? 140);
    this.idleTimeout = Math.max(1, options.idleTimeout ?? 1200);

    this.serial = ++schedulerSerial;
    this.epoch = 0;
    this.page = "";
    this.total = 0;
    this.identity = null;
    this.viewportToken = 0;
    this.inputToken = 0;
    this.viewport = { scrollTop: 0, height: 600 };
    this.desired = { visible: [], overscan: [], background: [] };
    this.tasks = new Map();
    this.pageCaches = new Map();
    this.eventLog = [];
    this.active = 0;
    this.flushQueued = false;
    this.idleHandle = null;
    this.resumeTimer = null;
    this.inputQuietUntil = 0;
    this.destroyed = false;
    this.lastChangeReason = "init";
    this.requestSerial = 0;
  }

  setPage(page, total, reason = "page-switch", viewport = null) {
    if (!page || this.destroyed) {
      return;
    }
    if (page === this.page && this.epoch > 0) {
      this.total = Math.max(0, total ?? this.total);
      this._refreshDesired(reason);
      return;
    }

    this._cancelAllTasks("切页后旧切片身份失效");
    this._clearTimers();
    this.epoch += 1;
    this.viewportToken += 1;
    this.inputToken += 1;
    this.page = page;
    this.total = Math.max(0, total ?? 0);
    if (viewport?.height !== undefined) {
      this.viewport.height = Math.max(1, Number(viewport.height));
    }
    this.viewport.scrollTop = viewport?.scrollTop === undefined
      ? 0
      : Math.max(0, Number(viewport.scrollTop));
    this.viewportToken = 0;
    this.inputQuietUntil = 0;
    this.identity = this._newIdentity(reason);
    this.desired = { visible: [], overscan: [], background: [] };
    this._emit(reason);
    this._refreshDesired(reason);
  }

  setViewport({ scrollTop, height, total } = {}) {
    if (this.destroyed) {
      return;
    }
    const nextTop = Math.max(0, Number(scrollTop ?? this.viewport.scrollTop));
    const nextHeight = Math.max(1, Number(height ?? this.viewport.height));
    const maxTop = Math.max(0, this.total * this.rowHeight - nextHeight);
    this.viewport.scrollTop = Math.min(maxTop, nextTop);
    this.viewport.height = nextHeight;
    if (total !== undefined) {
      this.total = Math.max(0, Number(total));
    }
    this._beginInteraction("viewport");
    this._refreshDesired("viewport");
  }

  handleInput(kind = "input") {
    if (this.destroyed) {
      return;
    }
    this._beginInteraction(kind);
    this._refreshDesired("input-priority");
  }

  _beginInteraction(kind) {
    this.viewportToken += 1;
    this.inputToken += 1;
    this.inputQuietUntil = this.now() + this.inputQuietMs;
    this.identity = this._newIdentity(kind, this.identity?.schedulerId);
    this._cancelIdle();
    this._cancelBackgroundTasks(`输入事件 ${kind} 优先，取消后台填充`);
    if (this.resumeTimer !== null) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
    const token = this.inputToken;
    this.resumeTimer = this.setTimer(() => {
      this.resumeTimer = null;
      if (this.destroyed || token !== this.inputToken) {
        return;
      }
      this._scheduleIdle();
    }, this.inputQuietMs + 1);
    this._log({
      kind: "priority",
      source: kind,
      reason: "用户输入优先，后台填充暂停",
      coordinate: this._coordinateForSlice(this._firstVisibleSlice()),
    });
  }

  _newIdentity(reason, schedulerId) {
    return Object.freeze({
      schedulerId: schedulerId ?? `lls-${this.serial}-${this.epoch}`,
      page: this.page,
      epoch: this.epoch,
      viewportToken: this.viewportToken,
      inputToken: this.inputToken,
      reason,
    });
  }

  _refreshDesired(reason) {
    if (this.destroyed || !this.page) {
      return;
    }
    const geometry = this._geometry();
    const next = this._slicePools(geometry);
    const wanted = new Set([...next.visible, ...next.overscan, ...next.background]);
    this.desired = next;

    for (const task of [...this.tasks.values()]) {
      if (!wanted.has(task.slice)) {
        this._cancelTask(task, "视口变化后切片已过期");
        continue;
      }
      if (task.priority === "background" && (next.visible.includes(task.slice) || next.overscan.includes(task.slice))) {
        task.priority = "urgent";
        task.source = reason === "input-priority" ? "input-priority" : "viewport-priority";
        if (task.status === "queued") {
          this._cancelIdle();
        }
      }
    }

    const urgentSlices = [...next.visible, ...next.overscan];
    const urgentSource = reason === "page-switch"
      ? "page-switch"
      : (reason === "input-priority" ? "input-priority" : "viewport");
    for (const slice of urgentSlices) {
      this._ensureTask(slice, "urgent", urgentSource, geometry);
    }
    for (const slice of next.background) {
      this._ensureTask(slice, "background", "background-idle", geometry);
    }

    this._queueUrgentFlush();
    this._scheduleIdle();
    this.lastChangeReason = reason;
    this._emit(reason);
  }

  _geometry() {
    const firstVisibleRow = clamp(
      Math.floor(this.viewport.scrollTop / this.rowHeight),
      0,
      Math.max(0, this.total - 1),
    );
    const lastVisibleRow = clamp(
      Math.ceil((this.viewport.scrollTop + this.viewport.height) / this.rowHeight) - 1,
      0,
      Math.max(0, this.total - 1),
    );
    const firstRow = Math.max(0, firstVisibleRow - this.overscanRows);
    const lastRow = Math.min(Math.max(0, this.total - 1), lastVisibleRow + this.overscanRows);
    const visibleFirst = Math.floor(firstVisibleRow / this.sliceSize);
    const visibleLast = Math.floor(lastVisibleRow / this.sliceSize);
    const firstSlice = Math.floor(firstRow / this.sliceSize);
    const lastSlice = Math.floor(lastRow / this.sliceSize);
    return { firstVisibleRow, lastVisibleRow, firstRow, lastRow, visibleFirst, visibleLast, firstSlice, lastSlice };
  }

  _slicePools(geometry) {
    const sliceCount = Math.ceil(this.total / this.sliceSize);
    const visible = [];
    for (let slice = geometry.visibleFirst; slice <= geometry.visibleLast; slice += 1) {
      visible.push(slice);
    }
    const overscan = [];
    for (let slice = geometry.firstSlice; slice <= geometry.lastSlice; slice += 1) {
      if (!visible.includes(slice)) {
        overscan.push(slice);
      }
    }
    const center = (geometry.visibleFirst + geometry.visibleLast) / 2;
    const candidates = [];
    for (let slice = Math.max(0, geometry.firstSlice - this.backgroundSlices);
      slice <= Math.min(sliceCount - 1, geometry.lastSlice + this.backgroundSlices);
      slice += 1) {
      if (!visible.includes(slice) && !overscan.includes(slice)) {
        candidates.push({ slice, distance: Math.abs(slice - center) });
      }
    }
    candidates.sort((a, b) => a.distance - b.distance || a.slice - b.slice);
    const background = candidates.slice(0, this.backgroundSlices * 2).map((entry) => entry.slice);
    return { visible, overscan, background };
  }

  _ensureTask(slice, priority, source, geometry) {
    if (slice < 0 || slice >= Math.ceil(this.total / this.sliceSize)) {
      return null;
    }
    const key = this._taskKey(slice);
    const existing = this.tasks.get(key);
    if (existing) {
      return existing;
    }
    const start = slice * this.sliceSize;
    const limit = Math.min(this.sliceSize, this.total - start);
    if (limit <= 0) {
      return null;
    }
    const entry = this._cacheEntry(slice);
    if (entry && entry.state === "ready") {
      return null;
    }
    const task = {
      key,
      page: this.page,
      epoch: this.epoch,
      slice,
      start,
      limit,
      priority,
      source,
      status: "queued",
      distance: Math.abs(slice - ((geometry.visibleFirst + geometry.visibleLast) / 2)),
      controller: null,
      idleHandle: null,
      released: false,
      startedAt: 0,
    };
    this.tasks.set(key, task);
    return task;
  }

  _queueUrgentFlush() {
    if (this.flushQueued || this.destroyed) {
      return;
    }
    this.flushQueued = true;
    this.queueTask(() => {
      this.flushQueued = false;
      this._flushUrgent();
    });
  }

  _flushUrgent() {
    if (this.destroyed) {
      return;
    }
    const queued = [...this.tasks.values()]
      .filter((task) => task.status === "queued" && task.priority === "urgent")
      .sort((a, b) => {
        const visibleA = this.desired.visible.includes(a.slice) ? 0 : 1;
        const visibleB = this.desired.visible.includes(b.slice) ? 0 : 1;
        return visibleA - visibleB || a.distance - b.distance || a.slice - b.slice;
      });
    for (const task of queued) {
      if (this.active >= this.maxConcurrent) {
        break;
      }
      if (task.status === "queued") {
        this._startTask(task);
      }
    }
  }

  _startTask(task) {
    if (task.status !== "queued" || this.destroyed) {
      return;
    }
    const cache = this._cacheEntry(task.slice);
    if (cache && cache.state === "ready") {
      this.tasks.delete(task.key);
      return;
    }
    task.status = "loading";
    task.startedAt = this.now();
    task.controller = this.createController();
    task.requestId = `lls-${this.serial}-${task.epoch}-${task.slice}-${++this.requestSerial}`;
    this.active += 1;
    const signal = task.controller?.signal;
    const request = {
      page: task.page,
      slice: task.slice,
      start: task.start,
      limit: task.limit,
      source: task.source,
      requestId: task.requestId,
      signal,
      identity: this._identitySnapshot(task.epoch),
    };

    Promise.resolve()
      .then(() => this.fetchSlice(request))
      .then((response) => this._finishTask(task, response, null))
      .catch((error) => this._finishTask(task, null, error));
  }

  _finishTask(task, response, error) {
    if (task.released) {
      return;
    }
    const canceled = task.status === "canceled" || task.controller?.signal?.aborted;
    this._releaseTask(task);

    if (error && !canceled) {
      const reason = normalizeError(error);
      this._pageCache(task.page).set(task.slice, {
        state: "error",
        reason,
        source: task.source,
        requestId: task.requestId,
        coordinate: this._coordinateForSlice(task.slice),
        failedAt: this.now(),
      });
      if (this.tasks.get(task.key) === task) {
        this.tasks.delete(task.key);
      }
      this._log({
        kind: "failed",
        source: task.source,
        coordinate: this._coordinateForSlice(task.slice),
        reason,
      });
      if (task.epoch === this.epoch && task.page === this.page) {
        this._emit("slice-error");
        this._queueUrgentFlush();
        this._scheduleIdle();
      }
      return;
    }

    if (error) {
      return;
    }

    const records = Array.isArray(response) ? response : (response?.records ?? []);
    this._pageCache(task.page).set(task.slice, {
      state: "ready",
      records,
      source: task.source,
      requestId: task.requestId,
      callOrder: response?.callOrder ?? null,
      coordinate: this._coordinateForSlice(task.slice),
      loadedAt: this.now(),
    });
    if (this.tasks.get(task.key) === task) {
      this.tasks.delete(task.key);
    }
    if (task.epoch === this.epoch && task.page === this.page) {
      this._log({
        kind: "completed",
        source: task.source,
        coordinate: this._coordinateForSlice(task.slice),
        reason: `完成 ${records.length} 条记录`,
        callOrder: response?.callOrder,
      });
      this._emit("slice-ready");
      this._queueUrgentFlush();
      this._scheduleIdle();
    }
  }

  _releaseTask(task) {
    if (task.released) {
      return;
    }
    task.released = true;
    this.active = Math.max(0, this.active - 1);
  }

  _cancelTask(task, reason) {
    if (task.status === "canceled" || task.released) {
      return;
    }
    const wasLoading = task.status === "loading";
    task.status = "canceled";
    if (wasLoading) {
      this._releaseTask(task);
    }
    if (task.controller) {
      task.controller.abort(reason);
    }
    if (task.idleHandle) {
      task.idleHandle.cancel();
      task.idleHandle = null;
    }
    if (this.tasks.get(task.key) === task) {
      this.tasks.delete(task.key);
    }
    this._log({
      kind: "canceled",
      source: task.source,
      coordinate: this._coordinateForSlice(task.slice),
      reason,
    });
  }

  _cancelBackgroundTasks(reason) {
    for (const task of [...this.tasks.values()]) {
      if (task.priority === "background") {
        this._cancelTask(task, reason);
      }
    }
  }

  _cancelAllTasks(reason) {
    for (const task of [...this.tasks.values()]) {
      this._cancelTask(task, reason);
    }
    this.tasks.clear();
    this.flushQueued = false;
  }

  _cancelIdle() {
    if (this.idleHandle) {
      this.idleHandle.cancel();
      this.idleHandle = null;
    }
  }

  _scheduleIdle() {
    if (this.destroyed || this.idleHandle || this.active >= this.maxConcurrent) {
      return;
    }
    if (this.now() < this.inputQuietUntil) {
      return;
    }
    if (this._hasUrgentQueued() || !this._nextBackgroundTask()) {
      return;
    }
    this.idleHandle = this.idle.request((deadline) => {
      this.idleHandle = null;
      this._runIdle(deadline);
    }, { timeout: this.idleTimeout });
  }

  _runIdle(deadline) {
    if (this.destroyed || this.now() < this.inputQuietUntil) {
      return;
    }
    const budget = deadline?.timeRemaining ? deadline.timeRemaining() : 5;
    let started = 0;
    while (this.active < this.maxConcurrent && started < 2) {
      const task = this._nextBackgroundTask();
      if (!task) {
        break;
      }
      this._startTask(task);
      started += 1;
      if (budget <= 1 && started >= 1) {
        break;
      }
    }
    this._scheduleIdle();
  }

  _nextBackgroundTask() {
    return [...this.tasks.values()]
      .filter((task) => task.status === "queued" && task.priority === "background")
      .sort((a, b) => a.distance - b.distance || a.slice - b.slice)[0] ?? null;
  }

  _hasUrgentQueued() {
    return [...this.tasks.values()].some((task) => task.status === "queued" && task.priority === "urgent");
  }

  retry(slice, source = "recovery") {
    if (!this.page || this.destroyed) {
      return null;
    }
    this._pageCache(this.page).delete(slice);
    const key = this._taskKey(slice);
    const existing = this.tasks.get(key);
    if (existing) {
      this._cancelTask(existing, "用户重试覆盖旧任务");
    }
    const geometry = this._geometry();
    const task = this._ensureTask(slice, "urgent", source, geometry);
    if (task) {
      task.distance = 0;
      this._queueUrgentFlush();
    }
    this._emit("recovery");
    return this._coordinateForSlice(slice);
  }

  getRenderRows() {
    if (!this.page || this.total <= 0) {
      return { firstRow: 0, lastRow: -1, rows: [] };
    }
    const firstRow = Math.max(0, Math.floor(this.viewport.scrollTop / this.rowHeight) - this.overscanRows);
    const lastRow = Math.min(
      this.total - 1,
      Math.ceil((this.viewport.scrollTop + this.viewport.height) / this.rowHeight) + this.overscanRows,
    );
    const cache = this._pageCache(this.page);
    const rows = [];
    for (let row = firstRow; row <= lastRow; row += 1) {
      const slice = Math.floor(row / this.sliceSize);
      const entry = cache.get(slice);
      const record = entry?.state === "ready"
        ? (entry.records[row - slice * this.sliceSize] ?? null)
        : null;
      rows.push({ row, loaded: Boolean(record), record });
    }
    return { firstRow, lastRow, rows };
  }

  getSnapshot() {
    const geometry = this._geometry();
    const cache = this._pageCache(this.page);
    let readySlices = 0;
    let errorSlices = 0;
    for (const entry of cache.values()) {
      if (entry.state === "ready") {
        readySlices += 1;
      } else if (entry.state === "error") {
        errorSlices += 1;
      }
    }
    const pending = [...this.tasks.values()].map((task) => ({
      kind: "pending",
      source: task.source,
      priority: task.priority,
      state: task.status,
      coordinate: this._coordinateForSlice(task.slice, task.page),
      todoCoordinate: this._coordinateForSlice(task.slice, task.page),
      reason: task.status === "loading" ? "切片请求进行中" : "切片等待调度",
      requestId: task.requestId ?? null,
    }));
    return {
      scheduler: "长列表切片调度器",
      identity: this.identity,
      page: this.page,
      epoch: this.epoch,
      viewportToken: this.viewportToken,
      inputToken: this.inputToken,
      active: this.active,
      pendingCount: pending.length,
      readySlices,
      errorSlices,
      sliceSize: this.sliceSize,
      rowHeight: this.rowHeight,
      total: this.total,
      geometry: {
        firstVisibleRow: geometry.firstVisibleRow,
        lastVisibleRow: geometry.lastVisibleRow,
        firstRow: geometry.firstRow,
        lastRow: geometry.lastRow,
      },
      desired: {
        visible: [...this.desired.visible],
        overscan: [...this.desired.overscan],
        background: [...this.desired.background],
      },
      pending,
      differences: this.listDifferences(),
      lastChangeReason: this.lastChangeReason,
      idleMode: this.idle.mode,
      inputQuietRemaining: Math.max(0, this.inputQuietUntil - this.now()),
    };
  }

  listDifferences() {
    const differences = [];
    for (const task of this.tasks.values()) {
      differences.push({
        kind: "pending",
        source: task.source,
        coordinate: this._coordinateForSlice(task.slice, task.page),
        todoCoordinate: this._coordinateForSlice(task.slice, task.page),
        reason: task.status === "loading" ? "切片请求进行中" : "等待空闲或视口调度",
      });
    }
    for (const [slice, entry] of this._pageCache(this.page)) {
      if (entry.state === "error") {
        differences.push({
          kind: "failed",
          source: entry.source,
          coordinate: entry.coordinate,
          todoCoordinate: this._coordinateForSlice(slice),
          reason: entry.reason,
        });
      }
    }
    for (const event of [...this.eventLog].reverse()) {
      if (event.kind === "canceled" && event.coordinate?.page === this.page) {
        differences.push({
          kind: "canceled",
          source: event.source,
          coordinate: event.coordinate,
          todoCoordinate: event.coordinate,
          reason: event.reason,
        });
      }
      if (differences.length >= 40) {
        break;
      }
    }
    return differences;
  }

  destroy() {
    this._cancelAllTasks("调度器销毁");
    this._clearTimers();
    this.destroyed = true;
    this.epoch += 1;
    this.identity = this._newIdentity("destroy", this.identity?.schedulerId);
  }

  _clearTimers() {
    this._cancelIdle();
    if (this.resumeTimer !== null) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
  }

  _pageCache(page = this.page) {
    if (!this.pageCaches.has(page)) {
      this.pageCaches.set(page, new Map());
    }
    return this.pageCaches.get(page);
  }

  _cacheEntry(slice) {
    return this._pageCache(this.page).get(slice);
  }

  _taskKey(slice) {
    return `${this.page}:${slice}`;
  }

  _coordinateForSlice(slice, page = this.page) {
    const start = Math.max(0, slice * this.sliceSize);
    const end = Math.min(this.total - 1, start + this.sliceSize - 1);
    return { page, slice, start, end };
  }

  _firstVisibleSlice() {
    return Math.floor(this._geometry().firstVisibleRow / this.sliceSize);
  }

  _identitySnapshot(epoch) {
    if (this.identity && epoch === this.epoch) {
      return this.identity;
    }
    return {
      schedulerId: `lls-${this.serial}-${epoch}`,
      page: this.page,
      epoch,
      viewportToken: this.viewportToken,
      inputToken: this.inputToken,
      reason: "stale",
    };
  }

  _log(event) {
    this.eventLog.push({
      ...event,
      page: event.coordinate?.page ?? this.page,
      at: this.now(),
    });
    if (this.eventLog.length > 160) {
      this.eventLog.splice(0, this.eventLog.length - 160);
    }
    this.onEvent(this.eventLog[this.eventLog.length - 1]);
  }

  _emit(reason) {
    if (this.destroyed) {
      return;
    }
    this.lastChangeReason = reason;
    this.onChange(this.getSnapshot());
  }
}
