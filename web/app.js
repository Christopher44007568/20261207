"use strict";

/* 页面布局组件：命名插槽 + 嵌套插槽 + 动态顺序。
 * 布局配置同时保存在 localStorage（本地）与 Go 服务（带版本号的乐观并发）。
 */

const LS_KEY = "slot-layout-config-v1";

const state = {
  layout: null,        // { version, slots, unassigned }
  selectedId: null,    // 当前选中的插槽 id（撤销时恢复）
  undoStack: [],       // [{ slots, unassigned, selectedId }]
  editingNameId: null, // 正在编辑名称的插槽 id
  currentRunId: null,
};

const $ = (sel) => document.querySelector(sel);

/* ---------- 工具 ---------- */

function uid() {
  return "slot-" + Math.random().toString(36).slice(2, 9);
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function walkSlots(slots, fn, parent = null) {
  for (const s of slots) {
    fn(s, parent, slots);
    if (s.children) walkSlots(s.children, fn, s);
  }
}

function findSlot(id) {
  let found = null;
  walkSlots(state.layout.slots, (s) => { if (s.id === id) found = s; });
  return found;
}

function findParentList(id) {
  let list = null;
  walkSlots(state.layout.slots, (s, parent, siblings) => {
    if (s.id === id) list = siblings;
  });
  return list;
}

function allNames() {
  const names = [];
  walkSlots(state.layout.slots, (s) => names.push((s.name || "").trim()));
  return names;
}

function duplicateNames() {
  const count = {};
  for (const n of allNames()) {
    if (!n) continue;
    count[n] = (count[n] || 0) + 1;
  }
  return Object.keys(count).filter((n) => count[n] > 1);
}

/* ---------- 本地持久化 ---------- */

function persistLocal() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({
      slots: state.layout.slots,
      unassigned: state.layout.unassigned,
    }));
  } catch (e) { /* 本地存储不可用时忽略 */ }
}

function loadLocal() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

/* ---------- 撤销 ---------- */

function pushUndo() {
  state.undoStack.push({
    slots: clone(state.layout.slots),
    unassigned: clone(state.layout.unassigned || []),
    selectedId: state.selectedId,
  });
  if (state.undoStack.length > 100) state.undoStack.shift();
  $("#btn-undo").disabled = false;
}

function undo() {
  const snap = state.undoStack.pop();
  if (!snap) return;
  state.layout.slots = snap.slots;
  state.layout.unassigned = snap.unassigned;
  state.selectedId = snap.selectedId; // 恢复原选择
  persistLocal();
  render();
  restoreFocusAndSelection();
  if (state.undoStack.length === 0) $("#btn-undo").disabled = true;
  showBanner("已撤销：顺序与选中项已恢复", "info");
}

/* ---------- 渲染 ---------- */

function render() {
  renderTree();
  renderUnassigned();
}

function renderTree() {
  const tree = $("#slot-tree");
  tree.innerHTML = "";
  for (const slot of state.layout.slots) {
    tree.appendChild(renderSlot(slot));
  }
}

function renderSlot(slot) {
  const li = document.createElement("li");
  li.className = "slot";
  li.dataset.id = slot.id;
  li.draggable = true;
  li.tabIndex = 0;
  li.setAttribute("role", "treeitem");
  li.setAttribute("aria-level", "1");
  // 可访问名称始终来自状态中的 name，与 DOM 顺序无关，
  // 因此拖拽重排后 aria-label 保持不变。
  li.setAttribute("aria-label", slot.name || "未命名插槽");
  li.setAttribute("aria-selected", String(state.selectedId === slot.id));

  const head = document.createElement("div");
  head.className = "slot-head";

  const name = document.createElement("span");
  name.className = "slot-name";
  name.textContent = slot.name || "未命名插槽";
  name.title = "双击重命名";
  name.addEventListener("dblclick", () => startRename(slot.id, name));
  head.appendChild(name);

  const actions = document.createElement("span");
  actions.className = "slot-actions";
  actions.append(
    iconBtn("↑", "上移", () => moveSlot(slot.id, -1)),
    iconBtn("↓", "下移", () => moveSlot(slot.id, 1)),
    iconBtn("＋子级", "新增子插槽", () => addChildSlot(slot.id)),
    iconBtn("删除", "删除插槽（内容进入待分配区）", () => deleteSlot(slot.id)),
  );
  head.appendChild(actions);
  li.appendChild(head);

  const content = document.createElement("div");
  if (slot.content && slot.content.trim()) {
    content.className = "slot-content";
    content.textContent = slot.content;
  } else {
    // 缺失内容的插槽显示回退内容
    content.className = "slot-content fallback";
    content.textContent = `（回退内容）插槽「${slot.name || "未命名"}」暂无内容`;
  }
  li.appendChild(content);

  const children = document.createElement("ul");
  children.setAttribute("role", "group");
  children.dataset.parentId = slot.id;
  for (const child of slot.children || []) {
    children.appendChild(renderSlot(child));
  }
  li.appendChild(children);

  attachDnD(li, slot.id);
  li.addEventListener("focus", () => selectSlot(slot.id));
  li.addEventListener("click", (e) => { e.stopPropagation(); selectSlot(slot.id); });
  return li;
}

