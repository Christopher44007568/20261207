"use strict";

// ---------- 状态 ----------
const MAX_CONCURRENT = 2;
const tasks = new Map(); // id -> task
let seq = 0;
let runningCount = 0;

// 每个资源区域当前已应用结果的优先级：低优先级的迟到结果不得覆盖。
const regionState = {
  script: { appliedPriority: -1 },
  image: { appliedPriority: -1 },
  font: { appliedPriority: -1 },
};

const STAGE_LABEL = {
  queued: "排队中",
  loading: "请求中",
  paused: "已暂停",
  done: "已完成",
  failed: "失败",
};

// ---------- 调度 ----------
function pump() {
  while (runningCount < MAX_CONCURRENT) {
    const next = [...tasks.values()]
      .filter((t) => t.status === "queued")
      .sort((a, b) => b.priority - a.priority || a.seq - b.seq)[0];
    if (!next) break;
    start(next);
  }
  updateRunningInfo();
}

function start(task) {
  task.status = "loading";
  task.controller = new AbortController();
  runningCount++;
  updateTaskRow(task);

  const params = new URLSearchParams({
    kind: task.kind,
    name: task.name,
    latency: String(task.latency),
    fail: task.fail ? "1" : "0",
  });

  fetch("/api/load?" + params, { signal: task.controller.signal })
    .then(async (res) => {
      if (!res.ok) {
        let reason = "HTTP " + res.status;
        try {
          const body = await res.json();
          if (body.reason) reason = body.reason;
        } catch (_) { /* keep default reason */ }
        throw new Error(reason);
      }
      return res.blob();
    })
    .then((blob) => {
      finishRequest(task);
      task.status = "done";
      task.info = blob.size + " B";
      applyToRegion(task, blob);
      updateTaskRow(task);
      pump();
    })
    .catch((err) => {
      if (err.name === "AbortError") {
        // 暂停或取消：状态已由对应操作设置，这里只收尾。
        finishRequest(task);
        updateTaskRow(task);
        pump();
        return;
      }
      finishRequest(task);
      task.status = "failed";
      task.info = err.message;
      applyErrorToRegion(task, err.message);
      updateTaskRow(task);
      pump();
    });
}

function finishRequest(task) {
  task.controller = null;
  runningCount--;
}

// ---------- 用户操作 ----------
function pauseTask(task) {
  if (task.status !== "loading") return;
  task.status = "paused";
  task.controller.abort();
}

function resumeTask(task) {
  if (task.status !== "paused") return;
  task.status = "queued";
  updateTaskRow(task);
  pump();
}

function cancelTask(task) {
  if (task.status === "loading") task.controller.abort();
  tasks.delete(task.id);
  task.row.remove(); // 取消不留占位
  pump();
}

function retryTask(task) {
  // 重试创建全新任务身份（新 id / attempt+1），旧行移除。
  const fresh = createTask({
    kind: task.kind,
    name: task.name,
    priority: task.priority,
    latency: task.latency,
    fail: task.fail,
    attempt: task.attempt + 1,
  });
  if (task.status === "loading") task.controller.abort();
  tasks.delete(task.id);
  task.row.remove();
  addTaskRow(fresh);
  pump();
}

function changePriority(task, priority) {
  task.priority = priority;
  updateTaskRow(task);
  if (task.status === "queued") {
    reorderQueuedRows(); // 只重排未开始任务的 DOM 顺序
    pump();
  }
}

function createTask(opts) {
  const task = {
    id: "t" + ++seq,
    seq,
    attempt: opts.attempt || 1,
    kind: opts.kind,
    name: opts.name,
    priority: opts.priority,
    latency: opts.latency,
    fail: opts.fail,
    status: "queued",
    info: "",
    controller: null,
    row: null,
  };
  tasks.set(task.id, task);
  return task;
}

// ---------- 区域应用（带过期保护） ----------
function applyToRegion(task, blob) {
  const state = regionState[task.kind];
  if (task.priority < state.appliedPriority) {
    task.info += "（低优先级迟到结果，已丢弃）";
    return;
  }
  state.appliedPriority = task.priority;
  const body = document.querySelector("#region-" + task.kind + " .region-body");
  body.textContent = "";
  if (task.kind === "image") {
    const img = document.createElement("img");
    img.src = URL.createObjectURL(blob);
    img.alt = task.name;
    body.appendChild(img);
  } else {
    const div = document.createElement("div");
    div.className = "ok";
    div.textContent = task.name + " 已加载（优先级 " + task.priority + "）";
    body.appendChild(div);
  }
}

function applyErrorToRegion(task, reason) {
  // 字体或图像失败：保留对应区域并展示原因。
  if (task.kind === "script") return;
  const state = regionState[task.kind];
  if (task.priority < state.appliedPriority) return;
  state.appliedPriority = task.priority;
  const body = document.querySelector("#region-" + task.kind + " .region-body");
  body.textContent = "";
  const div = document.createElement("div");
  div.className = "err";
  div.textContent = task.name + " 加载失败：" + reason;
  body.appendChild(div);
}

// ---------- 粒度渲染 ----------
const listEl = document.getElementById("task-list");

