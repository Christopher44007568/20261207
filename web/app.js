"use strict";

const API_BASE = "/api/v1/highcontrast";

const state = {
  record: null,
  rows: [],
  hunks: [],
  selectedRowId: null,
  onlyUnhandled: false,
  themeBeforeOpen: null,
  focusBeforeOpen: null,
  viewerOpen: false,
  syncFailed: false,
};

const el = {
  root: document.documentElement,
  paneLeft: document.getElementById("pane-left"),
  paneRight: document.getElementById("pane-right"),
  hunkList: document.getElementById("hunk-list"),
  hunkSummary: document.getElementById("hunk-summary"),
  syncStatus: document.getElementById("sync-status"),
  positionText: document.getElementById("position-text"),
  positionBar: document.getElementById("position-bar"),
  filter: document.getElementById("filter-unhandled"),
  dialog: document.getElementById("import-dialog"),
  form: document.getElementById("import-form"),
  replayNote: document.getElementById("replay-note"),
  leftMeta: document.getElementById("left-meta"),
  rightMeta: document.getElementById("right-meta"),
};

/* ---------------- Theme ---------------- */

function applyTheme(theme) {
  // Only the data-theme attribute changes; the rendered rows and selection
  // are untouched, so diff position and selection survive theme switches.
  el.root.setAttribute("data-theme", theme);
  document
    .querySelectorAll("[data-theme-choice]")
    .forEach((btn) =>
      btn.setAttribute("aria-pressed", String(btn.dataset.themeChoice === theme))
    );
}

document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
  btn.addEventListener("click", () => applyTheme(btn.dataset.themeChoice));
});

function openViewer() {
  // Snapshot the caller's theme and focus so closing can restore both.
  state.themeBeforeOpen = el.root.getAttribute("data-theme");
  state.focusBeforeOpen = document.activeElement;
  state.viewerOpen = true;
}

function closeViewer() {
  if (!state.viewerOpen) return;
  state.viewerOpen = false;
  if (state.themeBeforeOpen) applyTheme(state.themeBeforeOpen);
  if (state.focusBeforeOpen && typeof state.focusBeforeOpen.focus === "function") {
    state.focusBeforeOpen.focus();
  }
}

/* ---------------- Import / replay ---------------- */

document.getElementById("btn-import").addEventListener("click", () => {
  openViewer();
  el.dialog.showModal();
});

document.getElementById("import-cancel").addEventListener("click", () => {
  el.dialog.close("cancel");
});

el.dialog.addEventListener("close", () => {
  if (el.dialog.returnValue === "cancel") closeViewer();
});

el.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const fd = new FormData(el.form);
  const payload = Object.fromEntries(fd.entries());
  try {
    const resp = await fetch(`${API_BASE}/imports`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept-Version": "v1" },
      body: JSON.stringify(payload),
    });
    const body = await resp.json();
    if (!resp.ok) throw new Error(body.error || "import failed");
    state.record = body.data;
    state.rows = body.data.rows;
    state.hunks = body.data.hunks;
    // Keep the current selection when replaying/switching data only if the
    // row id still exists; otherwise fall back to the first visible change.
    if (!state.rows.some((r) => r.id === state.selectedRowId)) {
      state.selectedRowId = null;
    }
    el.replayNote.hidden = true;
    if (body.reused) {
      el.replayNote.hidden = false;
      el.replayNote.textContent =
        `重复导入已复用原业务结果（checksum ${body.checksum}，` +
        `未处理 ${body.unhandledCount}/${body.totalHunks}）。`;
    }
    renderAll();
    el.dialog.close("ok");
  } catch (err) {
    alert("导入失败：" + err.message);
  }
});

/* ---------------- Rendering ---------------- */

function hunkById(id) {
  return state.hunks.find((h) => h.id === id);
}

function rowVisible(row) {
  if (!row.visible) return false;
  if (state.onlyUnhandled) {
    const hunk = hunkById(row.hunkId);
    return Boolean(hunk && !hunk.handled);
  }
  return true;
}

function renderAll() {
  renderPanes();
  renderHunkList();
  renderMeta();
  restoreSelection();
}

function renderMeta() {
  const src = state.record.source;
  el.leftMeta.textContent = `左侧 · ${src.file} · ${src.leftRev}`;
  el.rightMeta.textContent = `右侧 · ${src.file} · ${src.rightRev}`;
}

window.hcdiff = { state, rowVisible, hunkById, el, API_BASE, renderAll };

