import { fetchSortResult, verifyRepeatedSample } from "./api.js";
import { StableAnnouncer } from "./announcer.js";
import { SortableFilterModel, STATUS_LABELS } from "./list-model.js";
import { patchRows } from "./row-patch.js";

const elements = {
  sort: document.querySelector("#sort-select"),
  direction: document.querySelector("#direction-select"),
  filter: document.querySelector("#filter-select"),
  search: document.querySelector("#search-input"),
  cancelSort: document.querySelector("#cancel-sort"),
  restoreFilter: document.querySelector("#restore-filter"),
  target: document.querySelector("#target-select"),
  delay: document.querySelector("#delay-select"),
  verify: document.querySelector("#verify-sample"),
  simulate: document.querySelector("#simulate-background"),
  resultCount: document.querySelector("#result-count"),
  selectionCount: document.querySelector("#selection-count"),
  groupBoundaries: document.querySelector("#group-boundaries"),
  focusDetail: document.querySelector("#focus-detail"),
  list: document.querySelector("#item-list"),
  empty: document.querySelector("#empty-state"),
  resultLive: document.querySelector("#result-live"),
  announcementState: document.querySelector("#announcement-state"),
  sampleMeta: document.querySelector("#sample-meta"),
  log: document.querySelector("#announcement-log"),
};

let model;
let target = "list";
let deferredBackgroundChanges = [];
let wasHidden = document.hidden;
let backgroundSequence = 0;

const announcer = new StableAnnouncer({
  delay: 420,
  target,
  getVisible: () => !document.hidden,
  emit: publishAnnouncement,
});

initialize();

async function initialize() {
  bindControls();
  bindVisibility();
  await loadInitialSample();
}

async function loadInitialSample() {
  setSampleMeta("正在从 Go 样例接口读取可核对结果…");
  try {
    const payload = await fetchSortResult({
      sort: "manual",
      direction: "asc",
      filter: "all",
      delayMs: Number(elements.delay.value),
    });
    model = new SortableFilterModel(payload.results, {
      focusId: payload.focus?.id ?? payload.results[0]?.id,
    });
    syncControlsFromModel();
    renderView(model.snapshot());
    setSampleMeta(sampleSummary(payload, "初次样例"));
    elements.resultLive.textContent = "列表已就绪。焦点在第 1 项，可直接更改排序或筛选。";
  } catch (error) {
    elements.resultLive.textContent = `样例接口不可用：${error.message}`;
    elements.sampleMeta.textContent = "请通过 Go 服务打开页面，而不是直接打开 HTML 文件。";
    elements.verify.disabled = true;
  }
}

function bindControls() {
  elements.sort.addEventListener("change", () => {
    if (!model) return;
    const view = model.setSort(elements.sort.value, elements.direction.value);
    renderView(view);
    scheduleAnnouncement(view, "sort");
  });

  elements.direction.addEventListener("change", () => {
    if (!model) return;
    const view = model.setSort(elements.sort.value, elements.direction.value);
    renderView(view);
    scheduleAnnouncement(view, "sort");
  });

  elements.filter.addEventListener("change", applyFilterFromControls);
  elements.search.addEventListener("input", applyFilterFromControls);

  elements.cancelSort.addEventListener("click", () => {
    if (!model) return;
    const view = model.cancelSort();
    syncControlsFromModel();
    renderView(view);
    announceImmediately(view, "sort-cancelled");
    elements.announcementState.textContent = "排序已取消；旧摘要已作废，正在播报恢复后的焦点。";
  });

  elements.restoreFilter.addEventListener("click", () => {
    if (!model) return;
    const view = model.restoreFilter();
    syncControlsFromModel();
    renderView(view);
    announceImmediately(view, "filter-restored");
    elements.announcementState.textContent = "筛选已恢复；旧摘要已作废，正在播报当前结果。";
  });

  elements.target.addEventListener("change", switchAccessibilityTarget);
  elements.verify.addEventListener("click", verifyCurrentSample);
  elements.simulate.addEventListener("click", simulateBackgroundChange);

  elements.list.addEventListener("focusin", (event) => {
    const id = event.target.dataset?.itemId;
    if (!model || !id) return;
    const view = model.setFocus(id);
    renderFocus(view.focus);
    announcer.updatePending(view);
  });

  elements.list.addEventListener("change", (event) => {
    const id = event.target.dataset?.itemId;
    if (!model || !id || event.target.type !== "checkbox") return;
    const view = model.toggleSelection(id, event.target.checked);
    renderView(view);
    scheduleAnnouncement(view, "selection");
  });
}

