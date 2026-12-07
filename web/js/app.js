// app.js — UI controller for the slot event bubble debugger.
// Responsibilities: render the composed path and live trace, manage the
// replay-only listener order draft, run the deterministic replay timeline,
// and drive the Go data service for import / version check / task-number
// gating / persistence.

import { api, ApiError } from "./api.js";
import { createRecorder } from "./recorder.js";
import { mountStage } from "./stage.js";
import {
  SCHEMA_VERSION,
  PATH_KIND_META,
  phaseLabel,
  normalizeBundle,
  isValidPermutation,
  moveOrderItem,
  moveOrderIndex,
  ordersEqual,
  buildReplayPlan,
} from "./path-model.js";

const $ = (selector) => document.querySelector(selector);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const els = {
  serviceStatus: $("#serviceStatus"),
  schemaChip: $("#schemaChip"),
  taskNoChip: $("#taskNoChip"),
  focusIndicator: $("#focusIndicator"),
  focusProbeInput: $("#focusProbeInput"),
  dispatchSafeBtn: $("#dispatchSafeBtn"),
  clearCaptureBtn: $("#clearCaptureBtn"),
  pathEmpty: $("#pathEmpty"),
  pathChain: $("#pathChain"),
  orderModeBadge: $("#orderModeBadge"),
  listenerOrderList: $("#listenerOrderList"),
  stopSimToggle: $("#stopSimToggle"),
  replayBtn: $("#replayBtn"),
  stopReplayBtn: $("#stopReplayBtn"),
  resetOrderBtn: $("#resetOrderBtn"),
  replayStatus: $("#replayStatus"),
  replaySteps: $("#replaySteps"),
  traceSummary: $("#traceSummary"),
  traceRows: $("#traceRows"),
  versionCompare: $("#versionCompare"),
  vcResult: $("#vcResult"),
  importFile: $("#importFile"),
  importBtn: $("#importBtn"),
  loadFixtureBtn: $("#loadFixtureBtn"),
  exportBtn: $("#exportBtn"),
  saveBtn: $("#saveBtn"),
  gatePanel: $("#gatePanel"),
  gateMessage: $("#gateMessage"),
  gateTaskNo: $("#gateTaskNo"),
  gateRerunBtn: $("#gateRerunBtn"),
  historyList: $("#historyList"),
  refreshHistoryBtn: $("#refreshHistoryBtn"),
  toastRegion: $("#toastRegion"),
  announce: $("#announce"),
};

const state = {
  serviceOnline: false,
  session: null,
  order: [],
  originalOrder: [],
  orderDirty: false,
  replaying: false,
  replayCancelled: false,
  replayDelay: 420,
  selectedNodeId: null,
  importRecord: null, // { importId, versionCheck, bundle, fileName }
  gate: { status: "idle", taskNo: null, versionCheck: null },
  history: { tasks: [], imports: [] },
};

let stage = null;

/* ---------------- helpers ---------------- */

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function toast(message, kind = "info", timeout = 4200) {
  const node = h("div", `toast ${kind}`, message);
  els.toastRegion.appendChild(node);
  els.announce.textContent = message;
  setTimeout(() => {
    node.style.opacity = "0";
    node.style.transition = "opacity .25s";
    setTimeout(() => node.remove(), 280);
  }, timeout);
}

function setReplayStatus(text, mode) {
  els.replayStatus.textContent = text;
  els.replayStatus.dataset.state = mode;
}

function updateFocusIndicator() {
  const active = document.activeElement;
  if (!active || active === document.body) {
    els.focusIndicator.textContent = "body";
    return;
  }
  els.focusIndicator.textContent = active.id ? `#${active.id}` : active.tagName.toLowerCase();
}

function listenerById(id) {
  return state.session?.listeners?.find((l) => l.id === id) || null;
}

function nodeById(id) {
  return state.session?.path?.find((n) => n.id === id) || null;
}

/* ---------------- service status ---------------- */

function renderService() {
  if (state.serviceOnline) {
    els.serviceStatus.dataset.state = "online";
    els.serviceStatus.textContent = "Go 数据服务已连接 · 127.0.0.1 · 仅本地";
  } else {
    els.serviceStatus.dataset.state = "offline";
    els.serviceStatus.textContent = "Go 数据服务未连接（核心调试仍可离线使用）";
  }
  els.schemaChip.textContent = `Schema v${SCHEMA_VERSION}`;
}

async function refreshService() {
  try {
    const health = await api.health();
    state.serviceOnline = Boolean(health.ok);
  } catch {
    state.serviceOnline = false;
  }
  renderService();
}

/* ---------------- path rendering ---------------- */

