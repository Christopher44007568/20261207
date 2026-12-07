// Table state store and the boundary-controlled API client.
// Every in-flight request owns an AbortController handle that is either
// aborted on supersede or closed during teardown, so no temporary handle
// outlives the table module.

export class TableError extends Error {
  constructor(message, { code = "unavailable", requestId = null } = {}) {
	super(message);
	this.name = "TableError";
	this.code = code;
	this.requestId = requestId;
  }
}

export class TableStore {
  constructor(options = {}) {
	this.baseUrl = options.baseUrl ?? "";
	this.fetchFn = options.fetch ?? globalThis.fetch;
	this.requestIdHeader = options.requestIdHeader ?? "X-Request-Id";
	this.requestIdProvider =
	  options.requestIdProvider ?? defaultRequestIdProvider;

	this.state = {
	  columns: [],
	  rows: [],
	  totalRows: 0,
	  revision: 0,
	  currentRow: 1,
	  currentColumn: "",
	  sort: [],
	  selection: { start: 0, end: 0 },
	  selectedCount: 0,
	  viewStart: 1,
	  viewEnd: 0,
	};
	this.listeners = new Set();
	this.inflight = new Map();
	this.destroyed = false;
  }

  subscribe(listener) {
	this.listeners.add(listener);
	return () => this.listeners.delete(listener);
  }

  getState() {
	return this.state;
  }

  patch(partial) {
	this.state = { ...this.state, ...partial };
	for (const listener of this.listeners) {
	  listener(this.state);
	}
  }

  // request aborts any previous request for the same channel so rapid
  // navigation cannot let a stale response overwrite the newest position.
  async request(channel, path, options = {}) {
	if (this.destroyed) {
	  throw new TableError("表格模块已关闭", { code: "destroyed" });
	}
	this._abortChannel(channel);

	const controller = new AbortController();
	this.inflight.set(channel, controller);
	const requestId = this.requestIdProvider();

	const headers = {
	  "Content-Type": "application/json",
	  [this.requestIdHeader]: requestId,
	  ...(options.headers ?? {}),
	};

	try {
	  const response = await this.fetchFn(this.baseUrl + path, {
		method: options.method ?? "GET",
		headers,
		body: options.body ? JSON.stringify(options.body) : undefined,
		signal: controller.signal,
	  });
	  return await this._interpret(response, requestId);
	} catch (error) {
	  if (error.name === "AbortError") {
		throw new TableError("请求已被更新的操作取代", {
		  code: "aborted",
		  requestId,
		});
	  }
	  if (error instanceof TableError) {
		throw error;
	  }
	  throw new TableError(error.message ?? "网络请求失败", {
		code: "network",
		requestId,
	  });
	} finally {
	  if (this.inflight.get(channel) === controller) {
		this.inflight.delete(channel);
	  }
	}
  }

  async _interpret(response, requestId) {
	const payload = await response.json().catch(() => null);
	if (!response.ok || payload === null || payload.error) {
	  // Honest failure: surface the service error instead of fabricating
	  // a complete-looking summary.
	  const message =
		payload?.error ?? `服务返回错误状态 ${response.status}`;
	  throw new TableError(message, {
		code: `http_${response.status}`,
		requestId: payload?.requestId ?? requestId,
	  });
	}
	return { payload, requestId: response.headers?.get?.(this.requestIdHeader) ?? requestId };
  }

  async fetchWindow(start, limit) {
	const params = new URLSearchParams({
	  start: String(start),
	  limit: String(limit),
	});
	const { payload } = await this.request(
	  "window",
	  `/api/table/window?${params.toString()}`,
	);
	this.patch({
	  columns: payload.columns,
	  rows: payload.rows,
	  totalRows: payload.totalRows,
	  revision: payload.revision,
	  viewStart: payload.start,
	  viewEnd: payload.end,
	  currentColumn: this.state.currentColumn || payload.columns?.[0]?.key || "",
	});
	return payload;
  }

  async fetchSummary() {
	const body = {
	  currentRow: this.state.currentRow,
	  currentColumn: this.state.currentColumn,
	  viewStart: this.state.viewStart,
	  viewEnd: this.state.viewEnd,
	};
	const { payload, requestId } = await this.request(
	  "summary",
	  "/api/table/summary",
	  { method: "POST", body },
	);
	this.patch({
	  revision: payload.revision,
	  sort: payload.sort,
	  selection: payload.selection,
	  selectedCount: payload.selectedCount,
	});
	return { summary: payload, requestId };
  }

  async setSort(rules) {
	const { payload } = await this.request("sort", "/api/table/sort", {
	  method: "POST",
	  body: { sort: rules },
	});
	this.patch({
	  columns: payload.columns,
	  rows: payload.rows,
	  totalRows: payload.totalRows,
	  revision: payload.revision,
	  viewStart: payload.start,
	  viewEnd: payload.end,
	  sort: rules,
	});
	return payload;
  }

  async setSelection(selectedRows) {
	const { payload } = await this.request(
	  "selection",
	  "/api/table/selection",
	  { method: "POST", body: { selectedRows } },
	);
	this.patch({
	  revision: payload.revision,
	  selection: payload.selection,
	  selectedCount: payload.selectedCount,
	});
	return payload;
  }

  moveFocus(row, column) {
	this.patch({
	  currentRow: clamp(row, 1, Math.max(1, this.state.totalRows)),
	  currentColumn: column || this.state.currentColumn,
	});
  }

  applyWindow(viewStart, viewEnd) {
	this.patch({ viewStart, viewEnd });
  }

  _abortChannel(channel) {
	const previous = this.inflight.get(channel);
	if (previous) {
	  previous.abort();
	  this.inflight.delete(channel);
	}
  }

  // destroy aborts every in-flight handle and locks the store so later
  // calls cannot start new network work.
  destroy() {
	this.destroyed = true;
	for (const controller of this.inflight.values()) {
	  controller.abort();
	}
	this.inflight.clear();
	this.listeners.clear();
  }
}

export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function defaultRequestIdProvider() {
  const random = globalThis.crypto?.randomUUID
	? globalThis.crypto.randomUUID()
	: `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `cli-${random}`;
}