/* ---------------- Pane rendering ---------------- */

function buildRow(row, side) {
  const line = side === "left" ? row.left : row.right;
  const div = document.createElement("div");
  div.className = `row op-${row.op}`;
  div.dataset.rowId = row.id;
  if (!rowVisible(row)) div.hidden = true;
  const lineno = document.createElement("span");
  lineno.className = "lineno";
  lineno.textContent = line ? String(line.lineNo) : "";
  const marker = document.createElement("span");
  marker.className = "marker";
  const content = document.createElement("span");
  content.className = "content";
  content.textContent = line ? line.text : "";
  div.append(lineno, marker, content);
  div.addEventListener("click", () => selectRow(row.id, true));
  return div;
}

function renderPanes() {
  el.paneLeft.innerHTML = "";
  el.paneRight.innerHTML = "";
  const fragL = document.createDocumentFragment();
  const fragR = document.createDocumentFragment();
  state.rows.forEach((row) => {
    fragL.appendChild(buildRow(row, "left"));
    fragR.appendChild(buildRow(row, "right"));
  });
  el.paneLeft.appendChild(fragL);
  el.paneRight.appendChild(fragR);
}

function renderHunkList() {
  el.hunkList.innerHTML = "";
  const unhandled = state.hunks.filter((h) => !h.handled).length;
  el.hunkSummary.textContent = `未处理 ${unhandled}/${state.hunks.length}`;

  state.hunks.forEach((hunk) => {
    const li = document.createElement("li");
    li.dataset.hunkId = hunk.id;
    if (state.onlyUnhandled && hunk.handled) li.hidden = true;

    const title = document.createElement("div");
    title.textContent = `${hunk.id} · 行 ${hunk.rowStart + 1}–${hunk.rowEnd + 1}`;
    const meta = document.createElement("div");
    meta.className = "hunk-meta";
    meta.textContent = `来源: ${hunk.source.importId} / ${hunk.source.file} ` +
      `(${hunk.source.leftRev}→${hunk.source.rightRev})`;
    const badges = document.createElement("div");
    badges.className = "hunk-badges";
    badges.innerHTML =
      `<span class="badge">+${hunk.addCount}</span>` +
      `<span class="badge">-${hunk.delCount}</span>` +
      `<span class="badge ${hunk.handled ? "handled" : ""}">` +
      `${hunk.handled ? "已处理" : "未处理"}</span>`;
    li.append(title, meta, badges);
    li.addEventListener("click", () => jumpToHunk(hunk.id));
    li.addEventListener("dblclick", () => toggleHandled(hunk.id));
    el.hunkList.appendChild(li);
  });
}

/* ---------------- Selection & keyboard nav ---------------- */

function visibleChangeRows() {
  return state.rows.filter((r) => r.op !== "equal" && rowVisible(r));
}

function selectRow(rowId, scroll) {
  if (rowId == null) return;
  const row = state.rows.find((r) => r.id === rowId);
  if (!row || !rowVisible(row)) return; // never land on an invisible diff
  state.selectedRowId = rowId;
  document.querySelectorAll(".row.selected").forEach((node) => {
    node.classList.remove("selected");
  });
  document
    .querySelectorAll(`.row[data-row-id="${CSS.escape(rowId)}"]`)
    .forEach((node) => node.classList.add("selected"));
  el.hunkList.querySelectorAll("li").forEach((li) => {
    li.setAttribute("aria-current", String(li.dataset.hunkId === row.hunkId));
  });
  if (scroll) scrollRowIntoView(rowId);
  updatePositionText();
}

function restoreSelection() {
  if (state.selectedRowId && rowVisible(state.rows.find((r) => r.id === state.selectedRowId))) {
    selectRow(state.selectedRowId, false);
  } else {
    const first = visibleChangeRows()[0];
    if (first) selectRow(first.id, false);
  }
}

function moveSelection(direction) {
  const changes = visibleChangeRows();
  if (!changes.length) return;
  const idx = changes.findIndex((r) => r.id === state.selectedRowId);
  const next = direction === "next"
    ? changes[Math.min(idx + 1, changes.length - 1)]
    : changes[Math.max(idx - 1, 0)];
  if (next) selectRow(next.id, true);
}

function jumpToHunk(hunkId) {
  const target = state.rows.find(
    (r) => r.hunkId === hunkId && r.op !== "equal" && rowVisible(r)
  );
  if (target) selectRow(target.id, true);
}

