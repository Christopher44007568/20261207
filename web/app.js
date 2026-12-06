/* 审批单屏幕/打印双模式预览。
 * - 两种模式共用同一内容版本；切到打印模式时重新计算分页。
 * - 缺失必填字段两种模式均突出；签名区避分页，跨页时突出提示。
 * - 退出打印模式恢复原滚动位置。
 * - 草稿按记录隔离；接口失败自动重试；预览结果按版本区分。
 */
"use strict";

const state = {
  mode: "screen",          // "screen" | "print"
  records: [],
  recordId: null,
  content: null,           // 当前内容（含 version）
  previewResult: null,     // 打印预览结果（按版本区分）
  savedScrollY: 0,         // 进入打印前保存的滚动位置
  rolledBackTo: null,
};

const $ = (sel) => document.querySelector(sel);

function setStatus(msg) {
  $("#status").textContent = msg;
}

/* ---------- API 层：失败重试（指数退避） ---------- */

async function fetchWithRetry(url, options = {}, maxAttempts = 3) {
  const failTimes = Number($("#fail-times").value) || 0;
  const headers = Object.assign(
    { "Content-Type": "application/json" },
    failTimes > 0 ? { "X-Stub-Fail": String(failTimes) } : {},
    options.headers || {}
  );
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const resp = await fetch(url, Object.assign({}, options, { headers }));
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.json();
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        setStatus(`请求失败，第 ${attempt} 次重试…`);
        await new Promise((r) => setTimeout(r, 300 * 2 ** (attempt - 1)));
      }
    }
  }
  throw lastErr;
}

const api = {
  records: () => fetchWithRetry("/api/records"),
  content: (id) => fetchWithRetry(`/api/records/${id}/content`),
  printPreview: (id, version) =>
    fetchWithRetry("/api/print-preview", {
      method: "POST",
      body: JSON.stringify({ recordId: id, version }),
    }),
  getDraft: (id) => fetchWithRetry(`/api/records/${id}/draft`),
  putDraft: (id, draft) =>
    fetchWithRetry(`/api/records/${id}/draft`, {
      method: "PUT",
      body: JSON.stringify(draft),
    }),
  checkpoints: () => fetchWithRetry("/api/module/checkpoints"),
  rollback: (checkpointId) =>
    fetchWithRetry("/api/module/rollback", {
      method: "POST",
      body: JSON.stringify({ checkpointId }),
    }),
};

/* ---------- 渲染：两种模式共用的审批内容 DOM ---------- */