function iconBtn(text, label, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  b.setAttribute("aria-label", label);
  b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
  return b;
}

function selectSlot(id) {
  state.selectedId = id;
  document.querySelectorAll(".slot").forEach((el) => {
    el.setAttribute("aria-selected", String(el.dataset.id === id));
  });
}

// 拖拽重排后调用：焦点回到被拖动的插槽，aria-label 未变。
function restoreFocusAndSelection() {
  if (!state.selectedId) return;
  const el = document.querySelector(`.slot[data-id="${state.selectedId}"]`);
  if (el) el.focus();
}

function renderUnassigned() {
  const list = $("#unassigned-list");
  list.innerHTML = "";
  const items = state.layout.unassigned || [];
  if (items.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = "（空）删除插槽后其内容会出现在这里。";
    list.appendChild(li);
    return;
  }
  items.forEach((item, idx) => {
    const li = document.createElement("li");
    li.className = "unassigned-item";
    const body = document.createElement("div");
    body.textContent = item.content || "（无内容）";
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `来自插槽「${item.slotName}」`;
    const restore = iconBtn("放回顶层", "将该内容恢复为顶层插槽", () => restoreUnassigned(idx));
    li.append(body, meta, restore);
    list.appendChild(li);
  });
}

/* ---------- 编辑操作 ---------- */

function startRename(id, nameEl) {
  const slot = findSlot(id);
  if (!slot) return;
  nameEl.contentEditable = "true";
  nameEl.focus();
  document.getSelection().selectAllChildren(nameEl);
  const commit = () => {
    nameEl.contentEditable = "false";
    const next = nameEl.textContent.trim();
    if (next && next !== slot.name) {
      pushUndo();
      slot.name = next;
      persistLocal();
      render();
      restoreFocusAndSelection();
    } else {
      nameEl.textContent = slot.name || "未命名插槽";
    }
  };
  nameEl.addEventListener("blur", commit, { once: true });
  nameEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); nameEl.blur(); }
    if (e.key === "Escape") { nameEl.textContent = slot.name; nameEl.blur(); }
  });
}

function moveSlot(id, delta) {
  const list = findParentList(id);
  if (!list) return;
  const idx = list.findIndex((s) => s.id === id);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= list.length) return;
  pushUndo();
  [list[idx], list[target]] = [list[target], list[idx]];
  state.selectedId = id;
  persistLocal();
  render();
  restoreFocusAndSelection();
}

function addChildSlot(parentId) {
  const parent = findSlot(parentId);
  if (!parent) return;
  pushUndo();
  const child = { id: uid(), name: uniqueName("新插槽"), content: "", children: [] };
  parent.children = parent.children || [];
  parent.children.push(child);
  state.selectedId = child.id;
  persistLocal();
  render();
  restoreFocusAndSelection();
}

function addRootSlot() {
  pushUndo();
  const slot = { id: uid(), name: uniqueName("新插槽"), content: "", children: [] };
  state.layout.slots.push(slot);
  state.selectedId = slot.id;
  persistLocal();
  render();
  restoreFocusAndSelection();
}

