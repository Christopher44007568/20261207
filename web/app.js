"use strict";

const ROLES = ["heading", "body", "caption"];

const state = {
  experimentId: "exp-demo",
  config: null,
  revision: 0,
  viewportPx: 360,
  zoom200: false,
  scrollFraction: 0,
  records: [],
};

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const version = res.headers.get("X-FluidLab-API-Version");
  if (version) {
    document.getElementById("api-version").textContent = version;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error?.message || `HTTP ${res.status}`);
  err.status = res.status;
  err.code = body.error?.code;
  err.details = body.error?.details;
  throw err;
  }
  return body.data;
}

function fluidRem(scale, vpRem, vpMin, vpMax) {
  if (vpRem <= vpMin) return scale.minRem;
  if (vpRem >= vpMax) return scale.maxRem;
  const t = (vpRem - vpMin) / (vpMax - vpMin);
  return scale.minRem + t * (scale.maxRem - scale.minRem);
}

function readForm() {
  const num = (id) => {
    const el = document.getElementById(id);
    const value = parseFloat(el.value);
    return Number.isFinite(value) ? value : NaN;
  };
  const scaleOf = (role) => {
    const fields = document.querySelectorAll(`.role-controls[data-role="${role}"] input`);
    return {
      minRem: parseFloat(fields[0].value),
      maxRem: parseFloat(fields[1].value),
    };
  };
  return {
    experimentId: state.experimentId,
    vpMinRem: num("vp-min"),
    vpMaxRem: num("vp-max"),
    maxContentRem: num("max-content"),
    heading: scaleOf("heading"),
    body: scaleOf("body"),
    caption: scaleOf("caption"),
    baseRevision: state.revision,
  };
}

function writeForm(cfg) {
  document.getElementById("vp-min").value = cfg.vpMinRem;
  document.getElementById("vp-max").value = cfg.vpMaxRem;
  document.getElementById("max-content").value = cfg.maxContentRem;
  ROLES.forEach((role) => {
    const fields = document.querySelectorAll(`.role-controls[data-role="${role}"] input`);
    fields[0].value = cfg[role].minRem;
    fields[1].value = cfg[role].maxRem;
  });
}

function captureScrollPosition() {
  const frame = document.getElementById("viewport-frame");
  const max = frame.scrollHeight - frame.clientHeight;
  state.scrollFraction = max > 0 ? frame.scrollTop / max : 0;
}

function restoreScrollPosition() {
  const frame = document.getElementById("viewport-frame");
  const max = frame.scrollHeight - frame.clientHeight;
  frame.scrollTop = state.scrollFraction * max;
}

function applyPreview() {
  const cfg = state.config;
  if (!cfg) return;
  const root = document.documentElement.style;
  root.setProperty("--vp-min", `${cfg.vpMinRem}rem`);
  root.setProperty("--vp-max", `${cfg.vpMaxRem}rem`);
  root.setProperty("--measure", `${cfg.maxContentRem}rem`);
  root.setProperty("--h-min", `${cfg.heading.minRem}rem`);
  root.setProperty("--h-max", `${cfg.heading.maxRem}rem`);
  root.setProperty("--b-min", `${cfg.body.minRem}rem`);
  root.setProperty("--b-max", `${cfg.body.maxRem}rem`);
  root.setProperty("--c-min", `${cfg.caption.minRem}rem`);
  root.setProperty("--c-max", `${cfg.caption.maxRem}rem`);
  root.setProperty("--font-scale", state.zoom200 ? "2" : "1");

  const frame = document.getElementById("viewport-frame");
  frame.style.maxWidth = `${state.viewportPx}px`;

  document.querySelectorAll(".viewport-switch button").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.vp) === state.viewportPx);
  });

  requestAnimationFrame(() => {
    measureDocument();
    restoreScrollPosition();
  });
}

function measureDocument() {
  const cfg = state.config;
  const frame = document.getElementById("viewport-frame");
  const doc = document.getElementById("sample-doc");
  const vpRem = state.viewportPx / 16;
  const zoom = state.zoom200 ? 2 : 1;
  const readout = document.getElementById("measure-readout");
  readout.innerHTML = "";

  let anyOverflow = false;
  const contentPx = Math.min(
    frame.clientWidth - 32,
    cfg.maxContentRem * 16
  );

  ROLES.forEach((role) => {
    const el = doc.querySelector(`.role-${role}`);
    const fsPx = parseFloat(getComputedStyle(el).fontSize);
    const cpl = contentPx / (fsPx * 0.5);
    const overflow = el.scrollWidth > el.clientWidth + 1;
    if (overflow) anyOverflow = true;

    const expected = fluidRem(cfg[role], vpRem, cfg.vpMinRem, cfg.vpMaxRem) * zoom;
    const item = document.createElement("div");
    item.className = overflow ? "bad" : "";
    item.textContent =
      `${role} · ${fsPx.toFixed(1)}px · CPL ${cpl.toFixed(1)} · ` +
      `流体 ${expected.toFixed(2)}rem` + (overflow ? " · 溢出!" : "");
    readout.appendChild(item);
  });

  doc.classList.toggle("overflowing", anyOverflow);
}

