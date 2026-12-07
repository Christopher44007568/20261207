import { LongListSliceScheduler } from "./slice-scheduler.js";

const ui = {
  connectionDot: document.querySelector("#connection-dot"),
  connectionText: document.querySelector("#connection-text"),
  injectFailure: document.querySelector("#inject-failure"),
  identityChip: document.querySelector("#identity-chip"),
  pageTabs: document.querySelector("#page-tabs"),
  jumpInput: document.querySelector("#jump-input"),
  jumpButton: document.querySelector("#jump-button"),
  topButton: document.querySelector("#top-button"),
  stressButton: document.querySelector("#stress-button"),
  inputNote: document.querySelector("#input-note"),
  viewport: document.querySelector("#list-viewport"),
  spacer: document.querySelector("#list-spacer"),
  rowsLayer: document.querySelector("#rows-layer"),
  rangeStart: document.querySelector("#range-start"),
  rangeEnd: document.querySelector("#range-end"),
  errorBanner: document.querySelector("#error-banner"),
  errorReason: document.querySelector("#error-reason"),
  retryButton: document.querySelector("#retry-button"),
  visibleSummary: document.querySelector("#visible-summary"),
  schedulingSummary: document.querySelector("#scheduling-summary"),
  metricIdentity: document.querySelector("#metric-identity"),
  metricEpoch: document.querySelector("#metric-epoch"),
  metricReady: document.querySelector("#metric-ready"),
  metricPending: document.querySelector("#metric-pending"),
  metricIdle: document.querySelector("#metric-idle"),
  metricInput: document.querySelector("#metric-input"),
  diffCount: document.querySelector("#diff-count"),
  diffList: document.querySelector("#diff-list"),
  callList: document.querySelector("#call-list"),
  refreshCalls: document.querySelector("#refresh-calls"),
};

const state = {
  meta: null,
  pageId: null,
  pageTotal: 0,
  snapshot: null,
  injectFailure: false,
  renderQueued: false,
  retrySlice: null,
  callRequestActive: false,
  callsRefreshTimer: null,
  lastCallsRefresh: 0,
  callsTimer: null,
  stressRunning: false,
  pageSwitchSerial: 0,
  lastViewport: { top: 0, height: 0, page: "" },
};

let scheduler = null;

async function getJSON(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Accept: "application/json", ...(options.headers ?? {}) },
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok || data?.ok === false) {
    const error = new Error(
      data?.error?.reason
      || `HTTP ${response.status} ${response.statusText || "请求失败"}`,
    );
    error.code = data?.error?.code ?? "http_error";
    error.coordinate = data?.coordinate ?? null;
    error.callOrder = data?.callOrder ?? null;
    throw error;
  }
  return data;
}

async function fetchSlice(request) {
  const injectError = state.injectFailure;
  if (injectError) {
    state.injectFailure = false;
    ui.injectFailure.checked = false;
  }
  const query = new URLSearchParams({
    page: request.page,
    start: String(request.start),
    limit: String(request.limit),
    source: request.source,
    requestId: request.requestId,
  });
  if (injectError) {
    query.set("injectError", "1");
  }
  return getJSON(`/api/records?${query}`, { signal: request.signal });
}

async function boot() {
  setConnection("loading", "正在连接 Go 服务");
  try {
    const meta = await getJSON("/api/meta");
    state.meta = meta;
    setConnection("online", `Go 调度器在线 · ${meta.pages.length} 页 · ${meta.sliceSize} 行/切片`);
    buildPageTabs(meta);
    scheduler = new LongListSliceScheduler({
      fetchSlice,
      sliceSize: meta.sliceSize,
      rowHeight: meta.rowHeight,
      overscanRows: Math.ceil((meta.overscan ?? 260) / meta.rowHeight),
      inputQuietMs: 140,
      maxConcurrent: 3,
      onChange: (snapshot) => {
        state.snapshot = snapshot;
        scheduleRender();
        scheduleCallsRefresh();
      },
    });
    exposeDebugHandle();
    const firstPage = meta.pages[0];
    choosePage(firstPage.id, "page-switch");
    state.callsTimer = setInterval(refreshCalls, 2000);
    refreshCalls();
  } catch (error) {
    setConnection("error", `Go 服务不可达：${error.message}`);
    ui.rowsLayer.replaceChildren(makeEmptyNode("无法加载数据元信息，请确认 Go 进程已启动。"));
  }
}