function uniqueName(base) {
  const names = new Set(allNames());
  if (!names.has(base)) return base;
  let i = 2;
  while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

// 删除插槽：其内容（含后代内容）进入待分配区。
function deleteSlot(id) {
  const list = findParentList(id);
  if (!list) return;
  const idx = list.findIndex((s) => s.id === id);
  if (idx < 0) return;
  pushUndo();
  const [removed] = list.splice(idx, 1);
  state.layout.unassigned = state.layout.unassigned || [];
  walkSlots([removed], (s) => {
    if (s.content && s.content.trim()) {
      state.layout.unassigned.push({ slotId: s.id, slotName: s.name, content: s.content });
    }
  });
  if (state.selectedId === id) state.selectedId = null;
  persistLocal();
  render();
  showBanner(`插槽「${removed.name}」已删除，内容已进入待分配区`, "info");
}

function restoreUnassigned(idx) {
  const item = state.layout.unassigned[idx];
  if (!item) return;
  pushUndo();
  state.layout.unassigned.splice(idx, 1);
  const slot = { id: uid(), name: uniqueName(item.slotName || "恢复的插槽"), content: item.content, children: [] };
  state.layout.slots.push(slot);
  state.selectedId = slot.id;
  persistLocal();
  render();
  restoreFocusAndSelection();
}

/* ---------- 拖拽排序 / 嵌套 ---------- */

let dragId = null;

function attachDnD(li, id) {
  li.addEventListener("dragstart", (e) => {
    dragId = id;
    li.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
    e.stopPropagation();
  });
  li.addEventListener("dragend", () => {
    dragId = null;
    li.classList.remove("dragging");
    document.querySelectorAll(".drop-target").forEach((el) => el.classList.remove("drop-target"));
  });
  li.addEventListener("dragover", (e) => {
    if (!dragId || dragId === id || isDescendant(dragId, id)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    li.classList.add("drop-target");
  });
  li.addEventListener("dragleave", () => li.classList.remove("drop-target"));
  li.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    li.classList.remove("drop-target");
    if (!dragId || dragId === id || isDescendant(dragId, id)) return;
    // 落在上半部分：插到目标前面（同级排序）；下半部分：成为目标的子级（嵌套）。
    const rect = li.getBoundingClientRect();
    const asChild = e.clientY > rect.top + rect.height / 2;
    reorderSlot(dragId, id, asChild);
  });
}

function isDescendant(ancestorId, maybeChildId) {
  const ancestor = findSlot(ancestorId);
  if (!ancestor) return false;
  let found = false;
  walkSlots(ancestor.children || [], (s) => { if (s.id === maybeChildId) found = true; });
  return found;
}

function reorderSlot(movedId, targetId, asChild) {
  const fromList = findParentList(movedId);
  if (!fromList) return;
  pushUndo();
  const fromIdx = fromList.findIndex((s) => s.id === movedId);
  const [moved] = fromList.splice(fromIdx, 1);
  if (asChild) {
    const target = findSlot(targetId);
    target.children = target.children || [];
    target.children.push(moved);
  } else {
    const toList = findParentList(targetId);
    const toIdx = toList.findIndex((s) => s.id === targetId);
    toList.splice(toIdx, 0, moved);
  }
  // 保持原选择并恢复焦点；aria-label 由 name 派生，重排后不变。
  state.selectedId = movedId;
  persistLocal();
  render();
  restoreFocusAndSelection();
}

/* ---------- 保存（重复名称阻止；并发冲突恢复） ---------- */

async function saveLayout() {
  const dups = duplicateNames();
  if (dups.length > 0) {
    showBanner(`无法保存：存在重复插槽名称 ${dups.map((n) => `「${n}」`).join("、")}，请先改名`, "error");
    return;
  }
  const empties = allNames().filter((n) => !n).length;
  if (empties > 0) {
    showBanner("无法保存：存在未命名插槽", "error");
    return;
  }
  let res;
  try {
    res = await fetch("/api/layout", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseVersion: state.layout.version,
        layout: { slots: state.layout.slots, unassigned: state.layout.unassigned || [] },
      }),
    });
  } catch (e) {
    showBanner("保存失败：无法连接本地服务（配置已保留在本地存储）", "error");
    return;
  }
  if (res.status === 422) {
    const body = await res.json();
    showBanner(`服务器拒绝保存：${(body.problems || []).join("；")}`, "error");
    return;
  }
  if (res.status === 409) {
    // 并发修改恢复：保留当前编辑为可撤销快照，再加载最新版本。
    const body = await res.json();
    pushUndo();
    state.layout = {
      version: body.layout.version,
      slots: body.layout.slots || [],
      unassigned: body.layout.unassigned || [],
    };
    persistLocal();
    render();
    showBanner("检测到并发修改：已加载最新布局，你的旧编辑可通过「撤销」找回", "error");
    return;
  }
  if (!res.ok) {
    showBanner(`保存失败（HTTP ${res.status}）`, "error");
    return;
  }
  const saved = await res.json();
  state.layout.version = saved.version;
  persistLocal();
  showBanner(`已保存（版本 ${saved.version}），并已写入本地存储`, "info");
}

