"use strict";

// ---- 状态 ----
const state = {
  offline: false,
  drafts: [],          // 当前展示的草稿（本地为准）
  knownRevs: {},       // 客户端已持有的服务器草稿版本
  restoreFailed: false // 上次恢复是否失败（失败则继续用本地版本）
};

const LS_KEY = "offline-switcher-drafts";
const $ = (id) => document.getElementById(id);

function loadLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_KEY) || "null");
    if (saved) {
      state.drafts = saved.drafts || [];
      state.knownRevs = saved.knownRevs || {};
    }
  } catch { /* 忽略损坏的本地数据 */ }
}

function saveLocal() {
  localStorage.setItem(LS_KEY, JSON.stringify({
    drafts: state.drafts,
    knownRevs: state.knownRevs
  }));
}

// ---- 横幅：复用唯一元素，绝不重复叠加 ----
function setBanner(text) {
  const banner = $("banner");
  if (!text) {
    banner.classList.add("hidden");
    banner.textContent = "";
    return;
  }
  banner.textContent = text; // 就地更新，而不是新建节点
  banner.classList.remove("hidden");
}

// ---- 模块渲染：标出降级范围 ----
async function renderModules() {
  const res = await fetch(`/api/page?offline=${state.offline}`);
  const page = await res.json();
  const list = $("moduleList");
  list.innerHTML = "";
  for (const m of page.modules) {
    const li = document.createElement("li");
    li.className = m.degraded ? "degraded" : "";
    li.title = m.degradeTip || "";
    const badge = m.degraded
      ? '<span class="badge">已降级</span>'
      : '<span class="badge ok">可用</span>';
    li.innerHTML = `${m.title}${badge}`;
    list.appendChild(li);
  }
  return page;
}