function buildPageTabs(meta) {
  const nodes = meta.pages.map((page) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "page-tab";
    button.dataset.page = page.id;
    button.setAttribute("role", "tab");
    button.innerHTML = `
      <span class="tab-label"></span>
      <span class="tab-count">${formatNumber(page.total)} 行</span>
      <span class="tab-description"></span>
    `;
    button.querySelector(".tab-label").textContent = page.label;
    button.querySelector(".tab-description").textContent = page.description;
    button.addEventListener("click", () => choosePage(page.id, "tab-click"));
    return button;
  });
  ui.pageTabs.replaceChildren(...nodes);
}

function choosePage(pageId, reason) {
  if (!scheduler || !state.meta || state.pageId === pageId) {
    return;
  }
  const page = state.meta.pages.find((entry) => entry.id === pageId);
  if (!page) {
    return;
  }
  state.pageSwitchSerial += 1;
  state.pageId = pageId;
  state.pageTotal = page.total;
  state.retrySlice = null;
  state.snapshot = null;
  ui.viewport.scrollTop = 0;
  ui.spacer.style.height = `${page.total * state.meta.rowHeight}px`;
  ui.jumpInput.max = String(page.total);
  ui.jumpInput.placeholder = `1 – ${formatNumber(page.total)}`;
  for (const tab of ui.pageTabs.querySelectorAll(".page-tab")) {
    const active = tab.dataset.page === pageId;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  const height = ui.viewport.clientHeight || 560;
  scheduler.setPage(pageId, page.total, reason, {
    scrollTop: 0,
    height,
  });
  state.lastViewport = { top: 0, height, page: pageId };
  scheduleRender();
  refreshCalls();
}

function syncViewport() {
  if (!scheduler || !state.pageTotal) {
    return;
  }
  const height = ui.viewport.clientHeight || 560;
  const top = ui.viewport.scrollTop;
  if (
    state.lastViewport.page === scheduler.page
    && state.lastViewport.top === top
    && state.lastViewport.height === height
  ) {
    return;
  }
  state.lastViewport = { top, height, page: scheduler.page };
  scheduler.setViewport({
    scrollTop: top,
    height,
    total: state.pageTotal,
  });
  scheduleRender();
}

function jumpToRow(rowOneBased) {
  if (!scheduler || !state.pageTotal) {
    return;
  }
  const row = clampNumber(Math.round(rowOneBased) - 1, 0, state.pageTotal - 1);
  scheduler.handleInput("jump-input");
  const top = Math.max(0, row * state.meta.rowHeight - Math.floor(ui.viewport.clientHeight * 0.22));
  ui.viewport.scrollTop = top;
  syncViewport();
}

function jumpToTop() {
  if (!scheduler) {
    return;
  }
  scheduler.handleInput("back-to-top");
  ui.viewport.scrollTop = 0;
  syncViewport();
}

async function runStressScroll() {
  if (state.stressRunning || !state.pageTotal) {
    return;
  }
  state.stressRunning = true;
  ui.stressButton.disabled = true;
  ui.schedulingSummary.textContent = "快速滚动演练：连续取消过期切片";
  const travel = Math.max(0, state.pageTotal * state.meta.rowHeight - ui.viewport.clientHeight);
  const positions = [0.42, 0.91, 0.12, 0.73, 0.96, 0.0];
  try {
    for (const ratio of positions) {
      scheduler.handleInput("stress-scroll");
      ui.viewport.scrollTop = Math.round(travel * ratio);
      syncViewport();
      await delay(110);
    }
    ui.schedulingSummary.textContent = "已回到顶部；旧切片请求已取消，完成缓存保留";
  } finally {
    state.stressRunning = false;
    ui.stressButton.disabled = false;
  }
}

function scheduleRender() {
  if (state.renderQueued) {
    return;
  }
  state.renderQueued = true;
  requestAnimationFrame(() => {
    state.renderQueued = false;
    render();
  });
}

function render() {
  if (!scheduler || !state.meta || !state.snapshot) {
    return;
  }
  renderRows();
  renderMetrics();
  renderDifferences();
}

function renderRows() {
  const snapshot = state.snapshot;
  const result = scheduler.getRenderRows();
  if (result.rows.length === 0) {
    ui.rowsLayer.replaceChildren(makeEmptyNode("当前页面没有可渲染的记录。"));
    return;
  }
  const nodes = result.rows.map((row) => {
    if (!row.loaded) {
      return makePendingRow(row.row, snapshot);
    }
    return makeLoadedRow(row.row, row.record);
  });
  ui.rowsLayer.replaceChildren(...nodes);

  ui.rangeStart.textContent = `第 ${formatNumber(result.firstRow + 1)} 行`;
  ui.rangeEnd.textContent = `第 ${formatNumber(result.lastRow + 1)} 行`;
  const visible = snapshot.geometry;
  ui.visibleSummary.textContent = `可见 ${formatNumber(visible.firstVisibleRow + 1)}–${formatNumber(visible.lastVisibleRow + 1)} 行，共 ${formatNumber(snapshot.total)} 行`;
}

function makeLoadedRow(row, record) {
  const node = document.createElement("div");
  node.className = "record-row";
  node.style.top = `${row * state.meta.rowHeight}px`;
  node.setAttribute("role", "row");

  const number = document.createElement("span");
  number.className = "row-number";
  number.textContent = `#${formatNumber(record.index)}`;

  const main = document.createElement("div");
  main.className = "record-main";
  const title = document.createElement("strong");
  title.textContent = record.title;
  const subtitle = document.createElement("span");
  subtitle.textContent = record.subtitle;
  main.append(title, subtitle);

  const owner = document.createElement("span");
  owner.className = "owner";
  owner.textContent = record.owner;

  const status = document.createElement("span");
  status.className = `status-badge status-${statusClass(record.status)}`;
  status.textContent = record.status;

  const duration = document.createElement("span");
  duration.className = "duration";
  duration.textContent = record.duration;

  node.append(number, main, owner, status, duration);
  return node;
}

function makePendingRow(row, snapshot) {
  const slice = Math.floor(row / snapshot.sliceSize);
  const node = document.createElement("div");
  node.className = "record-row pending-row";
  node.style.top = `${row * state.meta.rowHeight}px`;
  node.setAttribute("role", "row");

  const number = document.createElement("span");
  number.className = "row-number";
  number.textContent = `#${formatNumber(row + 1)}`;

  const skeleton = document.createElement("div");
  skeleton.className = "skeleton";
  const lineA = document.createElement("span");
  const lineB = document.createElement("span");
  skeleton.append(lineA, lineB);

  const coordinate = document.createElement("span");
  coordinate.className = "pending-coordinate";
  coordinate.textContent = `${snapshot.page} / slice ${slice}`;
  node.append(number, skeleton, coordinate);
  return node;
}

function renderMetrics() {
  const snapshot = state.snapshot;
  ui.identityChip.textContent = `epoch ${snapshot.epoch} · token ${snapshot.viewportToken}`;
  ui.metricIdentity.textContent = snapshot.identity?.schedulerId ?? "-";
  ui.metricEpoch.textContent = `${snapshot.page} · input ${snapshot.inputToken}`;
  ui.metricReady.textContent = String(snapshot.readySlices);
  ui.metricPending.textContent = `${snapshot.pendingCount} / ${snapshot.active}`;
  ui.metricIdle.textContent = snapshot.idleMode;
  ui.metricInput.textContent = String(snapshot.inputToken);
  ui.inputNote.textContent = snapshot.inputQuietRemaining > 0
    ? `输入优先 · 后台暂停 ${Math.ceil(snapshot.inputQuietRemaining)}ms`
    : "输入优先 · 后台空闲填充";
  if (!state.stressRunning) {
    ui.schedulingSummary.textContent =
      `空闲策略 ${snapshot.idleMode} · 后台 ${snapshot.desired.background.length} 片 · 最近 ${snapshot.lastChangeReason}`;
  }
}

function renderDifferences() {
  const snapshot = state.snapshot;
  const differences = snapshot.differences ?? [];
  const failed = differences.find((entry) => entry.kind === "failed");
  if (failed) {
    state.retrySlice = failed.coordinate?.slice ?? null;
    ui.errorBanner.hidden = false;
    ui.errorReason.textContent =
      `${failed.source} · ${formatCoordinate(failed.coordinate)} · ${failed.reason}`;
  } else {
    state.retrySlice = null;
    ui.errorBanner.hidden = true;
  }

  ui.diffCount.textContent = String(differences.length);
  if (differences.length === 0) {
    ui.diffList.replaceChildren(makeEmptyNode("暂无差异。视口切片与空闲填充均已完成。"));
    return;
  }
  const order = { failed: 0, pending: 1, canceled: 2 };
  const sorted = [...differences]
    .sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9))
    .slice(0, 8);
  const nodes = sorted.map((entry) => {
    const article = document.createElement("article");
    article.className = `diff-item diff-${entry.kind}`;

    const head = document.createElement("div");
    head.className = "diff-head";
    const kind = document.createElement("span");
    kind.className = "diff-kind";
    kind.textContent = diffKindLabel(entry.kind);
    const source = document.createElement("span");
    source.className = "diff-source";
    source.textContent = `来源 ${entry.source}`;
    head.append(kind, source);

    const coordinate = document.createElement("p");
    coordinate.className = "diff-coordinate";
    coordinate.textContent = `坐标 ${formatCoordinate(entry.coordinate)}`;

    const todo = document.createElement("p");
    todo.className = "diff-todo";
    todo.textContent = `待办坐标 ${formatCoordinate(entry.todoCoordinate ?? entry.coordinate)}`;

    const reason = document.createElement("p");
    reason.className = "diff-reason";
    reason.textContent = entry.reason;
    article.append(head, coordinate, todo, reason);
    return article;
  });
  ui.diffList.replaceChildren(...nodes);
}

