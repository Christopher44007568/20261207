import { DraftLockCoordinator } from "./lock-coordinator.js";
import { diffLines, renderDiff } from "./diff.js";

const DRAFT_ID = new URLSearchParams(location.search).get("draft") || "welcome";
const CLIENT_ID = sessionStorage.getItem("client-id") ||
  "tab-" + Math.random().toString(36).slice(2, 8);
sessionStorage.setItem("client-id", CLIENT_ID);

const els = {
  editor: document.getElementById("editor"),
  status: document.getElementById("status"),
  holder: document.getElementById("holder"),
  readonlyBanner: document.getElementById("readonly-banner"),
  readonlyReason: document.getElementById("readonly-reason"),
  takeoverBtn: document.getElementById("takeover-btn"),
  saveBtn: document.getElementById("save-btn"),
  reloadBtn: document.getElementById("reload-btn"),
  conflictPanel: document.getElementById("conflict-panel"),
  conflictInfo: document.getElementById("conflict-info"),
  diffView: document.getElementById("diff-view"),
  useServerBtn: document.getElementById("use-server-btn"),
  keepMineBtn: document.getElementById("keep-mine-btn"),
  log: document.getElementById("log"),
};

// Module session guard: every async callback captures `session` and
// bails out when it is no longer current, so a closed session can never
// overwrite the content of a newly entered one.
let session = null;

function logLine(msg) {
  const line = document.createElement("div");
  line.textContent = "[" + new Date().toLocaleTimeString() + "] " + msg;
  els.log.prepend(line);
}

async function api(path, options = {}, latencyMs = 300) {
  const headers = { "X-Mock-Latency": String(latencyMs), ...(options.headers || {}) };
  return fetch(path, { ...options, headers, signal: options.signal });
}

function setStatus(text) {
  els.status.textContent = text;
}

function showReadOnly(reason, holder, stale) {
  els.editor.readOnly = true;
  els.saveBtn.disabled = true;
  els.readonlyBanner.hidden = false;
  const reasonText =
    reason === "lock-held"
      ? "编辑锁被其他标签页持有"
      : reason === "takeover-denied"
        ? "接管申请被拒绝"
        : "获取编辑锁失败";
  const holderText = holder
    ? "持有者：" + holder.label + "（绑定版本 v" + holder.version + "，" +
      (holder.stale ? "已失联" : "在线") + "）"
    : "持有者：未知";
  els.readonlyReason.textContent = "只读原因：" + reasonText + "。" + holderText;
  els.holder.textContent = holderText;
  // Takeover is only offered once the old page has lost connection.
  els.takeoverBtn.hidden = !stale;
}

function showEditable(version) {
  els.editor.readOnly = false;
  els.saveBtn.disabled = false;
  els.readonlyBanner.hidden = true;
  setStatus("可编辑（锁绑定草稿版本 v" + version + "）");
}

function hideConflict() {
  els.conflictPanel.hidden = true;
}

function showConflict(serverDraft, localContent) {
  els.conflictPanel.hidden = false;
  els.conflictInfo.textContent =
    "冲突：服务器已是 v" + serverDraft.current.version +
    "（" + serverDraft.current.updatedBy + " 于 " + serverDraft.current.updatedAt +
    " 更新），你的编辑基于旧版本。差异如下（- 服务器 / + 本地）：";
  renderDiff(els.diffView, diffLines(serverDraft.current.content, localContent));
  els.useServerBtn.onclick = () => {
    const s = session;
    if (!s) return;
    els.editor.value = serverDraft.current.content;
    s.version = serverDraft.current.version;
    s.coordinator.version = s.version;
    hideConflict();
    setStatus("已载入服务器版本 v" + s.version);
  };
  els.keepMineBtn.onclick = () => {
    const s = session;
    if (!s) return;
    // Re-base: keep local text, save against the newer server version.
    s.version = serverDraft.current.version;
    s.coordinator.version = s.version;
    hideConflict();
    saveDraft();
  };
}