function markInvalidFields(violations) {
  document.querySelectorAll("input.invalid").forEach((el) => el.classList.remove("invalid"));
  const list = document.getElementById("violation-list");
  list.innerHTML = "";

  if (!violations || violations.length === 0) {
    const ok = document.createElement("li");
    ok.className = "ok";
    ok.textContent = "所有尺度合法，200% 缩放下无溢出且行宽可读。";
    list.appendChild(ok);
    return;
  }

  violations.forEach((v) => {
    const li = document.createElement("li");
    li.textContent = `${v.code} · ${v.path || "—"} · ${v.message}`;
    list.appendChild(li);

    const roleMatch = /^(heading|body|caption)\.(minRem|maxRem)$/.exec(v.path || "");
    if (roleMatch) {
      const [, role, field] = roleMatch;
      const index = field === "minRem" ? 0 : 1;
      const input = document
        .querySelectorAll(`.role-controls[data-role="${role}"] input`)[index];
      if (input) input.classList.add("invalid");
    }
    const globalMap = {
      vpMinRem: "vp-min",
      vpMaxRem: "vp-max",
      maxContentRem: "max-content",
    };
    if (globalMap[v.path]) {
      document.getElementById(globalMap[v.path]).classList.add("invalid");
    }
  });
}

function setStatus(message, kind) {
  const el = document.getElementById("save-status");
  el.textContent = message;
  el.className = `save-status ${kind || ""}`;
}

async function loadExperiment() {
  captureScrollPosition();
  const data = await api(`/api/experiments/${encodeURIComponent(state.experimentId)}`);
  state.config = data.config;
  state.revision = data.revision;
  writeForm(state.config);
  markInvalidFields([]);
  applyPreview();
  setStatus(`已加载，修订版本 revision=${data.revision}`, "ok");
}

async function saveConfig() {
  const cfg = readForm();
  try {
    const data = await api(`/api/experiments/${encodeURIComponent(state.experimentId)}`, {
      method: "PUT",
      body: JSON.stringify(cfg),
    });
    state.config = data.config;
    state.revision = data.revision;
    markInvalidFields([]);
    applyPreview();
    setStatus(`保存成功，revision=${data.revision}`, "ok");
  } catch (err) {
    if (err.status === 422) {
      markInvalidFields(err.details);
      setStatus("保存被阻止：存在非法尺度或 200% 缩放溢出。", "error");
    } else if (err.status === 409) {
      setStatus("保存被阻止：配置已被其他入口修改，请刷新后重试。", "error");
    } else {
      setStatus(`保存失败：${err.message}`, "error");
    }
  }
}

async function resetConfig() {
  const data = await api(`/api/experiments/${encodeURIComponent(state.experimentId)}`, {
    method: "DELETE",
  });
  state.config = data.config;
  state.revision = data.revision;
  writeForm(state.config);
  markInvalidFields([]);
  applyPreview();
  setStatus("已恢复默认（仅清除本实验配置，其他实验不受影响）。", "ok");
}

async function loadStage() {
  const [recordData, conflictData] = await Promise.all([
    api("/api/stage/records"),
    api("/api/stage/conflicts"),
  ]);
  state.records = recordData.records;
  renderRecords(state.records);
  renderConflicts(conflictData.conflicts);
}

function renderRecords(records) {
  const list = document.getElementById("record-list");
  list.innerHTML = "";
  if (records.length === 0) {
    list.innerHTML = "<li>暂无记录。</li>";
    return;
  }
  records.forEach((rec) => {
    const li = document.createElement("li");
    const header = document.createElement("div");
    header.innerHTML =
      `<strong>${rec.id}</strong>` +
      `<span class="badge ${rec.status}">${rec.status}</span>` +
      (rec.conflicted ? '<span class="badge conflict">冲突</span>' : "") +
      (rec.source.removed ? '<span class="badge conflict">来源已移除</span>' : "");
    li.appendChild(header);

    const detail = document.createElement("div");
    detail.textContent = `来源 ${rec.source.id} · 最近入口 ${rec.lastEntry}`;
    li.appendChild(detail);

    const actions = document.createElement("div");
    actions.className = "record-actions";

    const removeBtn = document.createElement("button");
    removeBtn.className = "danger";
    removeBtn.textContent = "移除来源";
    removeBtn.disabled = rec.source.removed;
    removeBtn.onclick = () => removeSource(rec.id);

    const panelBtn = makeModifyButton(rec, "panel", "面板入口修改");
    const apiBtn = makeModifyButton(rec, "api", "API 入口修改");
    const endBtn = document.createElement("button");
    endBtn.className = "danger";
    endBtn.textContent = "结束环节";
    endBtn.disabled = rec.status === "ended";
    endBtn.onclick = () => endRecord(rec.id);

    actions.append(removeBtn, panelBtn, apiBtn, endBtn);
    li.appendChild(actions);
    list.appendChild(li);
  });
}