async function refreshCalls() {
  if (state.callRequestActive) {
    return;
  }
  state.callRequestActive = true;
  state.lastCallsRefresh = Date.now();
  try {
    const data = await getJSON("/api/scheduler");
    const snapshot = data.snapshot;
    const calls = snapshot.calls.slice(-9);
    if (calls.length === 0) {
      ui.callList.replaceChildren(makeEmptyNode("尚无调度调用。"));
      return;
    }
    const nodes = calls.map((call) => {
      const item = document.createElement("article");
      item.className = `call-item call-${call.state}`;

      const head = document.createElement("div");
      head.className = "call-head";
      const order = document.createElement("span");
      order.className = "call-order";
      order.textContent = `#${call.callOrder}`;
      const stateNode = document.createElement("span");
      stateNode.className = "call-state";
      stateNode.textContent = callStateLabel(call.state);
      const source = document.createElement("span");
      source.className = "call-source";
      source.textContent = call.source;
      head.append(order, stateNode, source);

      const coordinate = document.createElement("p");
      coordinate.className = "call-coordinate";
      coordinate.textContent = formatCoordinate(call.coordinate);
      const detail = document.createElement("p");
      detail.className = "call-detail";
      detail.textContent = call.reason
        ? call.reason
        : `完成 ${call.recordCount} 条记录 · ${call.requestId}`;
      item.append(head, coordinate, detail);
      return item;
    });
    ui.callList.replaceChildren(...nodes);
  } catch (error) {
    ui.callList.replaceChildren(makeEmptyNode(`调用记录不可用：${error.message}`));
  } finally {
    state.callRequestActive = false;
  }
}