document.addEventListener("keydown", (event) => {
  if (!state.viewerOpen || event.target.closest("dialog")) return;
  switch (event.key) {
    case "n":
    case "N":
      event.preventDefault();
      moveSelection("next");
      break;
    case "p":
    case "P":
      event.preventDefault();
      moveSelection("prev");
      break;
    case "Escape":
      event.preventDefault();
      closeViewer();
      break;
  }
});

el.filter.addEventListener("change", () => {
  state.onlyUnhandled = el.filter.checked;
  // Re-apply visibility without rebuilding scroll state more than needed;
  // selection moves away if it became invisible.
  document.querySelectorAll(".row").forEach((node) => {
    const row = state.rows.find((r) => r.id === node.dataset.rowId);
    node.hidden = !rowVisible(row);
  });
  renderHunkList();
  const current = state.rows.find((r) => r.id === state.selectedRowId);
  if (!current || !rowVisible(current)) {
    const first = visibleChangeRows()[0];
    if (first) selectRow(first.id, true);
  }
});

/* ---------------- Handled state ---------------- */

async function toggleHandled(hunkId) {
  const hunk = hunkById(hunkId);
  if (!hunk || !state.record) return;
  const resp = await fetch(
    `${API_BASE}/imports/${encodeURIComponent(state.record.source.importId)}` +
      `/hunks/${encodeURIComponent(hunkId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "Accept-Version": "v1" },
      body: JSON.stringify({ handled: !hunk.handled }),
    }
  );
  if (!resp.ok) {
    alert("更新处理状态失败");
    return;
  }
  const body = await resp.json();
  state.hunks = body.data.hunks;
  renderHunkList();
  if (state.onlyUnhandled) el.filter.dispatchEvent(new Event("change"));
}

/* ---------------- Scroll synchronization ---------------- */

let syncing = false;

function syncFrom(sourcePane, targetPane) {
  if (syncing) return;
  syncing = true;
  try {
    targetPane.scrollTop = sourcePane.scrollTop;
    targetPane.scrollLeft = sourcePane.scrollLeft;
    state.syncFailed = false;
    el.syncStatus.removeAttribute("data-level");
    el.syncStatus.textContent = "滚动同步正常";
  } catch (err) {
    state.syncFailed = true;
    showBothPositions();
  } finally {
    // Release after the programmatic scroll event has drained, otherwise
    // the mirrored pane's own scroll handler would ping-pong back.
    requestAnimationFrame(() => {
      syncing = false;
      updatePositionText();
    });
  }
}

function showBothPositions() {
  // When synchronization fails, surface each side's current position so
  // the user can realign manually instead of losing their place.
  el.syncStatus.setAttribute("data-level", "error");
  el.syncStatus.textContent =
    "滚动同步失败：左 " + describeTop(el.paneLeft) +
    " ｜ 右 " + describeTop(el.paneRight);
}

function describeTop(pane) {
  const row = Array.from(pane.querySelectorAll(".row")).find((node) => !node.hidden);
  const top = pane.scrollTop;
  const firstVisible = row ? row.dataset.rowId : "-";
  return `偏移 ${Math.round(top)}px（首行 ${firstVisible}）`;
}

function updatePositionText() {
  const changes = visibleChangeRows();
  const idx = changes.findIndex((r) => r.id === state.selectedRowId);
  el.positionText.textContent =
    `差异 ${idx >= 0 ? idx + 1 : 0}/${changes.length} · ` +
    `左 ${describeTop(el.paneLeft)} · 右 ${describeTop(el.paneRight)}`;
}

function scrollRowIntoView(rowId) {
  const node = el.paneLeft.querySelector(`.row[data-row-id="${CSS.escape(rowId)}"]`);
  if (node) node.scrollIntoView({ block: "center" });
}

el.paneLeft.addEventListener("scroll", () => syncFrom(el.paneLeft, el.paneRight));
el.paneRight.addEventListener("scroll", () => syncFrom(el.paneRight, el.paneLeft));

document.getElementById("btn-close").addEventListener("click", closeViewer);

/* ---------------- Seed sample so the viewer is usable immediately ---------------- */

el.form.elements.leftText.value =
  "服务监听端口 8080\n超时时间 30 秒\n启用缓存: true\n日志级别: info\n重试次数: 3\n";
el.form.elements.rightText.value =
  "服务监听端口 9090\n超时时间 60 秒\n启用缓存: true\n日志级别: debug\n重试次数: 5\n";
applyTheme("light");
openViewer();
el.dialog.showModal();