function bindVisibility() {
  document.addEventListener("visibilitychange", () => {
    const visible = !document.hidden;
    announcer.setVisible(visible);
    if (!visible) {
      wasHidden = true;
      elements.announcementState.textContent = "页面已隐藏：待播内容已清空，不会累积过期摘要。";
      return;
    }
    if (wasHidden) {
      elements.announcementState.textContent = "已返回页面：不补播隐藏期间的摘要。";
      wasHidden = false;
      if (deferredBackgroundChanges.length > 0) {
        applyBackgroundChanges(deferredBackgroundChanges, "后台返回增量");
        deferredBackgroundChanges = [];
      }
    }
  });
  window.addEventListener("pagehide", () => {
    wasHidden = true;
    announcer.setVisible(false);
  });
  window.addEventListener("pageshow", () => announcer.setVisible(!document.hidden));
}

function applyFilterFromControls() {
  if (!model) return;
  const view = model.setFilter(elements.filter.value, elements.search.value);
  renderView(view);
  scheduleAnnouncement(view, "filter");
}

function switchAccessibilityTarget() {
  if (!model) return;
  const next = elements.target.value;
  const result = announcer.switchTarget(next);
  target = next;
  markTarget(next);
  const view = model.snapshot();
  scheduleAnnouncement(view, `target:${next}`);
  elements.announcementState.textContent = result.carried
    ? "目标已切换：上一目标未处理的播报已显式保留，没有沉默丢失。"
    : `可访问目标已切换为 ${elements.target.selectedOptions[0].textContent}。`;
}

function scheduleAnnouncement(view, reason) {
  const scheduled = announcer.schedule(view, { reason });
  if (!scheduled.scheduled) {
    elements.announcementState.textContent = "页面隐藏中：本次变化不进入播报队列。";
    return;
  }
  elements.announcementState.textContent = "变化已合并，等待结果稳定后播报。";
}

function announceImmediately(view, reason) {
  announcer.cancel(reason);
  announcer.schedule(view, { reason, delay: 0 });
}

function renderView(view) {
  const focusWasInside = elements.list.contains(document.activeElement);
  const rows = view.results.map((item) => ({
    ...item,
    selected: model.selectedIds.has(item.id),
  }));
  patchRows(elements.list, rows, renderRow, updateRow);
  refreshRowPositions(rows.length);

  elements.resultCount.textContent = view.resultText;
  elements.selectionCount.textContent = view.selectionText;
  elements.groupBoundaries.textContent = view.groupText;
  renderFocus(view.focus);
  elements.empty.hidden = view.results.length !== 0;

  if (focusWasInside && !elements.list.contains(document.activeElement) && view.focus) {
    queueMicrotask(() => focusRow(view.focus.id));
  }
  markTarget(target);
}

function renderRow(row) {
  const item = document.createElement("li");
  item.className = "item-row";
  item.dataset.id = row.id;
  item.setAttribute("role", "listitem");

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "item-select";
  checkbox.dataset.itemId = row.id;

  const body = document.createElement("div");
  body.className = "item-body";
  const title = document.createElement("strong");
  title.className = "item-title";
  const meta = document.createElement("div");
  meta.className = "item-meta";
  const group = document.createElement("span");
  group.className = "item-group";
  const updated = document.createElement("span");
  updated.className = "item-updated";
  meta.append(group, updated);
  body.append(title, meta);

  const status = document.createElement("span");
  status.className = "status-badge";
  item.append(checkbox, body, status);
  updateRow(item, row);
  return item;
}

function updateRow(item, row) {
  const checkbox = item.querySelector(".item-select");
  const title = item.querySelector(".item-title");
  const group = item.querySelector(".item-group");
  const updated = item.querySelector(".item-updated");
  const status = item.querySelector(".status-badge");
  checkbox.checked = Boolean(row.selected);
  checkbox.dataset.itemId = row.id;
  checkbox.setAttribute("aria-label", `选择 ${row.title}`);
  title.textContent = row.title;
  group.textContent = `分组 ${row.group}`;
  updated.textContent = `更新 ${row.updated || "未知"}`;
  status.className = `status-badge status-${row.status}`;
  status.textContent = STATUS_LABELS[row.status] ?? row.status;
}

function refreshRowPositions(total) {
  for (const [index, node] of Array.from(elements.list.children).entries()) {
    node.setAttribute("aria-posinset", String(index + 1));
    node.setAttribute("aria-setsize", String(total));
  }
}

function focusRow(id) {
  const checkbox = Array.from(elements.list.querySelectorAll(".item-select"))
    .find((candidate) => candidate.dataset.itemId === id);
  checkbox?.focus({ preventScroll: true });
}