function buildContentDOM(content) {
  const frag = document.createDocumentFragment();

  const title = document.createElement("h2");
  title.textContent = content.title;
  frag.appendChild(title);

  const grid = document.createElement("div");
  grid.className = "field-grid";
  for (const f of content.fields) {
    const div = document.createElement("div");
    const missing = f.required && !f.value;
    div.className = "field" + (missing ? " missing" : "");
    div.dataset.key = f.key;
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = f.label + (f.required ? " *" : "");
    const value = document.createElement("span");
    value.className = "value";
    value.textContent = f.value;
    div.append(label, value);
    grid.appendChild(div);
  }
  frag.appendChild(grid);

  const table = document.createElement("table");
  table.className = "detail";
  const thead = document.createElement("thead");
  thead.innerHTML = "<tr><th>项目</th><th>规格</th><th>数量</th><th>金额</th></tr>";
  const tbody = document.createElement("tbody");
  for (const row of content.rows) {
    const tr = document.createElement("tr");
    for (const cell of [row.item, row.spec, row.qty, row.amount.toFixed(2)]) {
      const td = document.createElement("td");
      td.textContent = cell;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.append(thead, tbody);
  frag.appendChild(table);

  const sig = document.createElement("section");
  sig.className = "signature-section";
  sig.innerHTML = "<h3>签名区</h3>";
  const row = document.createElement("div");
  row.className = "signature-row";
  for (const s of content.signatures) {
    const item = document.createElement("div");
    item.className = "signature-item" + (s.signed ? "" : " unsigned");
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = s.signed ? `${s.name} ${s.date}` : "（待签）";
    const role = document.createElement("div");
    role.textContent = s.role;
    item.append(who, role);
    row.appendChild(item);
  }
  sig.appendChild(row);
  frag.appendChild(sig);

  return frag;
}

function missingFields(content) {
  return content.fields.filter((f) => f.required && !f.value);
}

function updateMissingBanner() {
  const missing = missingFields(state.content);
  const banner = $("#missing-banner");
  if (missing.length === 0) {
    banner.classList.add("hidden");
    return;
  }
  banner.textContent =
    "缺失必填字段：" + missing.map((f) => f.label).join("、") + "（屏幕与打印模式均已标出）";
  banner.classList.remove("hidden");
}

/* ---------- 分页引擎：切到打印模式时重新计算 ---------- */

const PAGE_HEIGHT = 1123;   // 与 --page-height 一致
const PAGE_PADDING = 48;    // 与 --page-padding 一致
const USABLE_HEIGHT = PAGE_HEIGHT - PAGE_PADDING * 2;

// 在隐藏测量容器中渲染内容，按块测量高度后交给分页核心切分。
function paginate(content) {
  const measure = document.createElement("div");
  measure.className = "sheet";
  measure.style.cssText = "position:absolute;left:-9999px;top:0;visibility:hidden;";
  measure.appendChild(buildContentDOM(content));
  document.body.appendChild(measure);

  const blocks = [];
  const [titleEl, gridEl, tableEl, sigEl] = measure.children;
  blocks.push({ type: "node", node: titleEl, height: titleEl.offsetHeight });
  blocks.push({ type: "node", node: gridEl, height: gridEl.offsetHeight });
  const theadEl = tableEl.querySelector("thead");
  blocks.push({
    type: "table",
    thead: theadEl,
    headHeight: theadEl.offsetHeight,
    rows: Array.from(tableEl.querySelectorAll("tbody tr")).map((tr) => ({
      node: tr,
      height: tr.offsetHeight,
    })),
  });
  blocks.push({ type: "signature", node: sigEl, height: sigEl.offsetHeight });

  const pages = Pagination.computePages(blocks, USABLE_HEIGHT);
  measure.remove();
  return { pages, thead: theadEl };
}

function renderPrintView(content) {
  const root = $("#print-view");
  root.innerHTML = "";
  const { pages, thead } = paginate(content);
  let signatureCrosses = false;

  pages.forEach((pageBlocks, idx) => {
    const sheet = document.createElement("div");
    sheet.className = "sheet";
    for (const block of pageBlocks) {
      if (block.type === "table-part") {
        const table = document.createElement("table");
        table.className = "detail";
        table.appendChild(thead.cloneNode(true)); // 重复表头
        const tbody = document.createElement("tbody");
        for (const row of block.rows) tbody.appendChild(row.node.cloneNode(true));
        table.appendChild(tbody);
        sheet.appendChild(table);
      } else if (block.type === "signature") {
        const sig = block.node.cloneNode(true);
        if (block.crossesPage) {
          sig.classList.add("cross-page");
          signatureCrosses = true;
        }
        sheet.appendChild(sig);
      } else {
        sheet.appendChild(block.node.cloneNode(true));
      }
    }
    const num = document.createElement("div");
    num.className = "page-number";
    num.textContent = `第 ${idx + 1} / ${pages.length} 页`;
    sheet.appendChild(num);
    root.appendChild(sheet);
  });

  $("#crosspage-banner").classList.toggle("hidden", !signatureCrosses);
  return { pageCount: pages.length, signatureCrosses };
}

/* ---------- 模式切换与滚动恢复 ---------- */

async function enterPrintMode() {
  state.savedScrollY = window.scrollY; // 记录原滚动位置
  const content = state.content;
  // 屏幕与打印共用同一内容版本；预览结果按版本区分。
  const result = await api.printPreview(content.recordId, content.version);
  state.previewResult = result;
  const { pageCount } = renderPrintView(content);
  $("#screen-view").classList.add("hidden");
  $("#print-view").classList.remove("hidden");
  $("#btn-print").classList.remove("hidden");
  $("#btn-mode").textContent = "退出打印预览";
  state.mode = "print";
  window.scrollTo(0, 0);
  setStatus(
    `打印预览 v${result.version}（结果 #${result.resultVersion}）：共 ${pageCount} 页，已重新计算分页`
  );
}

function exitPrintMode() {
  $("#print-view").classList.add("hidden");
  $("#screen-view").classList.remove("hidden");
  $("#btn-print").classList.add("hidden");
  $("#btn-mode").textContent = "切换到打印预览";
  $("#crosspage-banner").classList.add("hidden");
  state.mode = "screen";
  window.scrollTo(0, state.savedScrollY); // 恢复原滚动位置
  setStatus("已退出打印预览，滚动位置已恢复");
}

/* ---------- 草稿：按记录隔离，重新进入只恢复对应对象 ---------- */

async function loadDraft() {
  const { draft } = await api.getDraft(state.recordId);
  $("#draft-remark").value = draft ? draft.remark : "";
  $("#draft-status").textContent = draft
    ? `已恢复 ${state.recordId} 的草稿（v${draft.version}）`
    : "";
}

async function saveDraft() {
  const draft = {
    version: state.content.version,
    edits: {},
    remark: $("#draft-remark").value,
  };
  await api.putDraft(state.recordId, draft);
  $("#draft-status").textContent = `草稿已保存到 ${state.recordId}`;
}

/* ---------- 检查点回退：历史只读，当前操作继续 ---------- */

async function refreshCheckpoints() {
  const data = await api.checkpoints();
  state.rolledBackTo = data.rolledBackTo || null;
  const sel = $("#checkpoint-select");
  sel.innerHTML = "";
  for (const cp of data.checkpoints) {
    const opt = document.createElement("option");
    opt.value = cp.id;
    const isRolledBackBase = cp.id === state.rolledBackTo;
    opt.textContent = `${cp.id} · ${cp.note}${isRolledBackBase ? "（回退基点）" : ""}`;
    sel.appendChild(opt);
  }
  $("#rollback-banner").classList.toggle("hidden", !state.rolledBackTo);
}

async function rollback() {
  const checkpointId = $("#checkpoint-select").value;
  const resp = await api.rollback(checkpointId);
  state.rolledBackTo = resp.rolledBackTo;
  await refreshCheckpoints();
  setStatus(resp.message);
}

/* ---------- 记录切换与初始化 ---------- */

async function loadRecord(recordId) {
  state.recordId = recordId;
  state.content = await api.content(recordId);
  $("#version-badge").textContent = `内容 v${state.content.version}`;
  const screen = $("#screen-view");
  screen.innerHTML = "";
  const sheet = document.createElement("div");
  sheet.className = "sheet";
  sheet.appendChild(buildContentDOM(state.content));
  screen.appendChild(sheet);
  updateMissingBanner();
  if (state.mode === "print") exitPrintMode();
  await loadDraft(); // 批量处理：只恢复当前记录的草稿
  setStatus(`已加载 ${recordId}`);
}

async function init() {
  const { records } = await api.records();
  state.records = records;
  const sel = $("#record-select");
  for (const r of records) {
    const opt = document.createElement("option");
    opt.value = r.id;
    opt.textContent = `${r.id} · ${r.title}（v${r.version}）${r.hasDraft ? " · 有草稿" : ""}`;
    sel.appendChild(opt);
  }
  sel.addEventListener("change", () => loadRecord(sel.value));
  $("#btn-mode").addEventListener("click", () =>
    state.mode === "screen" ? enterPrintMode().catch((e) => setStatus("预览失败：" + e.message)) : exitPrintMode()
  );
  $("#btn-print").addEventListener("click", () => window.print());
  $("#btn-save-draft").addEventListener("click", () =>
    saveDraft().catch((e) => setStatus("草稿保存失败：" + e.message))
  );
  $("#btn-rollback").addEventListener("click", () =>
    rollback().catch((e) => setStatus("回退失败：" + e.message))
  );
  await refreshCheckpoints();
  if (records.length) await loadRecord(records[0].id);
}

init().catch((e) => setStatus("初始化失败：" + e.message));
