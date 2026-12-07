// 入口：加载边界数据、渲染工作视图、装配拖拽/撤销/版本恢复。

import { SortableModel } from "./model.js";
import { DragController } from "./dnd.js";
import { Announcer } from "./announcer.js";
import { renderSyncView } from "./sync.js";

const boardA = document.getElementById("view-a");
const boardB = document.getElementById("view-b");
const pausedList = document.getElementById("paused-list");
const announcer = new Announcer(document.getElementById("announcer"));

const view = {
  selection: [],
  focusId: null,
};

let model = null;
let dnd = null;

async function api(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

function renderBoard() {
  const activeId = document.activeElement?.dataset?.itemId;
  boardA.textContent = "";
  for (const g of model.groups) {
    const section = document.createElement("div");
    section.className = "group";
    section.dataset.groupId = g.id;
    const h = document.createElement("h3");
    h.textContent = g.title;
    const ul = document.createElement("ul");
    ul.setAttribute("role", "listbox");
    ul.setAttribute("aria-label", g.title);
    ul.setAttribute("aria-multiselectable", "true");
    for (const it of model.itemsOf(g.id)) {
      ul.append(renderItem(it, g));
    }
    section.append(h, ul);
    boardA.append(section);
  }
  if (activeId) focusItem(activeId);
  document.getElementById("undo").disabled = model.undoStack.length === 0;
}

function renderItem(it, g) {
  const li = document.createElement("li");
  li.className = "item";
  li.dataset.itemId = it.id;
  li.tabIndex = 0;
  li.setAttribute("role", "option");
  li.setAttribute("aria-selected", view.selection.includes(it.id) ? "true" : "false");
  li.setAttribute(
    "aria-label",
    `${it.label}，分组${g.title}，第 ${it.order + 1} 位，空格拾起移动`
  );
  const handle = document.createElement("span");
  handle.className = "handle";
  handle.textContent = "⠿";
  handle.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.textContent = it.label;
  const meta = document.createElement("span");
  meta.className = "meta";
  meta.textContent = it.assignee ? `${it.assignee} · ${it.estimate}h` : "未指派";
  li.append(handle, label, meta);
  li.addEventListener("click", (e) => {
    if (e.ctrlKey || e.metaKey) {
      toggleSelection(it.id);
    } else {
      setSelection([it.id]);
    }
    view.focusId = it.id;
  });
  li.addEventListener("focus", () => {
    view.focusId = it.id;
  });
  return li;
}

function setSelection(ids) {
  view.selection = [...ids];
  for (const el of boardA.querySelectorAll("[data-item-id]")) {
    el.setAttribute(
      "aria-selected",
      view.selection.includes(el.dataset.itemId) ? "true" : "false"
    );
  }
}

function toggleSelection(id) {
  setSelection(
    view.selection.includes(id)
      ? view.selection.filter((s) => s !== id)
      : [...view.selection, id]
  );
}

function focusItem(id) {
  const el = id && boardA.querySelector(`[data-item-id="${id}"]`);
  if (el) el.focus();
}

function refresh() {
  renderBoard();
  renderSyncView(model, boardB, pausedList);
}

// ---- 版本恢复：先比对后续提交，再允许确认恢复 ----

const dialog = document.getElementById("restore-dialog");
const commitSelect = document.getElementById("commit-select");
const diffBox = document.getElementById("restore-diff");
const applyBtn = document.getElementById("restore-apply");

function openRestoreDialog() {
  commitSelect.textContent = "";
  for (const c of [...model.commits].reverse()) {
    const opt = document.createElement("option");
    opt.value = String(c.seq);
    opt.textContent = `#${c.seq} ${c.label}`;
    commitSelect.append(opt);
  }
  diffBox.textContent = "请先点击「比对后续提交」，确认差异后再恢复。";
  applyBtn.disabled = true;
  dialog.hidden = false;
  commitSelect.focus();
}

function compareSelected() {
  const seq = Number(commitSelect.value);
  const result = model.compareWithLaterCommits(seq);
  if (!result) {
    diffBox.textContent = "找不到该版本。";
    applyBtn.disabled = true;
    return;
  }
  if (result.laterCount === 0) {
    diffBox.textContent = `版本 #${seq} 之后没有后续提交，可直接恢复。`;
  } else {
    diffBox.textContent =
      `版本 #${seq} 之后有 ${result.laterCount} 个提交，差异如下：\n` +
      (result.diffs.length ? result.diffs.join("\n") : "（后续提交未改变布局）");
  }
  applyBtn.disabled = false;
}

function applyRestore() {
  const seq = Number(commitSelect.value);
  if (model.restore(seq)) {
    announcer.say(`已恢复版本 #${seq}`);
  }
  dialog.hidden = true;
}

// ---- 装配 ----

async function loadScenario(name) {
  const snapshot = name
    ? await api(`/api/scenario/${encodeURIComponent(name)}`, { method: "POST" })
    : await api("/api/boundary");
  model = new SortableModel(snapshot);
  model.addEventListener("change", refresh);
  view.selection = [];
  if (!dnd) {
    dnd = new DragController(
      model,
      {
        board: boardA,
        getSelection: () => view.selection,
        setSelection,
        focusItem,
        focusedItemId: () => view.focusId,
      },
      announcer
    );
  } else {
    dnd.model = model;
  }
  refresh();
}

async function init() {
  const { scenarios, current } = await api("/api/scenarios");
  const select = document.getElementById("scenario");
  for (const name of scenarios) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    select.append(opt);
  }
  select.value = current;
  select.addEventListener("change", () => loadScenario(select.value));

  document.getElementById("undo").addEventListener("click", () => {
    const label = model.undo();
    if (label) announcer.say(`已撤销：${label}`);
  });
  document.getElementById("restore").addEventListener("click", openRestoreDialog);
  document.getElementById("restore-compare").addEventListener("click", compareSelected);
  document.getElementById("restore-apply").addEventListener("click", applyRestore);
  document.getElementById("restore-cancel").addEventListener("click", () => {
    dialog.hidden = true;
  });

  await loadScenario(null);
}

init().catch((err) => {
  announcer.say(`加载失败：${err.message}`);
  console.error(err);
});