function makeModifyButton(rec, entry, label) {
  const btn = document.createElement("button");
  btn.textContent = label;
  btn.disabled = rec.status === "ended";
  btn.onclick = () => modifyRecord(rec.id, entry);
  return btn;
}

async function createRecord() {
  await api("/api/stage/records", {
    method: "POST",
    body: JSON.stringify({ stageId: "fluid-type", sourceId: `src-${Date.now()}`, entry: "panel" }),
  });
  await loadStage();
}

async function removeSource(id) {
  await api(`/api/stage/records/${id}/remove-source`, { method: "POST" });
  await loadStage();
}

async function modifyRecord(id, entry) {
  try {
    await api(`/api/stage/records/${id}/modify`, {
      method: "POST",
      body: JSON.stringify({ entry, payload: { editedAt: new Date().toISOString() } }),
    });
  } catch (err) {
    setStatus(`环节写入被拒绝：${err.message}`, "error");
  }
  await loadStage();
}

async function endRecord(id) {
  await api(`/api/stage/records/${id}/end`, { method: "POST" });
  await loadStage();
}

function renderConflicts(conflicts) {
  const list = document.getElementById("conflict-list");
  list.innerHTML = "";
  if (conflicts.length === 0) {
    list.innerHTML = "<li>暂无冲突依据。</li>";
    return;
  }
  conflicts.forEach((c) => {
    const li = document.createElement("li");
    li.textContent =
      `${c.id} · 记录 ${c.recordId} · ${c.reason} · 入口 ${c.entry} ` +
      `(原入口 ${c.previousEntry}) · ${c.recordedAt}`;
    list.appendChild(li);
  });
}

async function batchModifyAll() {
  const items = state.records.map((rec) => ({
    recordId: rec.id,
    entry: "import",
    payload: { batch: true, at: new Date().toISOString() },
  }));
  if (items.length === 0) {
    setStatus("没有可批量处理的记录。", "error");
    return;
  }
  const data = await api("/api/stage/batch", {
    method: "POST",
    body: JSON.stringify({ items }),
  });
  const skipped = data.results.filter((r) => !r.applied);
  if (skipped.length > 0) {
    setStatus(`批量处理：${skipped.length} 条已结束的请求被拒绝重写，其余已写入。`, "error");
  } else {
    setStatus("批量处理完成，全部记录写入成功。", "ok");
  }
  await loadStage();
}

function wireEvents() {
  document.getElementById("save-btn").addEventListener("click", saveConfig);
  document.getElementById("reset-btn").addEventListener("click", resetConfig);
  document.getElementById("zoom-200").addEventListener("change", (e) => {
    state.zoom200 = e.target.checked;
    applyPreview();
  });
  document.getElementById("experiment-select").addEventListener("change", async (e) => {
    state.experimentId = e.target.value;
    await loadExperiment();
  });
  document.querySelectorAll(".viewport-switch button").forEach((btn) => {
    btn.addEventListener("click", () => {
      captureScrollPosition();
      state.viewportPx = Number(btn.dataset.vp);
      applyPreview();
    });
  });
  document.querySelectorAll(".role-controls input, .global-range input").forEach((input) => {
    input.addEventListener("input", () => {
      state.config = readForm();
      applyPreview();
    });
  });
  document.getElementById("create-record").addEventListener("click", createRecord);
  document.getElementById("batch-btn").addEventListener("click", batchModifyAll);

  const frame = document.getElementById("viewport-frame");
  frame.addEventListener("scroll", () => {
    const max = frame.scrollHeight - frame.clientHeight;
    if (max > 0) state.scrollFraction = frame.scrollTop / max;
  }, { passive: true });
}

async function init() {
  wireEvents();
  await Promise.all([loadExperiment(), loadStage()]);
}

document.addEventListener("DOMContentLoaded", init);