function addTaskRow(task) {
  const row = document.createElement("tr");
  row.dataset.taskId = task.id;

  const tdId = document.createElement("td");
  const tdKind = document.createElement("td");
  const tdName = document.createElement("td");
  const tdPrio = document.createElement("td");
  const tdStage = document.createElement("td");
  const tdInfo = document.createElement("td");
  const tdActions = document.createElement("td");
  tdActions.className = "actions";

  tdId.className = "cell-id";
  tdKind.className = "cell-kind";
  tdName.className = "cell-name";
  tdPrio.className = "cell-prio";
  tdStage.className = "cell-stage";
  tdInfo.className = "cell-info";

  const prioSelect = document.createElement("select");
  [["3", "高"], ["2", "中"], ["1", "低"]].forEach(([v, label]) => {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = label;
    prioSelect.appendChild(opt);
  });
  prioSelect.addEventListener("change", () => {
    changePriority(task, Number(prioSelect.value));
  });
  tdPrio.appendChild(prioSelect);

  const btnPause = document.createElement("button");
  btnPause.className = "ghost act-pause";
  btnPause.addEventListener("click", () => {
    if (task.status === "loading") pauseTask(task);
    else if (task.status === "paused") resumeTask(task);
  });
  const btnRetry = document.createElement("button");
  btnRetry.className = "ghost act-retry";
  btnRetry.textContent = "重试";
  btnRetry.addEventListener("click", () => retryTask(task));
  const btnCancel = document.createElement("button");
  btnCancel.className = "ghost act-cancel";
  btnCancel.textContent = "取消";
  btnCancel.addEventListener("click", () => cancelTask(task));
  tdActions.append(btnPause, btnRetry, btnCancel);

  row.append(tdId, tdKind, tdName, tdPrio, tdStage, tdInfo, tdActions);
  task.row = row;
  task.prioSelect = prioSelect;
  task.btnPause = btnPause;

  insertRowInOrder(row, task);
  updateTaskRow(task);
}

// 只移动排队中的行，不重绘整张表。
function insertRowInOrder(row, task) {
  const queuedRows = [...listEl.querySelectorAll("tr")].filter((r) => {
    const t = tasks.get(r.dataset.taskId);
    return t && t.status === "queued";
  });
  const after = queuedRows.find((r) => {
    const t = tasks.get(r.dataset.taskId);
    return t.priority < task.priority || (t.priority === task.priority && t.seq > task.seq);
  });
  listEl.insertBefore(row, after || null);
}

function reorderQueuedRows() {
  const queued = [...tasks.values()]
    .filter((t) => t.status === "queued" && t.row)
    .sort((a, b) => b.priority - a.priority || a.seq - b.seq);
  for (const t of queued) listEl.appendChild(t.row); // 复用节点，仅调整顺序
}

// 单字段更新：只改这一行的相关单元格，绝不整表重绘。
function updateTaskRow(task) {
  if (!task.row) return;
  task.row.querySelector(".cell-id").textContent =
    task.id + (task.attempt > 1 ? " #" + task.attempt : "");
  task.row.querySelector(".cell-kind").textContent =
    { script: "脚本", image: "图像", font: "字体" }[task.kind];
  task.row.querySelector(".cell-name").textContent = task.name;
  task.prioSelect.value = String(task.priority);
  task.prioSelect.disabled = task.status !== "queued";

  const stageEl = task.row.querySelector(".cell-stage");
  stageEl.innerHTML = "";
  const badge = document.createElement("span");
  badge.className = "stage stage-" + task.status;
  badge.textContent = STAGE_LABEL[task.status];
  stageEl.appendChild(badge);

  task.row.querySelector(".cell-info").textContent = task.info;

  task.btnPause.textContent = task.status === "paused" ? "继续" : "暂停";
  task.btnPause.disabled = task.status !== "loading" && task.status !== "paused";
  task.row.querySelector(".act-retry").disabled =
    task.status !== "failed";
  task.row.querySelector(".act-cancel").disabled =
    task.status === "done" || task.status === "failed";
}

function updateRunningInfo() {
  document.getElementById("running-info").textContent =
    "并发 " + runningCount + "/" + MAX_CONCURRENT;
}

// ---------- 入口 ----------
document.getElementById("add-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const task = createTask({
    kind: document.getElementById("f-kind").value,
    name: document.getElementById("f-name").value.trim(),
    priority: Number(document.getElementById("f-priority").value),
    latency: Number(document.getElementById("f-latency").value) || 0,
    fail: document.getElementById("f-fail").checked,
  });
  addTaskRow(task);
  e.target.reset();
  document.getElementById("f-latency").value = 1500;
  pump();
});

document.getElementById("seed-btn").addEventListener("click", () => {
  const samples = [
    { kind: "script", name: "vendor.js", priority: 1, latency: 4000 },
    { kind: "script", name: "app.js", priority: 3, latency: 2000 },
    { kind: "image", name: "hero.svg", priority: 2, latency: 2500 },
    { kind: "image", name: "banner.svg", priority: 1, latency: 3500, fail: true },
    { kind: "font", name: "inter.woff2", priority: 3, latency: 1800 },
    { kind: "font", name: "icons.woff2", priority: 1, latency: 3000 },
  ];
  for (const s of samples) addTaskRow(createTask(s));
  pump();
});

for (const kind of ["script", "image", "font"]) {
  const body = document.querySelector("#region-" + kind + " .region-body");
  const div = document.createElement("div");
  div.className = "empty";
  div.textContent = "暂无资源";
  body.appendChild(div);
}
updateRunningInfo();
