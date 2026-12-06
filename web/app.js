// 选区范围批注工具前端
const state = { version: null, versions: [], annotations: [], opLog: [], scenario: "default" };
const $ = (id) => document.getElementById(id);

function headers() {
  return { "Content-Type": "application/json", "X-Client-Id": $("clientId").value || "web-A" };
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: headers(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || res.statusText);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function refresh() {
  const s = await api("/api/state");
  Object.assign(state, s);
  render();
}

function baseVersion() { return state.version ? state.version.id : 0; }

// ---------- 渲染 ----------

function render() {
  $("versionBadge").textContent = "v" + baseVersion() + " · " + state.scenario;
  $("scenario").value = state.scenario;
  renderVersionSelect();
  renderDocument();
  renderAnnotations();
  renderOpLog();
}

function renderVersionSelect() {
  const sel = $("versionSelect");
  sel.innerHTML = "";
  for (const v of state.versions) {
    const opt = document.createElement("option");
    opt.value = v.id;
    opt.textContent = "v" + v.id + " (" + v.source + ")";
    sel.appendChild(opt);
  }
}

// 将批注范围转为每段落的高亮片段。
function paragraphHighlights() {
  const map = new Map(); // paraIdx -> [{start,end,anno}]
  for (const a of state.annotations) {
    for (const r of a.ranges || []) {
      for (let p = r.startPara; p <= r.endPara; p++) {
        const para = state.version.paragraphs[p];
        if (para === undefined) continue;
        const len = [...para].length;
        const start = p === r.startPara ? r.startOffset : 0;
        const end = p === r.endPara ? r.endOffset : len;
        if (end <= start) continue;
        if (!map.has(p)) map.set(p, []);
        map.get(p).push({ start, end, anno: a });
      }
    }
  }
  return map;
}

function renderDocument() {
  const doc = $("document");
  if (doc.contentEditable === "true") return; // 编辑中不重绘
  doc.innerHTML = "";
  const hlMap = paragraphHighlights();
  state.version.paragraphs.forEach((text, idx) => {
    const p = document.createElement("p");
    p.dataset.idx = idx;
    const marks = (hlMap.get(idx) || []).sort((x, y) => x.start - y.start);
    const chars = [...text];
    let pos = 0;
    for (const m of marks) {
      if (m.start > pos) p.appendChild(document.createTextNode(chars.slice(pos, m.start).join("")));
      const mark = document.createElement("mark");
      mark.className = "hl " + m.anno.status;
      mark.dataset.annoId = m.anno.id;
      mark.title = m.anno.comment + (m.anno.reason ? " [" + m.anno.reason + "]" : "");
      mark.textContent = chars.slice(Math.max(m.start, pos), m.end).join("");
      p.appendChild(mark);
      pos = m.end;
    }
    if (pos < chars.length) p.appendChild(document.createTextNode(chars.slice(pos).join("")));
    doc.appendChild(p);
  });
}

const REASON_TEXT = {
  range_split: "选区被拆分",
  range_merged: "选区被合并",
  content_deleted: "选区内容已删除",
  anchor_lost: "锚点丢失",
  stale_response: "旧响应已转入历史",
  rejected_by_user: "已被用户拒绝",
  copied_without_range: "复制的新批注，请重新圈选范围",
};

function annoCard(a, actions) {
  const div = document.createElement("div");
  div.className = "card " + a.status;
  const reason = a.reason ? `<div class="reason">失效/待确认原因：${REASON_TEXT[a.reason] || a.reason}</div>` : "";
  div.innerHTML = `<div><b>${a.id}</b> ${a.comment}</div>${reason}
    <div class="meta">状态 ${a.status}${a.confirmed ? " · 已确认" : ""} · v${a.versionId} · by ${a.createdBy}</div>`;
  for (const act of actions) {
    const btn = document.createElement("button");
    btn.textContent = act.label;
    btn.onclick = () => act.run(a);
    div.appendChild(btn);
  }
  return div;
}

function renderAnnotations() {
  const list = $("annoList"), pending = $("pendingList");
  list.innerHTML = ""; pending.innerHTML = "";
  for (const a of state.annotations) {
    if (a.status === "pending") {
      pending.appendChild(annoCard(a, [
        { label: "确认保留", run: (x) => confirmAnno(x, true) },
        { label: "拒绝", run: (x) => confirmAnno(x, false) },
      ]));
    } else {
      list.appendChild(annoCard(a, [
        { label: "复制批注", run: (x) => copyAnno(x) },
      ]));
    }
  }
}

function renderOpLog() {
  const log = $("opLog");
  log.innerHTML = "";
  for (const e of [...state.opLog].reverse().slice(0, 60)) {
    const div = document.createElement("div");
    div.className = "entry" + (e.ok ? "" : " err");
    div.textContent = `#${e.seq} [${e.clientId}@${e.scenario}] ${e.op} v${e.versionId}` +
      (e.annoId ? " " + e.annoId : "") + (e.position ? " @" + e.position : "") +
      (e.ok ? "" : " ✗ " + e.error) + (e.detail ? " · " + e.detail : "");
    log.appendChild(div);
  }
}

// ---------- 选区捕获 ----------

// 计算节点在段落内的字符偏移（按 rune 计）。
function offsetInParagraph(p, node, nodeOffset) {
  // 目标为元素节点时，nodeOffset 是子节点下标：统计其前所有文本。
  if (node.nodeType === Node.ELEMENT_NODE) {
    let total = 0;
    for (let i = 0; i < nodeOffset && i < node.childNodes.length; i++) {
      total += [...node.childNodes[i].textContent].length;
    }
    return node === p ? total : total + offsetInParagraph(p, node.parentNode, indexOf(node));
  }
  // 目标为文本节点：累加段落内它之前的所有文本。
  let offset = 0;
  let found = false;
  const walk = (el) => {
    for (const child of el.childNodes) {
      if (found) return;
      if (child === node) { offset += [...child.textContent.slice(0, nodeOffset)].length; found = true; return; }
      if (child.nodeType === Node.TEXT_NODE) offset += [...child.textContent].length;
      else walk(child);
    }
  };
  walk(p);
  return offset;
}

function indexOf(node) {
  let i = 0, s = node;
  while ((s = s.previousSibling)) i++;
  return i;
}

function locateSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const doc = $("document");
  if (!doc.contains(range.startContainer) || !doc.contains(range.endContainer)) return null;
  const paraOf = (n) => {
    let el = n.nodeType === Node.TEXT_NODE ? n.parentElement : n;
    while (el && el !== doc) { if (el.tagName === "P") return el; el = el.parentElement; }
    return null;
  };
  const sp = paraOf(range.startContainer), ep = paraOf(range.endContainer);
  if (!sp || !ep) return null;
  const startPara = +sp.dataset.idx, endPara = +ep.dataset.idx;
  const startOffset = offsetInParagraph(sp, range.startContainer, range.startOffset);
  const endOffset = offsetInParagraph(ep, range.endContainer, range.endOffset);
  if (endPara < startPara || (endPara === startPara && endOffset <= startOffset)) return null;
  return { startPara, startOffset, endPara, endOffset };
}