/* ---------- 嵌套插槽编排运行与可核对依据 ---------- */

async function runOrchestration() {
  let res;
  try {
    res = await fetch("/api/orchestrate", { method: "POST" });
  } catch (e) {
    showBanner("无法连接本地编排服务", "error");
    return;
  }
  if (res.status === 409) {
    showBanner("已有编排任务在运行，请等待其结束后再发起（新任务将使用新标识）", "error");
    return;
  }
  if (!res.ok) {
    showBanner(`启动编排失败（HTTP ${res.status}）`, "error");
    return;
  }
  const run = await res.json();
  state.currentRunId = run.id;
  showBanner(`编排已启动：${run.id}（第 ${run.generation} 代标识）`, "info");
  pollRun(run.id);
}

async function pollRun(id) {
  try {
    const res = await fetch(`/api/runs/${id}`);
    if (!res.ok) return;
    const run = await res.json();
    renderRunDetail(run);
    if (run.status === "running") {
      setTimeout(() => pollRun(id), 300);
    } else {
      loadRuns();
    }
  } catch (e) { /* 忽略轮询错误 */ }
}

async function loadRuns() {
  try {
    const res = await fetch("/api/runs");
    if (!res.ok) return;
    const runs = await res.json();
    renderRunList(runs);
  } catch (e) { /* 服务未启动时保持空白 */ }
}

function renderRunList(runs) {
  const box = $("#run-list");
  box.innerHTML = "";
  if (!runs || runs.length === 0) {
    box.innerHTML = '<p class="empty-note">暂无运行记录。点击「运行嵌套插槽编排」开始。</p>';
    return;
  }
  for (const run of runs.slice().reverse()) {
    const item = document.createElement("div");
    item.className = "run-item";
    item.innerHTML =
      `<strong>${run.id}</strong> ` +
      `<span class="run-status-${run.status}">${statusText(run.status)}</span> ` +
      `<span class="meta">步骤 ${run.stepsDone}/${run.stepsTotal}，重试 ${run.retriesTotal} 次</span>`;
    item.addEventListener("click", () => renderRunDetail(run));
    box.appendChild(item);
  }
}

function renderRunDetail(run) {
  const box = $("#run-detail");
  const rows = (run.attempts || []).map((a) =>
    `<tr><td>${a.slotName}</td><td>${a.try}</td>` +
    `<td>${a.ok ? "成功" : "失败"}</td><td>${a.err || ""}</td>` +
    `<td>${new Date(a.at).toLocaleTimeString()}</td></tr>`
  ).join("");
  box.innerHTML =
    `<p><strong>${run.id}</strong> · <span class="run-status-${run.status}">${statusText(run.status)}</span>` +
    ` · 基于布局版本 ${run.baseVersion}${run.detail ? ` · ${run.detail}` : ""}</p>` +
    (rows
      ? `<table><thead><tr><th>插槽</th><th>尝试</th><th>结果</th><th>错误</th><th>时间</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<p class="empty-note">尚无尝试记录。</p>');
}

function statusText(s) {
  return { running: "运行中", succeeded: "成功", failed: "失败", conflict: "并发冲突已中止" }[s] || s;
}

/* ---------- 提示条 ---------- */

let bannerTimer = null;

function showBanner(msg, kind) {
  const el = $("#banner");
  el.textContent = msg;
  el.className = kind === "info" ? "banner info" : "banner";
  el.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

/* ---------- 初始化 ---------- */

async function init() {
  let serverLayout = null;
  try {
    const res = await fetch("/api/layout");
    if (res.ok) serverLayout = await res.json();
  } catch (e) { /* 离线启动 */ }

  const local = loadLocal();
  if (serverLayout) {
    state.layout = {
      version: serverLayout.version,
      slots: serverLayout.slots || [],
      unassigned: serverLayout.unassigned || [],
    };
  } else if (local) {
    state.layout = { version: 0, slots: local.slots || [], unassigned: local.unassigned || [] };
    showBanner("本地服务不可用，已从本地存储恢复布局", "info");
  } else {
    state.layout = { version: 0, slots: [], unassigned: [] };
  }

  $("#btn-add-root").addEventListener("click", addRootSlot);
  $("#btn-undo").addEventListener("click", undo);
  $("#btn-save").addEventListener("click", saveLayout);
  $("#btn-run").addEventListener("click", runOrchestration);
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "z") { e.preventDefault(); undo(); }
  });

  render();
  loadRuns();
}

init();
