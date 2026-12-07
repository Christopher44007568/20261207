"use strict";

const state = {
  preview: null,
  generation: 0,
  selectionSeq: 0,
  stale: false,
  terminal: false,
  busy: false,
  view: "preview",
};

const el = (id) => document.getElementById(id);

const KIND_LABELS = {
  document: "离线文档",
  thumbnail: "缩略图",
  log: "日志",
  draft: "草稿",
};

const COST_LABELS = {
  high: "高重建成本",
  medium: "中重建成本",
  low: "低重建成本",
};

const STATUS_LABELS = {
  eligible: "可清理",
  selected: "已选择",
  in_use: "使用中，不可清理",
  shared_kept: "共享中，整项保留",
  shared_copy: "共享对象，仅清理空闲副本",
  succeeded: "清理成功",
  rolled_back: "失败已回滚",
  stale: "预览已失效",
  imported: "旧数据已重建",
};

const LEGACY_SAMPLE = {
  schemaVersion: 1,
  previewId: "pv-legacy-ui-sample",
  generatedAt: "2026-12-01T00:00:00Z",
  items: [
    { id: "legacy-doc", type: "document", bytes: 5200000, offlineFeature: "离线阅读：旧版产品手册.pdf" },
    { id: "legacy-thumb-free", type: "thumbnail", bytes: 128000, sharedRefs: ["gallery", "doc-list"], offlineFeature: "离线缩略图" },
    { id: "legacy-thumb-used", type: "thumbnail", bytes: 96000, sharedRefs: ["gallery"], activeRefs: ["gallery-open"], offlineFeature: "离线相册缩略图" },
    { id: "legacy-log", type: "log", bytes: 640000, offlineFeature: "离线同步日志" },
    { id: "legacy-draft", type: "draft", bytes: 88000, activeRefs: ["composer"], offlineFeature: "未发送邮件草稿" },
  ],
  checked: ["legacy-doc", "legacy-thumb-free", "legacy-thumb-used", "legacy-log", "legacy-draft"],
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  let envelope = null;
  const text = await response.text();
  if (text) {
    try { envelope = JSON.parse(text); } catch { envelope = { raw: text }; }
  }
  return { status: response.status, envelope };
}

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (value === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function setBanner(kind, text) {
  const banner = el("session-banner");
  if (!text) {
    banner.className = "banner hidden";
    banner.textContent = "";
    return;
  }
  banner.className = `banner ${kind}`;
  banner.textContent = text;
}

function showResult(kind, text) {
  const box = el("execute-result");
  box.innerHTML = `<div class="result-box ${kind}">${escapeHTML(text)}</div>`;
}

function updateApiJson(data) {
  el("api-json").textContent = JSON.stringify(data, null, 2);
}

function renderCategories(preview) {
  const wrap = el("categories");
  wrap.innerHTML = preview.categories.map((category) => {
    const impacts = category.offlineImpact.length
      ? category.offlineImpact.map(escapeHTML).join("、")
      : "无";
    return `
      <article class="category-card">
        <span class="cost cost-${escapeHTML(category.rebuildCost)}">${COST_LABELS[category.rebuildCost] || escapeHTML(category.rebuildCost)}</span>
        <div class="title">${KIND_LABELS[category.kind] || escapeHTML(category.kind)}</div>
        <div class="size">${formatBytes(category.sizeBytes)}</div>
        <div class="meta">${category.count} 个对象 · 分类成本 ${escapeHTML(category.rebuildCost)}</div>
        <div class="meta">离线影响：${impacts}</div>
      </article>`;
  }).join("");
}

function copyListHTML(entry) {
  if (!entry.copies || entry.copies.length === 0) return "";
  const copies = entry.copies.map((copy) => {
    const used = copy.status === "in_use" || (copy.usedBy || []).length > 0;
    return `<li>${escapeHTML(copy.id)} · ${formatBytes(copy.sizeBytes)} · ${used ? "使用中，保留" : "无人使用，可清除"}</li>`;
  }).join("");
  return `<ul class="copy-list">${copies}</ul>`;
}

function renderEntries(preview) {
  const list = el("entries");
  const disabled = state.stale || state.terminal;
  list.innerHTML = preview.entries.map((entry) => {
    const blocked = entry.status === "in_use" || entry.status === "shared_kept";
    const checked = entry.status === "selected";
    return `
      <li class="entry-item ${checked ? "selected" : ""} ${blocked ? "disabled" : ""}">
        <input type="checkbox" data-id="${escapeHTML(entry.id)}"
          ${checked ? "checked" : ""} ${blocked || disabled ? "disabled" : ""}
          aria-label="选择 ${escapeHTML(entry.id)}">
        <div class="info">
          <div class="title">${escapeHTML(entry.id)}
            <span class="badge badge-${escapeHTML(entry.status)}">${STATUS_LABELS[entry.status] || escapeHTML(entry.status)}</span>
          </div>
          <div class="sub">${KIND_LABELS[entry.kind] || escapeHTML(entry.kind)} · ${formatBytes(entry.sizeBytes)} · ${COST_LABELS[entry.rebuildCost] || escapeHTML(entry.rebuildCost)}</div>
          <div class="sub">离线功能：${escapeHTML(entry.offlineFeature || "无")}</div>
          ${copyListHTML(entry)}
        </div>
      </li>`;
  }).join("");

  list.querySelectorAll('input[type="checkbox"]').forEach((checkbox) => {
    checkbox.addEventListener("change", syncSelectionFromDom);
  });

  const selectable = preview.entries.filter((entry) =>
    entry.status !== "in_use" && entry.status !== "shared_kept");
  const checkedCount = list.querySelectorAll('input[type="checkbox"]:checked').length;
  el("check-all").checked = selectable.length > 0 && checkedCount === selectable.length;
  el("check-all").disabled = disabled || selectable.length === 0;
}

function renderSummary(preview) {
  const summary = preview.selectionSummary || {
    selectedCount: 0,
    reclaimableBytes: 0,
    affectedFeatures: [],
    blockedIds: [],
  };
  const wrap = el("summary");
  if (summary.selectedCount === 0) {
    wrap.innerHTML = `<p class="placeholder">勾选清理项后在此展示空间收益与受影响的离线功能。</p>`;
  } else {
    const features = (summary.affectedFeatures || [])
      .map((feature) => `<li>${escapeHTML(feature)}</li>`).join("");
    const blocked = (summary.blockedIds || []).length
      ? `<p class="error">已阻止进入清理清单：${summary.blockedIds.map(escapeHTML).join("、")}</p>`
      : "";
    const copies = (summary.removableCopyIds || []).length
      ? `<p class="hint">仅清除无人使用的副本：${summary.removableCopyIds.map(escapeHTML).join("、")}</p>`
      : "";
    wrap.innerHTML = `
      <div class="row"><span>可回收空间</span><span class="reclaim">${formatBytes(summary.reclaimableBytes)}</span></div>
      <div class="row"><span>勾选对象数</span><span>${summary.selectedCount}</span></div>
      <p class="hint">受影响的离线功能：</p>
      <ul>${features || "<li>无</li>"}</ul>
      ${copies}${blocked}`;
  }
  el("btn-execute").disabled =
    summary.selectedCount === 0 || state.stale || state.terminal || state.busy;
  el("btn-cancel-selection").disabled = state.stale || state.terminal || summary.selectedCount === 0;
}

function render() {
  if (!state.preview) return;
  renderCategories(state.preview);
  renderEntries(state.preview);
  renderSummary(state.preview);
  el("session-id").textContent =
    `${state.preview.previewId} · ${state.preview.status} · schema ${state.preview.schemaVersion}`;
  updateApiJson(state.preview);
}

function markStaleFromResponse(envelope) {
  state.stale = true;
  state.terminal = false;
  if (state.preview) state.preview.status = "stale";
  render();
  const message = envelope?.error?.message || "预览已离开，后续响应不再生效";
  setBanner("warn", message);
  showResult("error", "该预览会话已失效。请重新扫描生成新的清理预览。");
}

async function scanPreview() {
  const generation = ++state.generation;
  state.selectionSeq += 1;
  state.stale = false;
  state.terminal = false;
  el("btn-scan").disabled = true;
  setBanner("info", "正在扫描缓存索引，并按重建成本生成预览…");
  try {
    const { status, envelope } = await api("/api/previews", { method: "POST" });
    if (generation !== state.generation || state.view !== "preview") return;
    if (status !== 201 || !envelope?.ok) {
      setBanner("error", envelope?.error?.message || `扫描失败（HTTP ${status}）`);
      return;
    }
    state.preview = envelope.data;
    render();
    setBanner("success", `预览已生成：${state.preview.entries.length} 个对象、${state.preview.categories.length} 个分类。勾选后先核对收益与影响。`);
  } catch (error) {
    if (generation === state.generation && state.view === "preview") {
      setBanner("error", `无法连接 Go 数据服务：${error.message}`);
    }
  } finally {
    el("btn-scan").disabled = false;
  }
}

function selectedIDsFromDom() {
  return Array.from(el("entries").querySelectorAll('input[type="checkbox"]:checked'))
    .map((checkbox) => checkbox.dataset.id);
}

async function syncSelectionFromDom() {
  if (!state.preview || state.stale || state.terminal) return;
  const selection = selectedIDsFromDom();
  const sequence = ++state.selectionSeq;
  const generation = state.generation;
  try {
    const { status, envelope } = await api(
      `/api/previews/${encodeURIComponent(state.preview.previewId)}/selection`,
      { method: "PUT", body: JSON.stringify({ selection }) },
    );
    if (sequence !== state.selectionSeq || generation !== state.generation || state.view !== "preview") return;
    if (status === 410 || envelope?.error?.code === "stale_preview") {
      markStaleFromResponse(envelope);
      return;
    }
    if (!envelope?.ok) {
      setBanner("error", envelope?.error?.message || "勾选更新失败");
      return;
    }
    state.preview = envelope.data;
    render();
    const summary = state.preview.selectionSummary;
    setBanner("info", `已勾选 ${summary.selectedCount} 项，预计回收 ${formatBytes(summary.reclaimableBytes)}；阻断 ${summary.blockedIds.length} 项。`);
  } catch (error) {
    if (sequence === state.selectionSeq && generation === state.generation) {
      setBanner("error", `勾选汇总请求失败：${error.message}`);
    }
  }
}

async function leavePreview() {
  state.generation += 1;
  state.selectionSeq += 1;
  const previewID = state.preview?.previewId;
  state.stale = true;
  if (state.preview) state.preview.status = "stale";
  render();
  setBanner("warn", "页面已离开缓存清理预览；在途或迟到响应不会写入当前界面。");
  if (previewID) {
    try {
      await api(`/api/previews/${encodeURIComponent(previewID)}/stale`, { method: "POST" });
    } catch {
      // 本地代次守卫已经阻止旧响应生效；后端失效请求失败不影响前端安全。
    }
  }
}

async function executeCleanup() {
  if (!state.preview || state.busy) return;
  const selection = state.preview.selection || [];
  if (selection.length === 0) return;
  const generation = state.generation;
  state.busy = true;
  renderSummary(state.preview);
  showResult("info", "正在创建索引快照并执行清理…");
  try {
    const { status, envelope } = await api(
      `/api/previews/${encodeURIComponent(state.preview.previewId)}/execute`,
      { method: "POST" },
    );
    if (generation !== state.generation || state.view !== "preview") return;
    if (status === 410 || envelope?.error?.code === "stale_preview") {
      markStaleFromResponse(envelope);
      return;
    }
    const report = envelope?.data;
    if (status === 200 && envelope?.ok && report?.status === "succeeded") {
      state.terminal = true;
      state.preview.status = "succeeded";
      render();
      showResult("success", [
        `清理成功，回收空间 ${formatBytes(report.reclaimedBytes)}。`,
        `已清除：${(report.removedIds || []).join("、") || "无"}。`,
        "缓存索引已提交，受影响离线功能可按重建成本恢复。",
      ].join("\n"));
      setBanner("success", "清理成功；空间收益已实际落盘到缓存索引。");
    } else if (report?.status === "rolled_back") {
      state.terminal = false;
      state.preview.status = "rolled_back";
      render();
      const failure = report.failure || {};
      showResult("error", [
        "执行失败，原缓存索引已恢复。",
        `失败对象：${failure.failedEntryId || "未知"}`,
        `原因：${failure.reason || "未知"}`,
        `索引恢复：${failure.indexRestored === false ? "否" : "是"}`,
        `保留对象：${(report.keptIds || []).join("、") || "无"}`,
      ].join("\n"));
      setBanner("error", "执行失败：原缓存未被部分清理，可处理故障后重试。");
    } else {
      showResult("error", envelope?.error?.message || `执行失败（HTTP ${status}）`);
      setBanner("error", envelope?.error?.message || "执行失败");
    }
  } catch (error) {
    if (generation === state.generation && state.view === "preview") {
      showResult("error", `执行请求失败：${error.message}`);
    }
  } finally {
    state.busy = false;
    if (state.view === "preview" && state.preview) renderSummary(state.preview);
  }
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.view === view);
  });
  document.querySelectorAll(".view").forEach((section) => {
    section.classList.toggle("active", section.id === `view-${view}`);
  });
  if (view === "preview") {
    if (!state.preview || state.stale) void scanPreview();
    else render();
  } else if (state.preview && !state.stale) {
    void leavePreview();
  }
}