function renderPath() {
  els.pathChain.innerHTML = "";
  const session = state.session;
  if (!session || !Array.isArray(session.path) || session.path.length === 0) {
    els.pathEmpty.hidden = false;
    return;
  }
  els.pathEmpty.hidden = true;

  const firedByListener = new Map();
  for (const entry of session.trace || []) {
    if (!firedByListener.has(entry.listenerId)) firedByListener.set(entry.listenerId, entry);
  }

  session.path.forEach((node, index) => {
    const meta = PATH_KIND_META[node.kind] || {};
    const landmark = Boolean(meta.landmark || node.landmark);
    const li = h("li", "path-node");
    li.dataset.pathNodeId = node.id;
    li.dataset.kind = node.kind || "";
    li.dataset.tree = node.tree || meta.tree || "light";
    if (landmark) li.classList.add("is-landmark");
    if (state.selectedNodeId === node.id) li.classList.add("is-selected");

    li.appendChild(h("span", "pn-index", String(index + 1)));
    const body = h("div", "pn-body");
    const title = h("div", "pn-title");
    title.appendChild(h("span", "pn-label", node.label || node.id));
    if (landmark) title.appendChild(h("span", "tag tag-landmark", "关键里程碑"));
    title.appendChild(h("span", `tag tag-tree-${node.tree || meta.tree || "light"}`, node.tree === "shadow" || meta.tree === "shadow" ? "Shadow DOM" : "Light DOM"));
    body.appendChild(title);
    body.appendChild(h("div", "pn-role", node.role || meta.role || node.kind));

    const badges = h("div", "pn-badges");
    if (node.slotName) badges.appendChild(h("span", "tag", `slot name=${node.slotName}`));
    if (Array.isArray(node.assigned) && node.assigned.length) {
      badges.appendChild(h("span", "tag tag-phase-bubble", `分配节点：${node.assigned.join(", ")}`));
    }
    if (node.mode) badges.appendChild(h("span", "tag", `mode: ${node.mode}`));
    if (badges.children.length) body.appendChild(badges);

    const nodeListeners = (session.listeners || []).filter((l) => l.nodeId === node.id);
    if (nodeListeners.length) {
      const box = h("div", "pn-listeners");
      for (const l of nodeListeners) {
        const entry = firedByListener.get(l.id);
        const chip = h("span", "pn-listener");
        chip.dataset.listenerId = l.id;
        if (entry) chip.classList.add("is-fired");
        chip.appendChild(h("span", "seq-dot", entry ? `#${entry.seq}` : "·"));
        chip.appendChild(h("span", "", `${l.name}（${phaseLabel(l.phase)}）`));
        box.appendChild(chip);
      }
      body.appendChild(box);
    }

    li.appendChild(body);
    li.addEventListener("click", () => selectNode(node.id));
    els.pathChain.appendChild(li);
  });
}

function refreshPathFireState() {
  const session = state.session;
  if (!session) return;
  const fired = new Set((session.trace || []).map((e) => e.listenerId));
  els.pathChain.querySelectorAll(".pn-listener").forEach((chip) => {
    const id = chip.dataset.listenerId;
    const entry = (session.trace || []).find((e) => e.listenerId === id);
    chip.classList.toggle("is-fired", Boolean(entry));
    const dot = chip.querySelector(".seq-dot");
    if (dot) dot.textContent = entry ? `#${entry.seq}` : "·";
  });
}