function scheduleCallsRefresh() {
  if (state.callsRefreshTimer !== null) {
    return;
  }
  state.callsRefreshTimer = setTimeout(() => {
    state.callsRefreshTimer = null;
    refreshCalls();
  }, 450);
}

function bindEvents() {
  ui.viewport.addEventListener("scroll", syncViewport, { passive: true });
  ui.viewport.addEventListener("wheel", () => scheduler?.handleInput("wheel"), { passive: true });
  ui.viewport.addEventListener("touchmove", () => scheduler?.handleInput("touch"), { passive: true });
  ui.viewport.addEventListener("keydown", (event) => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) {
      scheduler?.handleInput("keyboard");
    }
  });

  ui.jumpInput.addEventListener("input", () => scheduler?.handleInput("jump-input"));
  ui.jumpInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      jumpToRow(Number(ui.jumpInput.value));
    }
  });
  ui.jumpButton.addEventListener("click", () => {
    const value = Number(ui.jumpInput.value);
    if (Number.isFinite(value) && value > 0) {
      jumpToRow(value);
    } else {
      ui.jumpInput.focus();
    }
  });
  ui.topButton.addEventListener("click", jumpToTop);
  ui.stressButton.addEventListener("click", runStressScroll);
  ui.injectFailure.addEventListener("change", () => {
    state.injectFailure = ui.injectFailure.checked;
    scheduler?.handleInput("failure-toggle");
  });
  ui.retryButton.addEventListener("click", () => {
    if (state.retrySlice !== null) {
      scheduler?.retry(state.retrySlice, "recovery");
      refreshCalls();
    }
  });
  ui.refreshCalls.addEventListener("click", refreshCalls);

  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(() => syncViewport());
    observer.observe(ui.viewport);
  }
  window.addEventListener("pagehide", () => {
    if (state.callsTimer) {
      clearInterval(state.callsTimer);
      state.callsTimer = null;
    }
    if (state.callsRefreshTimer) {
      clearTimeout(state.callsRefreshTimer);
      state.callsRefreshTimer = null;
    }
    scheduler?.destroy();
  });
}