function showImportResult(kind, text) {
  el("import-result").innerHTML = `<div class="result-box ${kind}">${escapeHTML(text)}</div>`;
}

async function importPreview() {
  let payload;
  try {
    payload = JSON.parse(el("import-json").value);
  } catch (error) {
    showImportResult("error", `JSON 解析失败：${error.message}`);
    return;
  }
  const button = el("btn-import");
  button.disabled = true;
  try {
    const { status, envelope } = await api("/api/imports", {
      method: "POST",
      body: JSON.stringify({ payload }),
    });
    if (status !== 201 || !envelope?.ok) {
      showImportResult("error", envelope?.error?.message || `导入失败（HTTP ${status}）`);
      return;
    }
    const preview = envelope.data;
    state.preview = preview;
    state.stale = false;
    state.terminal = false;
    render();
    const blocked = preview.selectionSummary.blockedIds || [];
    showImportResult("success", [
      `导入完成：状态 ${preview.status}，schema ${preview.schemaVersion}。`,
      `条目 ${preview.entries.length}，勾选 ${preview.selectionSummary.selectedCount}，`,
      `可回收 ${formatBytes(preview.selectionSummary.reclaimableBytes)}。`,
      blocked.length ? `按真实规则阻断：${blocked.join("、")}` : "没有阻断项。",
      "切换到“清理预览”可查看与实时扫描一致的状态。",
    ].join("\n"));
  } catch (error) {
    showImportResult("error", `导入请求失败：${error.message}`);
  } finally {
    button.disabled = false;
  }
}