async function saveDraft() {
  const s = session;
  if (!s || !s.coordinator.holding) {
    logLine("保存被拒绝：当前不持有编辑锁");
    return;
  }
  // Repeated same-type action guard: a save is already in flight.
  if (s.saving) {
    logLine("重复保存动作被合并：上一次保存尚未完成");
    s.saveAgain = true;
    return;
  }
  s.saving = true;
  const baseVersion = s.version;
  const content = els.editor.value;
  setStatus("保存中（基于 v" + baseVersion + "）…");
  try {
    const res = await api("/api/drafts/" + DRAFT_ID, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "If-Version-Match": String(baseVersion),
        "X-Author": CLIENT_ID,
      },
      body: JSON.stringify({ content }),
    }, 800);
    if (s !== session) return; // session closed while saving
    if (res.status === 409) {
      // Expired base version: never overwrite the newer server draft,
      // show the difference and let the user decide.
      const payload = await res.json();
      if (s !== session) return;
      logLine("保存冲突：本地基于 v" + baseVersion + "，服务器已更新");
      showConflict(payload.server, content);
      setStatus("保存冲突，等待处理");
      return;
    }
    if (!res.ok) throw new Error("save failed: " + res.status);
    const draft = await res.json();
    if (s !== session) return;
    s.version = draft.current.version;
    s.coordinator.version = s.version; // rebind lock to the new version
    setStatus("已保存 v" + s.version);
    logLine("保存成功，草稿版本 v" + s.version);
  } catch (err) {
    if (s !== session) return;
    if (err.name !== "AbortError") {
      setStatus("保存失败：" + err.message);
      logLine("保存失败：" + err.message);
    }
  } finally {
    if (s === session) {
      s.saving = false;
      if (s.saveAgain) {
        s.saveAgain = false;
        saveDraft();
      }
    }
  }
}

async function loadDraft(s) {
  setStatus("加载草稿…");
  const res = await api("/api/drafts/" + DRAFT_ID, { signal: s.abort.signal });
  if (s !== session) return null;
  if (!res.ok) throw new Error("load failed: " + res.status);
  const draft = await res.json();
  if (s !== session) return null; // stale callback must not touch content
  return draft;
}

async function enterModule() {
  leaveModule(); // ensure any previous session is fully torn down
  const s = {
    version: null,
    saving: false,
    saveAgain: false,
    abort: new AbortController(),
    coordinator: new DraftLockCoordinator({
      draftId: DRAFT_ID,
      clientId: CLIENT_ID,
      label: CLIENT_ID + "（草稿 " + DRAFT_ID + "）",
    }),
  };
  session = s;
  const c = s.coordinator;
  c.addEventListener("acquired", (e) => {
    if (s !== session) return;
    logLine("获得编辑锁（绑定 v" + e.detail.version + "）");
    showEditable(s.version);
  });
  c.addEventListener("readonly", (e) => {
    if (s !== session) return;
    logLine("进入只读：" + e.detail.reason);
    showReadOnly(e.detail.reason, e.detail.holder, e.detail.stale);
    setStatus("只读模式");
  });
  c.addEventListener("remote", (e) => {
    if (s !== session) return;
    logLine("其他标签页持有锁：" + e.detail.holder + "（v" + e.detail.version + "）");
    showReadOnly("lock-held", c.holderInfo(), c.isHolderStale());
  });
  c.addEventListener("released", () => {
    if (s !== session) return;
    logLine("编辑锁已释放");
  });
  try {
    const draft = await loadDraft(s);
    if (!draft) return;
    s.version = draft.current.version;
    els.editor.value = draft.current.content;
    setStatus("已加载 v" + s.version + "，正在获取编辑锁…");
    await c.enter(s.version);
  } catch (err) {
    if (s === session && err.name !== "AbortError") {
      setStatus("加载失败：" + err.message);
    }
  }
}

function leaveModule() {
  if (!session) return;
  session.abort.abort();       // cancel in-flight requests
  session.coordinator.leave(); // release lock, wait queue and listeners
  session = null;              // invalidate all stale callbacks
}

els.saveBtn.addEventListener("click", saveDraft);
els.reloadBtn.addEventListener("click", () => {
  logLine("重新进入草稿协调模块");
  hideConflict();
  enterModule();
});
els.takeoverBtn.addEventListener("click", async () => {
  const s = session;
  if (!s) return;
  logLine("申请接管：确认旧页面已失去连接…");
  const result = await s.coordinator.requestTakeover();
  if (s !== session) return;
  if (result.ok) {
    logLine("接管成功，已获得编辑锁");
  } else {
    logLine("接管被拒绝：" + result.reason);
    showReadOnly("takeover-denied", result.holder, s.coordinator.isHolderStale());
  }
});
window.addEventListener("pagehide", leaveModule);

enterModule();