function buildAnchorPayload(loc) {
  const paras = state.version.paragraphs;
  const runes = paras.map((t) => [...t]);
  const frag = [];
  for (let i = loc.startPara; i <= loc.endPara; i++) {
    const lo = i === loc.startPara ? loc.startOffset : 0;
    const hi = i === loc.endPara ? loc.endOffset : runes[i].length;
    frag.push(runes[i].slice(lo, hi).join(""));
  }
  const take = (arr, from, n) => arr.slice(Math.max(0, from), Math.max(0, from) + n).join("");
  const sp = runes[loc.startPara], ep = runes[loc.endPara];
  return {
    anchor: {
      startPara: loc.startPara, startOffset: loc.startOffset,
      endPara: loc.endPara, endOffset: loc.endOffset,
      startPrefix: take(sp, loc.startOffset - 8, 8),
      startQuote: take(sp, loc.startOffset, 8),
      endQuote: take(ep, loc.endOffset - 8, 8),
      endSuffix: take(ep, loc.endOffset, 8),
    },
    text: frag.join("\n"),
    fragments: frag,
  };
}

let pendingLoc = null;

document.addEventListener("mouseup", () => {
  const tb = $("selToolbar");
  const loc = locateSelection();
  if (!loc || $("document").contentEditable === "true") { tb.classList.add("hidden"); return; }
  pendingLoc = loc;
  const r = window.getSelection().getRangeAt(0).getBoundingClientRect();
  const panel = $("docPanel").getBoundingClientRect();
  tb.style.left = Math.max(0, r.left - panel.left) + "px";
  tb.style.top = Math.max(0, r.bottom - panel.top + 6) + "px";
  tb.classList.remove("hidden");
});

// ---------- 操作 ----------

async function guard(p) {
  try { await p; await refresh(); }
  catch (e) {
    if (e.status === 409) { alert("并发冲突：你的操作基于旧版本，已转入历史。请刷新后重试。"); await refresh(); }
    else alert("操作失败：" + e.message);
  }
}

$("addAnnoBtn").onclick = () => guard((async () => {
  const comment = $("commentInput").value.trim();
  if (!comment || !pendingLoc) return;
  const payload = buildAnchorPayload(pendingLoc);
  await api("/api/annotations", { ...payload, comment, baseVersion: baseVersion() });
  $("commentInput").value = "";
  $("selToolbar").classList.add("hidden");
  window.getSelection().removeAllRanges();
})());

async function copyAnno(a) {
  await guard(api(`/api/annotations/${a.id}/copy`, { baseVersion: baseVersion() }));
}

async function confirmAnno(a, accept) {
  await guard(api(`/api/annotations/${a.id}/confirm`, { accept, baseVersion: baseVersion() }));
}

$("editBtn").onclick = () => {
  const doc = $("document");
  doc.contentEditable = "true";
  doc.querySelectorAll("mark").forEach((m) => m.replaceWith(document.createTextNode(m.textContent)));
  doc.normalize();
  $("editBtn").disabled = true;
  $("saveBtn").disabled = false;
};

$("saveBtn").onclick = () => guard((async () => {
  const doc = $("document");
  const paragraphs = [...doc.querySelectorAll("p")].map((p) => p.textContent);
  doc.contentEditable = "false";
  $("editBtn").disabled = false;
  $("saveBtn").disabled = true;
  await api("/api/versions", { paragraphs, baseVersion: baseVersion() });
})());

$("restoreBtn").onclick = () => guard((async () => {
  await api("/api/versions/restore", { versionId: +$("versionSelect").value, baseVersion: baseVersion() });
})());

$("scenario").onchange = () => guard((async () => {
  await api("/api/scenario", { name: $("scenario").value });
})());

// 轮询以模拟多客户端并发：其他标签页的修改会反映到本页。
setInterval(() => { refresh().catch(() => {}); }, 3000);
refresh().catch((e) => alert("初始化失败：" + e.message));