function bindEvents() {
  el("btn-scan").addEventListener("click", scanPreview);
  el("btn-leave").addEventListener("click", leavePreview);
  el("btn-execute").addEventListener("click", executeCleanup);
  el("btn-cancel-selection").addEventListener("click", () => {
    document.querySelectorAll('#entries input[type="checkbox"]:not(:disabled)')
      .forEach((checkbox) => { checkbox.checked = false; });
    void syncSelectionFromDom();
  });
  el("check-all").addEventListener("change", (event) => {
    document.querySelectorAll('#entries input[type="checkbox"]:not(:disabled)')
      .forEach((checkbox) => { checkbox.checked = event.target.checked; });
    void syncSelectionFromDom();
  });
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => switchView(tab.dataset.view));
  });
  el("btn-import-sample").addEventListener("click", () => {
    el("import-json").value = JSON.stringify(LEGACY_SAMPLE, null, 2);
    el("import-result").textContent = "";
  });
  el("btn-import").addEventListener("click", importPreview);
  window.addEventListener("pagehide", () => {
    if (state.preview && !state.stale) {
      const blob = new Blob([], { type: "application/json" });
      navigator.sendBeacon?.(`/api/previews/${encodeURIComponent(state.preview.previewId)}/stale`, blob);
    }
  });
}

bindEvents();
void scanPreview();