function selectNode(nodeId) {
  state.selectedNodeId = state.selectedNodeId === nodeId ? null : nodeId;
  els.pathChain.querySelectorAll(".path-node").forEach((card) => {
    card.classList.toggle("is-selected", card.dataset.pathNodeId === state.selectedNodeId);
  });
  els.traceRows.querySelectorAll("tr.trace-row").forEach((row) => {
    row.classList.toggle("is-selected", row.dataset.nodeId === state.selectedNodeId);
  });
  const first = els.traceRows.querySelector(`tr.trace-row[data-node-id="${CSS.escape(nodeId)}"]`);
  if (first) first.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function highlightPathNode(nodeId, cls = "is-active-replay") {
  els.pathChain.querySelectorAll(".path-node").forEach((card) => {
    card.classList.remove("is-active-replay", "is-blocked");
    if (card.dataset.pathNodeId === nodeId) card.classList.add(cls);
  });
}

function clearPathHighlight() {
  els.pathChain.querySelectorAll(".path-node").forEach((card) => card.classList.remove("is-active-replay", "is-blocked"));
}

/* ---------------- order editor ---------------- */

function renderOrder() {
  els.listenerOrderList.innerHTML = "";
  const canEdit = Boolean(state.session) && !state.replaying;
  state.order.forEach((id, index) => {
    const l = listenerById(id);
    if (!l) return;
    const node = nodeById(l.nodeId);
    const li = h("li", "listener-row");
    li.dataset.listenerId = id;
    li.draggable = canEdit;
    li.setAttribute("aria-grabbed", "false");

    li.appendChild(h("span", "lr-order", String(index + 1)));
    const main = h("div", "lr-main");
    main.appendChild(h("div", "lr-name", l.name));
    const meta = h("div", "lr-meta");
    meta.appendChild(h("span", `tag tag-phase-${l.phase === "capture" ? "capture" : "bubble"}`, phaseLabel(l.phase)));
    meta.appendChild(h("span", "tag", node?.label || l.nodeId));
    main.appendChild(meta);
    li.appendChild(main);

    const ctrl = h("div", "lr-ctrl");
    const up = h("button", "icon-btn", "↑");
    up.type = "button";
    up.title = "上移";
    up.setAttribute("aria-label", `${l.name} 上移`);
    up.dataset.action = "move-up";
    up.disabled = !canEdit || index === 0;
    const down = h("button", "icon-btn", "↓");
    down.type = "button";
    down.title = "下移";
    down.setAttribute("aria-label", `${l.name} 下移`);
    down.dataset.action = "move-down";
    down.disabled = !canEdit || index === state.order.length - 1;
    ctrl.appendChild(up);
    ctrl.appendChild(down);
    li.appendChild(ctrl);

    up.addEventListener("click", () => changeOrder(moveOrderItem(state.order, id, -1)));
    down.addEventListener("click", () => changeOrder(moveOrderItem(state.order, id, 1)));

    li.addEventListener("dragstart", (event) => {
      if (!canEdit) return;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", id);
      li.classList.add("dragging");
      li.setAttribute("aria-grabbed", "true");
    });
    li.addEventListener("dragend", () => {
      li.classList.remove("dragging");
      li.setAttribute("aria-grabbed", "false");
      els.listenerOrderList.querySelectorAll(".listener-row").forEach((r) => r.classList.remove("drag-over"));
    });
    li.addEventListener("dragover", (event) => {
      if (!canEdit) return;
      event.preventDefault();
      li.classList.add("drag-over");
    });
    li.addEventListener("dragleave", () => li.classList.remove("drag-over"));
    li.addEventListener("drop", (event) => {
      if (!canEdit) return;
      event.preventDefault();
      const draggedId = event.dataTransfer.getData("text/plain");
      const from = state.order.indexOf(draggedId);
      const to = state.order.indexOf(id);
      if (from >= 0 && to >= 0 && from !== to) changeOrder(moveOrderIndex(state.order, from, to));
    });

    els.listenerOrderList.appendChild(li);
  });

  if (state.replaying) {
    els.orderModeBadge.textContent = "重放顺序执行中";
    els.orderModeBadge.className = "badge badge-replaying";
  } else if (state.orderDirty) {
    els.orderModeBadge.textContent = "重放顺序已调整 · 仅影响重放";
    els.orderModeBadge.className = "badge badge-dirty";
  } else {
    els.orderModeBadge.textContent = "原始注册顺序";
    els.orderModeBadge.className = "badge badge-live";
  }
  els.replayBtn.disabled = !state.session || state.replaying || state.order.length === 0;
  els.resetOrderBtn.disabled = state.replaying || !state.orderDirty;
  els.stopReplayBtn.disabled = !state.replaying;
  els.exportBtn.disabled = !state.session;
  els.saveBtn.disabled = !state.session;
}

function changeOrder(nextOrder) {
  state.order = nextOrder;
  state.orderDirty = !ordersEqual(state.order, state.originalOrder);
  renderOrder();
}

function markOrderRow(listenerId, cls) {
  const row = els.listenerOrderList.querySelector(`[data-listener-id="${CSS.escape(listenerId)}"]`);
  if (!row) return;
  row.classList.remove("is-current");
  if (cls) row.classList.add(cls);
  if (cls === "is-current") row.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

/* ---------------- trace rendering ---------------- */

function renderTrace() {
  const session = state.session;
  els.traceRows.innerHTML = "";
  if (!session || !session.trace || session.trace.length === 0) {
    const tr = h("tr", "table-empty");
    const td = h("td", "", "暂无轨迹记录");
    td.colSpan = 5;
    tr.appendChild(td);
    els.traceRows.appendChild(tr);
    els.traceSummary.textContent = "0 次调用";
    return;
  }
  els.traceSummary.textContent = `${session.trace.length} 次监听器调用（原始顺序）`;
  for (const entry of session.trace) {
    const listener = listenerById(entry.listenerId);
    const tr = h("tr", "trace-row");
    tr.dataset.nodeId = entry.nodeId || "";
    tr.dataset.listenerId = entry.listenerId || "";
    tr.appendChild(h("td", "", String(entry.seq)));
    const phaseTd = h("td");
    const phase = entry.eventPhase && entry.eventPhase !== "BUBBLING" && entry.eventPhase !== "AT_TARGET"
      ? entry.eventPhase.toLowerCase()
      : entry.eventPhase === "AT_TARGET"
        ? "target"
        : entry.phase || "bubble";
    phaseTd.appendChild(h("span", `phase-pill phase-${phase}`, phaseLabel(phase === "target" ? "target" : phase === "capture" ? "capture" : "bubble")));
    tr.appendChild(phaseTd);
    tr.appendChild(h("td", "", entry.nodeLabel || nodeById(entry.nodeId)?.label || entry.nodeId || ""));
    const nameTd = h("td");
    nameTd.appendChild(h("code", "", listener?.name || entry.listenerId));
    if (entry.note) nameTd.appendChild(h("div", "pn-role", entry.note));
    tr.appendChild(nameTd);
    tr.appendChild(h("td", "", entry.targetLabel || ""));
    tr.addEventListener("click", () => {
      if (entry.nodeId) selectNode(entry.nodeId);
    });
    els.traceRows.appendChild(tr);
  }
}

/* ---------------- version / gate / history rendering ---------------- */

function renderVersionPanel() {
  const record = state.importRecord;
  if (record?.versionCheck) {
    const vc = record.versionCheck;
    els.vcResult.className = `vc-result ${vc.compatible ? (vc.migrated ? "warn" : "ok") : "err"}`;
    els.vcResult.textContent = `${vc.fromLabel} → ${vc.toLabel} · ${vc.relation === "older" ? "旧版本可迁移" : vc.relation === "same" ? "版本一致" : "新版本不支持"}`;
    appendVcMessage(vc.message);
  } else if (state.session?.source === "live") {
    els.vcResult.className = "vc-result ok";
    els.vcResult.textContent = `当前捕获 · v${SCHEMA_VERSION}（实时数据）`;
    appendVcMessage("本次捕获由浏览器实时生成，Schema 为当前版本，无需迁移。");
  } else {
    els.vcResult.className = "vc-result";
    els.vcResult.textContent = "等待导入旧数据…";
    appendVcMessage("可导入 v1 旧导出（自动迁移到 v2 并比较版本），或点击「载入 v1 示例旧数据」体验完整闸门。");
  }
}

function renderVcMessage(message) {
  const row = h("div", "vc-row vc-message");
  row.style.fontSize = "11.5px";
  row.style.color = "var(--text-dim)";
  row.style.lineHeight = "1.6";
  row.textContent = message;
  return row;
}

function appendVcMessage(message) {
  const existing = els.versionCompare.querySelector(".vc-message");
  if (existing) existing.remove();
  els.versionCompare.appendChild(renderVcMessage(message));
}

function renderGate() {
  const gate = state.gate;
  els.gatePanel.dataset.state = gate.status;
  els.gateTaskNo.textContent = gate.taskNo || "—";
  if (gate.status === "ready" && gate.versionCheck) {
    const vc = gate.versionCheck;
    els.gateMessage.textContent = `版本核对通过（v${vc.from} → v${vc.to}，${vc.relation}）；已分配新任务号，重跑结果将回传该任务。`;
  } else if (gate.status === "blocked") {
    els.gateMessage.textContent = gate.message || "版本核对未通过，已阻止重跑；未生成新任务号。";
  } else {
    els.gateMessage.textContent = "导入或载入旧数据后，点击下方按钮：服务端先核对版本，再生成全新任务号，随后才启动重跑。";
  }
  els.gateRerunBtn.disabled = !state.importRecord || state.replaying;
  els.gateRerunBtn.textContent = gate.status === "ready" ? "用新任务号再次重跑" : "核对版本并生成新任务号后重跑";
}

function renderHistory() {
  const { tasks, imports } = state.history;
  els.historyList.innerHTML = "";
  const items = [
    ...imports.map((rec) => ({
      key: `imp-${rec.importId}`,
      title: rec.importId,
      kind: "导入",
      meta: `来源 v${rec.sourceVersion} · ${rec.migrated ? "已迁移 v2" : "v2"} · ${new Date(rec.createdAt).toLocaleString()}${rec.fileName ? ` · ${rec.fileName}` : ""}`,
      load: () => loadImportRecord(rec.importId),
    })),
    ...tasks.map((t) => ({
      key: `task-${t.taskNo}`,
      title: t.taskNo,
      kind: t.kind === "rerun" ? "重跑任务" : "实时任务",
      meta: `${t.status}${t.sourceTaskNo ? ` · 来源 ${t.sourceTaskNo}` : ""}${t.versionCheck ? ` · 版本 v${t.versionCheck.from}→v${t.versionCheck.to}` : ""} · ${new Date(t.createdAt).toLocaleString()} · ${(t.runs ? t.runs.length : t.runCount) || 0} 次重放`,
      load: () => loadTaskRecord(t.taskNo),
    })),
  ];
  if (items.length === 0) {
    const li = h("li", "empty-hint", "暂无记录：导入旧数据、保存捕获或执行闸门重跑后会出现在这里。");
    els.historyList.appendChild(li);
    return;
  }
  for (const item of items.slice(0, 20)) {
    const li = h("li", "history-item");
    const top = h("div", "hi-top");
    top.appendChild(h("span", "hi-no", item.title));
    top.appendChild(h("span", "hi-kind", item.kind));
    li.appendChild(top);
    li.appendChild(h("div", "hi-meta", item.meta));
    const loadBtn = h("button", "btn btn-link", "载入此数据到调试器");
    loadBtn.type = "button";
    loadBtn.addEventListener("click", item.load);
    li.appendChild(loadBtn);
    els.historyList.appendChild(li);
  }
}

/* ---------------- session loading ---------------- */

function loadSession(session, meta = {}) {
  state.session = session;
  state.originalOrder = Array.isArray(session.originalOrder) && session.originalOrder.length
    ? [...session.originalOrder]
    : (session.listeners || []).map((l) => l.id);
  state.order = [...state.originalOrder];
  state.orderDirty = false;
  state.selectedNodeId = null;
  state.replayPlan = null;
  renderPath();
  renderOrder();
  renderTrace();
  setReplayStepsPlaceholder();
  setReplayStatus("空闲", "idle");
  if (meta.taskNo) {
    els.taskNoChip.textContent = `任务号：${meta.taskNo}`;
  } else if (session.taskNo) {
    els.taskNoChip.textContent = `任务号：${session.taskNo}`;
  } else {
    els.taskNoChip.textContent = state.importRecord?.importId ? `导入 ${state.importRecord.importId}（待重跑分配任务号）` : "任务号：未分配";
  }
  updateFocusIndicator();
}

function setReplayStepsPlaceholder() {
  els.replaySteps.innerHTML = "";
  const li = h("li", "empty-hint", "捕获事件后，调整顺序并点击「按当前顺序重放」。");
  els.replaySteps.appendChild(li);
}

function appendReplayStep(step) {
  const placeholder = els.replaySteps.querySelector(".empty-hint");
  if (placeholder) placeholder.remove();
  const li = h("li", `replay-step kind-${step.kind}`);
  li.dataset.stepSeq = String(step.seq);
  li.appendChild(h("span", "rs-seq", String(step.seq).padStart(2, "0")));
  const body = h("div", "rs-body");
  body.appendChild(h("div", "rs-title", step.title));
  if (step.detail) body.appendChild(h("div", "rs-detail", step.detail));
  li.appendChild(body);
  els.replaySteps.appendChild(li);
  els.replaySteps.scrollTop = els.replaySteps.scrollHeight;
}

/* ---------------- replay (order affects only this sandbox run) ---------------- */

async function runReplay(options = {}) {
  if (!state.session) {
    toast("请先捕获或导入一份调试数据", "warn");
    return null;
  }
  if (state.replaying) return null;
  const requestedOrder = Array.isArray(options.order) ? options.order : state.order;
  if (!isValidPermutation(requestedOrder, state.originalOrder)) {
    state.order = [...state.originalOrder];
  } else {
    state.order = [...requestedOrder];
  }
  state.orderDirty = !ordersEqual(state.order, state.originalOrder);

  state.replaying = true;
  state.replayCancelled = false;
  renderOrder();
  setReplayStatus("重放中…", "running");
  els.replaySteps.innerHTML = "";
  clearPathHighlight();

  const plan = buildReplayPlan(state.session, state.order, {
    simulateHostStop: Boolean(els.stopSimToggle.checked),
  });
  state.replayPlan = plan;

  try {
    for (const step of plan.steps) {
      if (state.replayCancelled) {
        appendReplayStep({ seq: step.seq + 1000, kind: "skip", title: "重放已被用户停止", detail: "停止操作不影响原始轨迹；顺序将恢复。" });
        break;
      }
      appendReplayStep(step);
      if (step.nodeId) {
        highlightPathNode(step.nodeId, step.kind === "skip" ? "is-blocked" : "is-active-replay");
      }
      if (step.kind === "invoke") markOrderRow(step.listenerId, "is-current");
      await sleep(options.delay ?? state.replayDelay);
      if (step.kind === "invoke") markOrderRow(step.listenerId, "is-done");
      if (step.kind === "skip") markOrderRow(step.listenerId, "is-skipped");
    }

    if (state.replayCancelled) {
      setReplayStatus("已停止", "stopped");
      toast("重放已停止，正在恢复原始监听器顺序", "warn");
    } else {
      setReplayStatus("重放完成", "done");
      toast(`重放完成：按调整后顺序执行 ${plan.executed.length} 个监听器；原始轨迹未改动，已恢复原始顺序`, "success", 5200);
      els.announce.textContent = "重放结束，已恢复原始监听器顺序";
      if (options.gatedTaskNo) {
        await postReplayRun(options.gatedTaskNo, plan);
      }
    }
    return plan;
  } catch (err) {
    setReplayStatus("重放异常", "idle");
    toast(`重放失败：${err.message}`, "error");
    return null;
  } finally {
    state.replaying = false;
    state.replayCancelled = false;
    // Mandatory restore: the editable order is a replay-only draft.
    state.order = [...state.originalOrder];
    state.orderDirty = false;
    renderOrder();
    clearPathHighlight();
    updateFocusIndicator();
    if (options.gatedTaskNo) renderGate();
    refreshHistory();
  }
}

async function postReplayRun(taskNo, plan) {
  try {
    await api.addRun(taskNo, {
      order: plan.orderUsed,
      steps: plan.steps.length,
      executed: plan.executed.length,
      skipped: plan.skipped.length,
      summary: `重放 ${plan.executed.length} 个监听器，跳过 ${plan.skipped.length} 个；顺序仅作用于重放，结束后已恢复。`,
      result: { executed: plan.executed, skipped: plan.skipped },
    });
  } catch (err) {
    toast(`重放结果回传任务 ${taskNo} 失败：${err.message}`, "warn");
  }
}

/* ---------------- import + version gate ---------------- */

async function ingestBundle(bundle, fileName = "imported.json") {
  // The Go service is authoritative for version comparison; send the raw
  // payload so a v1 export is compared as v1 before migration.
  let clientPreview = null;
  try {
    clientPreview = normalizeBundle(bundle);
  } catch (err) {
    state.gate.status = err.code === "version_mismatch" ? "blocked" : "idle";
    state.gate.message = err.message;
    renderVersionPanel();
    renderGate();
    toast(`导入失败：${err.message}`, "error", 6000);
    return false;
  }

  state.importRecord = { importId: null, versionCheck: clientPreview.versionCheck, bundle: clientPreview.bundle, fileName };
  state.gate = { status: "idle", taskNo: null, versionCheck: null };
  renderVersionPanel();
  loadSession(clientPreview.bundle, { source: "import" });
  renderGate();

  try {
    const res = await api.importBundle(bundle, fileName);
    state.importRecord = {
      importId: res.import.importId,
      versionCheck: res.versionCheck,
      bundle: res.bundle,
      fileName,
    };
    renderVersionPanel();
    loadSession(res.bundle, { source: "import" });
    renderGate();
    await refreshHistory();
    els.taskNoChip.textContent = `导入 ${res.import.importId} · 待闸门生成新任务号`;
    toast(
      `已导入并完成版本比较：v${res.versionCheck.from} → v${res.versionCheck.to}（${res.versionCheck.message}）`,
      "success",
      6000,
    );
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      toast("Go 数据服务未运行：已在浏览器内完成版本迁移预览；启动服务后可使用任务号闸门。", "warn", 7000);
      return true;
    }
    if (err.code === "version_mismatch") {
      state.gate.status = "blocked";
      state.gate.message = err.message;
      renderGate();
      toast(`版本核对失败，已阻止后续重跑：${err.message}`, "error", 7000);
      return false;
    }
    toast(`服务端导入失败：${err.message}`, "error", 6000);
    return false;
  }
}

async function handleGateRerun() {
  if (!state.importRecord) {
    toast("请先导入或载入旧数据", "warn");
    return;
  }
  els.gateRerunBtn.disabled = true;
  try {
    const payload = state.importRecord.importId
      ? { importId: state.importRecord.importId }
      : { bundle: state.importRecord.bundle };
    const res = await api.prepareRerun(payload);
    state.gate = { status: "ready", taskNo: res.taskNo, versionCheck: res.versionCheck };
    state.importRecord.bundle = res.bundle;
    renderGate();
    loadSession(res.bundle, { taskNo: res.taskNo });
    els.taskNoChip.textContent = `任务号：${res.taskNo}`;
    toast(`闸门通过：已生成新任务号 ${res.taskNo}，版本核对 v${res.versionCheck.from}→v${res.versionCheck.to}`, "success", 6000);
    els.announce.textContent = `已生成新任务号 ${res.taskNo}，版本核对通过，开始重跑`;
    await runReplay({ gatedTaskNo: res.taskNo });
  } catch (err) {
    state.gate.status = "blocked";
    state.gate.message = err.message;
    renderGate();
    toast(`重跑前版本/任务闸门未通过：${err.message}`, "error", 7000);
  } finally {
    renderGate();
  }
}

async function loadImportRecord(importId) {
  try {
    const full = await fetch(`/api/imports/${encodeURIComponent(importId)}`).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
    const rec = full.import;
    const bundle = rec.bundle;
    state.importRecord = { importId, versionCheck: rec.versionCheck, bundle, fileName: rec.fileName };
    state.gate = { status: "idle", taskNo: null, versionCheck: rec.versionCheck };
    renderVersionPanel();
    loadSession(bundle, { source: "import" });
    renderGate();
    toast(`已载入导入记录 ${importId}，可使用闸门生成新任务号重跑`, "success");
  } catch (err) {
    toast(`载入导入记录失败：${err.message}`, "error");
  }
}

async function loadTaskRecord(taskNo) {
  try {
    const res = await fetch(`/api/tasks/${encodeURIComponent(taskNo)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const task = data.task;
    if (!task.session) {
      toast(`任务 ${taskNo} 没有保存调试数据`, "warn");
      return;
    }
    const normalized = normalizeBundle(task.session);
    state.importRecord = {
      importId: task.importId || null,
      versionCheck: task.versionCheck || normalized.versionCheck,
      bundle: normalized.bundle,
      fileName: task.title || taskNo,
    };
    state.gate = task.kind === "rerun" && task.status === "completed"
      ? { status: "ready", taskNo: task.taskNo, versionCheck: task.versionCheck }
      : { status: "idle", taskNo: null, versionCheck: task.versionCheck || null };
    renderVersionPanel();
    loadSession(normalized.bundle, { taskNo: task.taskNo });
    renderGate();
    toast(`已载入任务 ${taskNo}（${task.kind}）`, "success");
  } catch (err) {
    toast(`载入任务失败：${err.message}`, "error");
  }
}

async function refreshHistory() {
  try {
    const data = await api.state();
    state.history.tasks = data.tasks || [];
    state.history.imports = data.imports || [];
    renderHistory();
  } catch {
    state.history = { tasks: [], imports: [] };
    renderHistory();
  }
}

/* ---------------- export / save ---------------- */

function exportCurrent() {
  if (!state.session) return;
  const blob = new Blob([JSON.stringify(state.session, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  a.href = url;
  a.download = `slot-bubble-session-v2-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("已导出当前调试数据（v2 JSON）", "success");
}

async function saveCurrent() {
  if (!state.session) return;
  try {
    const res = await api.createTask({
      title: `实时捕获 ${new Date().toLocaleString()}`,
      session: state.session,
    });
    els.taskNoChip.textContent = `任务号：${res.task.taskNo}`;
    state.session.taskNo = res.task.taskNo;
    toast(`已保存到本地 Go 数据服务，任务号 ${res.task.taskNo}`, "success", 5200);
    await refreshHistory();
  } catch (err) {
    toast(`保存失败：${err.message}`, "error");
  }
}

/* ---------------- wiring + boot ---------------- */

function wireControls(recorder) {
  els.dispatchSafeBtn.addEventListener("click", () => {
    const before = document.activeElement;
    stage.triggerSafe();
    const after = document.activeElement;
    if (before && after && before !== after && before.id === "focusProbeInput") {
      toast("检测到焦点变化（合成派发不应移动焦点）", "warn");
    }
    updateFocusIndicator();
  });
  els.clearCaptureBtn.addEventListener("click", () => {
    state.session = null;
    state.order = [];
    state.originalOrder = [];
    state.importRecord = null;
    state.gate = { status: "idle", taskNo: null, versionCheck: null };
    els.taskNoChip.textContent = "任务号：未分配";
    renderPath();
    renderOrder();
    renderTrace();
    renderVersionPanel();
    renderGate();
    setReplayStepsPlaceholder();
    setReplayStatus("空闲", "idle");
    toast("已清空当前捕获与导入上下文", "info");
  });
  els.replayBtn.addEventListener("click", () => runReplay());
  els.stopReplayBtn.addEventListener("click", () => {
    state.replayCancelled = true;
  });
  els.resetOrderBtn.addEventListener("click", () => {
    changeOrder([...state.originalOrder]);
    toast("已恢复原始监听器顺序", "info");
  });
  els.importBtn.addEventListener("click", () => els.importFile.click());
  els.importFile.addEventListener("change", async () => {
    const file = els.importFile.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await ingestBundle(JSON.parse(text), file.name);
    } catch (err) {
      toast(`文件读取/解析失败：${err.message}`, "error");
    } finally {
      els.importFile.value = "";
    }
  });
  els.loadFixtureBtn.addEventListener("click", async () => {
    try {
      const fixture = await api.oldFixture();
      await ingestBundle(fixture, "old-session-v1.json");
    } catch (err) {
      toast(`载入 v1 示例失败：${err.message}（请确认 Go 数据服务已启动）`, "error", 6000);
    }
  });
  els.exportBtn.addEventListener("click", exportCurrent);
  els.saveBtn.addEventListener("click", saveCurrent);
  els.gateRerunBtn.addEventListener("click", handleGateRerun);
  els.refreshHistoryBtn.addEventListener("click", refreshHistory);
  document.addEventListener("focusin", updateFocusIndicator);
  document.addEventListener("focusout", () => setTimeout(updateFocusIndicator, 0));
}

function buildDebugHandle(recorder) {
  return {
    version: SCHEMA_VERSION,
    getState() {
      return {
        serviceOnline: state.serviceOnline,
        hasSession: Boolean(state.session),
        sessionSummary: state.session ? summarize(state.session) : null,
      eventSnapshot: state.session?.event || null,
        originalOrder: [...state.originalOrder],
        order: [...state.order],
        orderDirty: state.orderDirty,
        replaying: state.replaying,
        replayStatus: els.replayStatus.dataset.state,
        gate: { ...state.gate },
        importId: state.importRecord?.importId || null,
        importVersionCheck: state.importRecord?.versionCheck || null,
        activeElement: document.activeElement?.id || document.activeElement?.tagName || null,
        pathLabels: (state.session?.path || []).map((n) => ({ id: n.id, kind: n.kind, label: n.label, landmark: Boolean(PATH_KIND_META[n.kind]?.landmark || n.landmark) })),
        traceOrder: (state.session?.trace || []).map((e) => e.listenerId),
      };
    },
    setReplayDelay(ms) {
      state.replayDelay = Number(ms) || 0;
    },
    async capture() {
      stage.triggerSafe();
      updateFocusIndicator();
      return this.getState();
    },
    async captureRealClick(selector = "#triggerBtn") {
      document.querySelector(selector)?.click();
      updateFocusIndicator();
      return this.getState();
    },
    setOrder(ids) {
      if (!isValidPermutation(ids, state.originalOrder)) throw new Error("order 必须是监听器 id 的完整排列");
      changeOrder([...ids]);
      return this.getState();
    },
    moveListener(id, direction) {
      changeOrder(moveOrderItem(state.order, id, direction === -1 || direction === "up" ? -1 : 1));
      return this.getState();
    },
    async replay(order, options = {}) {
      if (Array.isArray(order)) state.order = [...order];
      return runReplay({ delay: options.delay ?? state.replayDelay, gatedTaskNo: options.gatedTaskNo });
    },
    async importFixture() {
      const fixture = await api.oldFixture();
      return ingestBundle(fixture, "old-session-v1.json");
    },
    async importBundleObject(bundle) {
      return ingestBundle(bundle, "e2e-import.json");
    },
    async gateRerun() {
      return handleGateRerun();
    },
    async refreshHistory() {
      return refreshHistory();
    },
    recorder,
  };
}

function summarize(session) {
  const path = session.path || [];
  return {
    eventType: session.event?.type,
    pathCount: path.length,
    listenerCount: (session.listeners || []).length,
    traceCount: (session.trace || []).length,
    hasSlot: path.some((n) => n.kind === "slot"),
    hasShadowRoot: path.some((n) => n.kind === "shadow-root"),
    hasHost: path.some((n) => n.kind === "host"),
    eventDefaultPrevented: session.event?.defaultPrevented ?? null,
    allTraceDefaultPrevented: (session.trace || []).every((e) => !e.defaultPrevented),
  };
}

async function boot() {
  const recorder = createRecorder();
  recorder.on("capture", (session) => {
    state.session = session;
    state.originalOrder = [...session.originalOrder];
    state.order = [...state.originalOrder];
    state.orderDirty = false;
    state.importRecord = null;
    state.gate = { status: "idle", taskNo: null, versionCheck: null };
    els.taskNoChip.textContent = "任务号：实时捕获（保存后分配）";
    renderPath();
    renderOrder();
    renderTrace();
    renderVersionPanel();
    renderGate();
    setReplayStepsPlaceholder();
    setReplayStatus("已捕获", "idle");
    updateFocusIndicator();
  });
  recorder.on("trace", () => {
    renderTrace();
    refreshPathFireState();
  });
  recorder.install((event) => {
    try {
      return event.composedPath().some((n) => n && (n.id === "debugHost" || n.id === "triggerBtn" || n.tagName === "SLOT"));
    } catch {
      return false;
    }
  });
  stage = mountStage(recorder);
  wireControls(recorder);
  renderService();
  renderPath();
  renderOrder();
  renderTrace();
  renderVersionPanel();
  renderGate();
  setReplayStepsPlaceholder();
  updateFocusIndicator();
  window.__slotDebug = buildDebugHandle(recorder);
  await refreshService();
  renderService();
  refreshHistory();
  console.info("[slot-bubble-debugger] ready; window.__slotDebug available for automation");
}

boot().catch((err) => {
  console.error("[slot-bubble-debugger] boot failed", err);
  toast(`初始化失败：${err.message}`, "error", 10000);
});