function setConnection(kind, message) {
  ui.connectionDot.dataset.state = kind;
  ui.connectionText.textContent = message;
}

function makeEmptyNode(message) {
  const node = document.createElement("p");
  node.className = "empty-state";
  node.textContent = message;
  return node;
}

function formatCoordinate(coordinate) {
  if (!coordinate) {
    return "未提供坐标";
  }
  const page = coordinate.page || "?";
  const slice = coordinate.slice ?? "?";
  const start = coordinate.start ?? "?";
  const end = coordinate.end ?? "?";
  return `${page} / slice ${slice} / 行 ${start}–${end}`;
}

function formatNumber(value) {
  return new Intl.NumberFormat("zh-CN").format(Number(value) || 0);
}

function statusClass(status) {
  if (status === "异常") {
    return "danger";
  }
  if (status === "待复核") {
    return "warning";
  }
  if (status === "关注") {
    return "accent";
  }
  return "success";
}

function diffKindLabel(kind) {
  return {
    failed: "失败",
    pending: "待办",
    canceled: "已取消",
  }[kind] ?? kind;
}

function callStateLabel(stateName) {
  return {
    queued: "排队",
    running: "执行中",
    completed: "完成",
    failed: "失败",
    canceled: "已取消",
  }[stateName] ?? stateName;
}

function clampNumber(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function exposeDebugHandle() {
  Object.defineProperty(window, "__longList", {
    configurable: true,
    get() {
      return {
        scheduler,
        state,
        choosePage,
        jumpToTop,
        getSnapshot: () => scheduler?.getSnapshot(),
      };
    },
  });
}

bindEvents();
boot();