function renderFocus(focus) {
  elements.focusDetail.textContent = focus
    ? `当前焦点：${focus.label}`
    : "当前没有可播报的焦点。";
}

function publishAnnouncement(payload) {
  if (document.hidden) {
    return;
  }
  elements.resultLive.textContent = payload.summary;
  elements.resultCount.textContent = payload.resultText;
  elements.selectionCount.textContent = payload.selectionText;
  elements.groupBoundaries.textContent = payload.groupText;
  renderFocus(payload.focus);

  const boundary = payload.boundary === "target-switch" ? "目标切换保留 · " : "";
  const reason = payload.announcementReason ?? payload.reason ?? "stable";
  const entry = document.createElement("li");
  entry.textContent = `${boundary}${reasonLabel(reason)}：${payload.summary}`;
  elements.log.prepend(entry);
  while (elements.log.children.length > 6) {
    elements.log.lastElementChild.remove();
  }
  elements.announcementState.textContent = `已播报（${reasonLabel(reason)}）。`;
}

function reasonLabel(reason) {
  if (reason.startsWith("target:")) {
    return `目标 ${reason.slice(7)}`;
  }
  const labels = {
    sort: "排序稳定",
    filter: "筛选稳定",
    selection: "选择变化",
    "sort-cancelled": "取消排序",
    "filter-restored": "恢复筛选",
    background: "后台增量",
  };
  return labels[reason] ?? "稳定结果";
}

async function verifyCurrentSample() {
  if (!model) return;
  elements.verify.disabled = true;
  setSampleMeta("正在连续请求两次样例，核对 token 与响应时间…");
  try {
    const result = await verifyRepeatedSample(currentApiState());
    const times = result.responseTimes.map((time) => `${Number(time).toFixed(3)} ms`).join(" / ");
    const token = result.sampleToken.slice(0, 12);
    if (result.repeatable) {
      setSampleMeta(`重复核对通过：token ${token}… 两次一致；响应时间 ${times}。`);
    } else {
      setSampleMeta(`核对失败：两次 token 不一致；响应时间 ${times}。`);
    }
    if (result.first.results.length) {
      const patch = model.applyIncrementalChanges(result.first.results);
      renderView(patch.snapshot);
    }
  } catch (error) {
    setSampleMeta(`核对失败：${error.message}`);
  } finally {
    elements.verify.disabled = false;
  }
}

function simulateBackgroundChange() {
  if (!model || !model.items.length) return;
  backgroundSequence += 1;
  const source = model.items[backgroundSequence % model.items.length];
  const changes = [{
    id: source.id,
    title: `${source.title.replace(/ · 后台更新 \d+$/, "")} · 后台更新 ${backgroundSequence}`,
    updated: "2026-12-07",
  }];
  if (document.hidden) {
    deferredBackgroundChanges.push(...changes);
    return;
  }
  applyBackgroundChanges(changes, "后台单行更新");
}

function applyBackgroundChanges(changes, label) {
  if (!model) return;
  const result = model.applyIncrementalChanges(changes);
  renderView(result.snapshot);
  const stats = `新增 ${result.added}、更新 ${result.updated}、删除 ${result.removed}、复用 ${result.reused}`;
  setSampleMeta(`${label}：${stats}；只更新受影响行，未刷新整个结果。`);
  scheduleAnnouncement(result.snapshot, "background");
}

function currentApiState() {
  return {
    sort: model.sort,
    direction: model.direction,
    filter: model.filter,
    search: model.search,
    focus: model.focusId,
    selected: [...model.selectedIds],
    delayMs: Number(elements.delay.value),
  };
}

function sampleSummary(payload, label) {
  return `${label}：token ${String(payload.sampleToken).slice(0, 12)}…；`
    + `结果 ${payload.resultCount} 项；选择 ${payload.selectedCount} 项；`
    + `响应时间 ${Number(payload.responseTimeMs).toFixed(3)} ms。`;
}

function syncControlsFromModel() {
  elements.sort.value = model.sort;
  elements.direction.value = model.direction;
  elements.filter.value = model.filter;
  elements.search.value = model.search;
}

function markTarget(next) {
  const cards = {
    list: elements.resultCount,
    selection: elements.selectionCount,
    groups: elements.groupBoundaries,
  };
  for (const card of Object.values(cards)) {
    card.classList.remove("is-target");
    card.removeAttribute("aria-current");
  }
  const active = cards[next];
  active?.classList.add("is-target");
  active?.setAttribute("aria-current", "true");
}

function setSampleMeta(message) {
  elements.sampleMeta.textContent = message;
}