// ---- 草稿渲染 ----
function renderDrafts() {
  const list = $("draftList");
  list.innerHTML = "";
  for (const d of state.drafts) {
    const li = document.createElement("li");
    const tag = d.origin === "offline"
      ? '<span class="tag offline">离线新增</span>'
      : '<span class="tag">已同步</span>';
    li.innerHTML = `<strong>${escapeHtml(d.title)}</strong>${tag}` +
      `<span class="meta">${new Date(d.updatedAt * 1000).toLocaleString()}</span>` +
      `<div>${escapeHtml(d.body || "")}</div>`;
    list.appendChild(li);
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

// ---- 离线模式切换 ----
async function enterOffline() {
  state.offline = true;
  $("toggleLabel").textContent = "离线模式";
  const page = await renderModules();
  setBanner(page.banner); // 暂停外部依赖，保留本地模块
}

async function exitOffline() {
  state.offline = false;
  $("toggleLabel").textContent = "在线模式";
  const offlineDrafts = state.drafts.filter((d) => d.origin === "offline");
  const fail = $("failRestore").checked ? "?fail=1" : "";
  try {
    const res = await fetch(`/api/restore${fail}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ offlineDrafts, knownRevs: state.knownRevs })
    });
    if (!res.ok) throw new Error(`restore ${res.status}`);
    const resp = await res.json();
    applyDelta(resp.delta);          // 只恢复必要的数据增量
    for (const d of resp.merged) {   // 离线草稿已被服务端接受
      markSynced(d.id);
    }
    state.restoreFailed = false;
    setBanner("");
  } catch {
    // 恢复失败：继续使用本地版本，离线草稿不被覆盖
    state.restoreFailed = true;
    setBanner("恢复失败：已保留本地版本，可稍后重试退出离线模式");
    state.offline = true;
    $("offlineToggle").checked = true;
    $("toggleLabel").textContent = "离线模式";
  }
  await renderModules();
  renderDrafts();
  saveLocal();
}

// ---- 历史导入：旧数据只读，当前操作继续 ----
async function importHistory() {
  const oldRecords = [
    { id: "old-1", title: "旧数据快照 A", body: "重放的历史记录", updatedAt: 1700000000 },
    { id: "old-2", title: "旧数据快照 B", body: "重放的历史记录", updatedAt: 1700000100 }
  ];
  await fetch("/api/history/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(oldRecords)
  });
  const res = await fetch("/api/history");
  const history = await res.json();
  const list = $("historyList");
  list.innerHTML = "";
  for (const h of history) {
    const li = document.createElement("li");
    li.innerHTML = `<strong>${escapeHtml(h.title)}</strong>` +
      '<span class="tag">只读</span>' +
      `<span class="meta">${new Date(h.updatedAt * 1000).toLocaleString()}</span>`;
    list.appendChild(li);
  }
}

// ---- 双视图同步：已有对象更新而非复制 ----
const viewAObjects = [
  { id: "v1", title: "任务一", state: "todo", rev: 1 },
  { id: "v2", title: "任务二", state: "doing", rev: 1 }
];
let syncCount = 0;

function renderView(elId, objects) {
  const list = $(elId);
  list.innerHTML = "";
  for (const o of objects) {
    const li = document.createElement("li");
    li.innerHTML = `<strong>${escapeHtml(o.title)}</strong>` +
      `<span class="tag">${escapeHtml(o.state)}</span>` +
      `<span class="meta">rev ${o.rev}</span>`;
    list.appendChild(li);
  }
}

async function syncViews() {
  syncCount++;
  // 每次同步推进 rev，模拟源视图的对象变更
  const outgoing = viewAObjects.map((o) => ({ ...o, rev: o.rev + 1 }));
  viewAObjects.splice(0, viewAObjects.length, ...outgoing);
  const res = await fetch("/api/views/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target: "board", objects: outgoing })
  });
  const result = await res.json();
  const viewB = await (await fetch("/api/views?which=b")).json();
  renderView("viewA", viewAObjects);
  renderView("viewB", Object.values(viewB.objects));
  setBannerTemp(`第 ${syncCount} 次同步：更新 ${result.updated} 个、新增 ${result.inserted} 个，看板共 ${result.total} 个对象（已有对象已更新而非复制）`);
}

// 同步结果提示写入页面区块，不占用离线横幅
function setBannerTemp(text) {
  let note = $("syncNote");
  if (!note) {
    note = document.createElement("p");
    note.id = "syncNote";
    note.className = "hint";
    $("syncBtn").after(note);
  }
  note.textContent = text;
}

// ---- 启动 ----
async function init() {
  loadLocal();
  $("offlineToggle").addEventListener("change", (e) => {
    if (e.target.checked) enterOffline();
    else exitOffline();
  });
  $("draftForm").addEventListener("submit", saveDraft);
  $("importBtn").addEventListener("click", importHistory);
  $("syncBtn").addEventListener("click", syncViews);
  await renderModules();
  renderDrafts();
  renderView("viewA", viewAObjects);
}

init();

// 只应用服务器返回的必要增量；离线期间的新草稿优先于旧缓存
function applyDelta(delta) {
  for (const d of delta || []) {
    const idx = state.drafts.findIndex((x) => x.id === d.id);
    if (idx === -1) {
      state.drafts.push(d);
    } else if (state.drafts[idx].origin !== "offline" &&
               d.updatedAt > state.drafts[idx].updatedAt) {
      state.drafts[idx] = d;
    }
    state.knownRevs[d.id] = Math.max(state.knownRevs[d.id] || 0, d.updatedAt);
  }
}

function markSynced(id) {
  const d = state.drafts.find((x) => x.id === id);
  if (d) {
    d.origin = "server";
    state.knownRevs[id] = d.updatedAt;
  }
}

// ---- 草稿保存：离线期间照常可用 ----
function saveDraft(evt) {
  evt.preventDefault();
  const title = $("draftTitle").value.trim();
  if (!title) return;
  state.drafts.push({
    id: `d-${Date.now()}`,
    title,
    body: $("draftBody").value.trim(),
    updatedAt: Math.floor(Date.now() / 1000),
    origin: "offline" // 未同步前都视为本地新草稿
  });
  $("draftTitle").value = "";
  $("draftBody").value = "";
  renderDrafts();
  saveLocal();
}
