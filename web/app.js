/*
 * Demo wiring for 大表格滚动性能守卫. The virtual table emits real scroll
 * samples; the Go endpoint is the authoritative guard state machine. The
 * page also drives the switchable test scenarios and the cancel/resume task
 * flow and mirrors the ordered endpoint record log.
 */
(function () {
  "use strict";

  const Core = window.GuardCore;
  const $ = (id) => document.getElementById(id);
  const els = {
    strictToggle: $("strictToggle"),
    remeasureBtn: $("remeasureBtn"),
    dataCountTag: $("dataCountTag"),
    modeBadge: $("modeBadge"),
    versionChip: $("versionChip"),
    tableFrame: $("tableFrame"),
    selectAll: $("selectAll"),
    tableScroll: $("tableScroll"),
    tableSpacer: $("tableSpacer"),
    tableWindow: $("tableWindow"),
    windowInfo: $("windowInfo"),
    selectionInfo: $("selectionInfo"),
    toast: $("toast"),
    renderValue: $("renderValue"),
    nodesValue: $("nodesValue"),
    latencyValue: $("latencyValue"),
    budgetRender: $("budgetRender"),
    budgetNodes: $("budgetNodes"),
    budgetLatency: $("budgetLatency"),
    metricRender: $("metricRender"),
    metricNodes: $("metricNodes"),
    metricLatency: $("metricLatency"),
    settleLine: $("settleLine"),
    planBox: $("planBox"),
    drawList: $("drawList"),
    scenarioButtons: $("scenarioButtons"),
    scenarioDesc: $("scenarioDesc"),
    nextRecordBtn: $("nextRecordBtn"),
    lateBtn: $("lateBtn"),
    scriptRecord: $("scriptRecord"),
    taskCreateBtn: $("taskCreateBtn"),
    taskAdvanceBtn: $("taskAdvanceBtn"),
    taskCancelBtn: $("taskCancelBtn"),
    taskResumeBtn: $("taskResumeBtn"),
    taskBox: $("taskBox"),
    recordLog: $("recordLog"),
  };

  async function api(path, body) {
    const options = body === undefined
      ? {}
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
    const response = await fetch(path, options);
    let data = null;
    try {
      data = await response.json();
    } catch (_) {
      data = null;
    }
    if (!response.ok) {
      const message = (data && data.error && data.error.message) || `HTTP ${response.status}`;
      const error = new Error(message);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  async function apiGet(path) {
    const response = await fetch(path);
    return response.json();
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  let toastTimer = null;
  function toast(message, isError) {
    els.toast.textContent = message;
    els.toast.classList.toggle("error", Boolean(isError));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.textContent = ""; }, 3600);
  }

  const STATUS_KEY = { 在线: "online", 忙碌: "busy", 离线: "offline", 会议中: "meeting" };
  function generateRows(count) {
    const families = ["林", "陈", "王", "李", "张", "刘", "黄", "周", "吴", "徐"];
    const given = ["伟", "芳", "娜", "敏", "静", "磊", "军", "洋", "勇", "艳", "杰", "涛", "明", "超", "秀英"];
    const departments = ["平台工程", "数据中台", "前端体验", "基础架构", "质量保障", "安全合规"];
    const statuses = ["在线", "忙碌", "离线", "会议中"];
    const rows = [];
    for (let i = 0; i < count; i += 1) {
      const status = statuses[i % statuses.length];
      rows.push({
        index: i,
        id: `TB-${String(i + 1).padStart(6, "0")}`,
        name: families[i % families.length] + given[(i * 7 + 3) % given.length],
        department: departments[i % departments.length],
        score: 60 + ((i * 13) % 40),
        status,
        statusKey: STATUS_KEY[status] || "online",
      });
    }
    return rows;
  }

  let table = null;
  let currentStrict = false;
  let currentTaskId = null;
  let activeScenario = "normal";
  let recordAfter = 0;
  const renderedRecordSeqs = new Set();
  let pollChain = Promise.resolve();

  function updateWindowInfo() {
    if (!table || !table.lastWindow) return;
    const window = table.lastWindow;
    const stats = table.stats();
    els.windowInfo.textContent =
      `渲染窗口 ${window.startIndex}–${window.endIndex - 1} · 挂载行节点 ${stats.visibleNodes} · 本轮累计行渲染 ${stats.renderCalls}`;
  }

  function initTable() {
    table = new window.VirtualTable({
      scrollEl: els.tableScroll,
      spacerEl: els.tableSpacer,
      windowEl: els.tableWindow,
      rows: generateRows(10000),
      rowHeight: 34,
      overscan: 6,
      onScroll: handleTableScroll,
      onSelectionChange: (indices) => {
        els.selectionInfo.textContent = `已选 ${indices.length} 行`;
        api("/api/table/selection", { indices }).catch((error) => toast(`选择同步失败：${error.message}`, true));
      },
      onFocusChange: () => updateWindowInfo(),
    });
    els.dataCountTag.textContent = `${table.rows.length} 行数据`;
    updateWindowInfo();
  }

  function budgetFor(strict) {
    return strict ? Core.STRICT_BUDGET : Core.DEFAULT_BUDGET;
  }

  function paintMetricPanels(metric, strict, breaches) {
    const budget = budgetFor(strict);
    els.budgetRender.textContent = budget.maxRenderCalls;
    els.budgetNodes.textContent = budget.maxVisibleNodes;
    els.budgetLatency.textContent = budget.maxInputLatencyMs;
    els.renderValue.textContent = metric.renderCalls;
    els.nodesValue.textContent = metric.visibleNodes;
    els.latencyValue.textContent = Number(metric.inputLatencyMs || 0).toFixed(1).replace(/\.0$/, "");
    const over = new Set((breaches || []).map((breach) => breach.metric));
    els.metricRender.classList.toggle("over", over.has("renderCalls"));
    els.metricNodes.classList.toggle("over", over.has("visibleNodes"));
    els.metricLatency.classList.toggle("over", over.has("inputLatencyMs"));
  }

  function applyPlan(plan) {
    currentStrict = Boolean(plan.strict);
    els.strictToggle.checked = currentStrict;
    els.tableFrame.dataset.degraded = String(Boolean(plan.active));
    table.overscan = plan.active ? 0 : 6;
    table.update(true);
    els.modeBadge.textContent = plan.active ? "降级绘制 · 非关键" : "完整交互";
    els.modeBadge.className = `mode-badge ${plan.active ? "mode-degraded" : "mode-full"}`;
    if (plan.version) els.versionChip.textContent = `run-${plan.version}`;
    els.selectionInfo.textContent = `已选 ${plan.selectionCount || (plan.selection || []).length} 行`;
    paintMetricPanels(
      (window.__lastMetric || { renderCalls: 0, visibleNodes: 0, inputLatencyMs: 0 }),
      plan.strict,
      plan.breaches,
    );
    const breachText = (plan.breaches || []).map((b) => `${b.metric} ${b.value}>${b.limit}`).join("；");
    els.planBox.className = `plan-box${plan.active ? " degraded" : ""}`;
    els.planBox.textContent = [
      plan.reason || "",
      breachText ? `超预算项：${breachText}` : "预算项全部通过",
      `数据保留：${plan.dataRows} 行（不删除） · 选择保留：${(plan.selection || []).join(",") || "无"}`,
      `锚点：row ${plan.anchor ? plan.anchor.firstVisibleIndex : 0} · 键盘光标：row ${plan.keyboard ? plan.keyboard.focusedRow : -1}`,
    ].filter(Boolean).join("\n");
    const disabled = new Set(plan.disabledDraws || []);
    els.drawList.innerHTML = Core.ALL_DRAW_FEATURES.map((feature) => {
      const off = disabled.has(feature);
      return `<span class="draw-chip ${off ? "off" : "on"}" title="${off ? "已降级关闭" : "完整绘制"}">${off ? "✕ " : "✓ "}${esc(feature)}</span>`;
    }).join("");
    updateWindowInfo();
  }

  function applySettlement(settlement) {
    window.__lastMetric = settlement.metric;
    paintMetricPanels(settlement.metric, settlement.plan.strict, settlement.plan.breaches);
    applyPlan(settlement.plan);
    els.settleLine.textContent =
      `滚动 ${settlement.metric.scrollId} 已结算 1 条最终指标（${settlement.metric.samples} 个样本）` +
      (settlement.alreadySettled ? "；重复结算幂等忽略" : "；旧样本不单独结算");
  }

  let gesture = null;
  let idleTimer = null;

  function ensureGesture() {
    if (gesture) return gesture;
    const startStats = table.stats();
    const g = {
      scrollId: null,
      renderBase: startStats.renderCalls,
      maxLatency: 0,
      lastSampleAt: 0,
      chain: Promise.resolve(),
      readyPromise: api("/api/guard/scroll/begin", { anchor: table.anchor(), keyboard: table.keyboardPos() })
        .then((begin) => { g.scrollId = begin.scrollId; return begin; })
        .catch((error) => { gesture = null; throw error; }),
    };
    gesture = g;
    return g;
  }

  function handleTableScroll(event) {
    const g = ensureGesture();
    if (event && event.timeStamp) {
      requestAnimationFrame(() => {
        const latency = Math.max(0, performance.now() - event.timeStamp);
        g.maxLatency = Math.max(g.maxLatency, latency);
      });
    }
    clearTimeout(idleTimer);
    idleTimer = setTimeout(finishGesture, 220);
    const now = Date.now();
    if (now - g.lastSampleAt >= 70) {
      g.lastSampleAt = now;
      const stats = table.stats();
      const sample = {
        renderCalls: Math.max(0, stats.renderCalls - g.renderBase),
        visibleNodes: stats.visibleNodes,
        inputLatencyMs: Math.round(g.maxLatency * 10) / 10,
      };
      g.chain = g.chain
        .then(() => g.readyPromise)
        .then(() => api("/api/guard/scroll/sample", Object.assign({ scrollId: g.scrollId }, sample)))
        .catch(() => {});
      paintMetricPanels(sample, currentStrict, []);
    }
    updateWindowInfo();
  }

  async function finishGesture() {
    const g = gesture;
    gesture = null;
    if (!g) return;
    try {
      await g.chain;
      await g.readyPromise;
      const settlement = await api("/api/guard/scroll/finish", { scrollId: g.scrollId });
      applySettlement(settlement);
      pollRecords();
    } catch (error) {
      toast(`滚动结算失败：${error.message}`, true);
    }
  }

  function appendRecord(record) {
    const li = document.createElement("li");
    li.className = `kind-${record.kind} action-${record.action || ""}`;
    const seq = document.createElement("span");
    seq.className = "record-seq";
    seq.textContent = `#${record.seq}`;
    const action = document.createElement("span");
    action.className = "record-action";
    action.textContent = record.kind === "http" ? `${record.method} ${record.path}` : record.action;
    li.appendChild(seq);
    li.appendChild(action);
    if (record.kind === "http" && record.status) {
      const status = document.createElement("span");
      status.className = `record-status${record.ok ? "" : " bad"}`;
      status.textContent = String(record.status);
      li.appendChild(status);
    } else if (record.message) {
      const path = document.createElement("span");
      path.className = "record-path";
      path.textContent = record.message;
      li.appendChild(path);
    }
    els.recordLog.appendChild(li);
    while (els.recordLog.children.length > 140) {
      els.recordLog.removeChild(els.recordLog.firstChild);
    }
    els.recordLog.scrollTop = els.recordLog.scrollHeight;
  }

  async function pollRecordsOnce() {
    try {
      const data = await apiGet(`/api/records?after=${recordAfter}&limit=200`);
      const records = data.records || [];
      for (const record of records) {
        if (renderedRecordSeqs.has(record.seq)) continue;
        renderedRecordSeqs.add(record.seq);
        appendRecord(record);
      }
      if (records.length > 0) {
        recordAfter = records[records.length - 1].seq;
      } else if (typeof data.nextSeq === "number") {
        recordAfter = data.nextSeq;
      }
    } catch (_) {
      // The log panel retries on the next interval.
    }
  }

  function pollRecords() {
    pollChain = pollChain.then(pollRecordsOnce).catch(() => {});
    return pollChain;
  }

  async function loadScenarios() {
    try {
      const data = await apiGet("/api/scenarios");
      els.scenarioButtons.innerHTML = "";
      for (const scenario of data.scenarios || []) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "scenario-btn";
        button.dataset.scenario = scenario.name;
        button.textContent = scenario.title;
        button.addEventListener("click", () => chooseScenario(scenario.name));
        els.scenarioButtons.appendChild(button);
      }
      markScenarioButton(activeScenario);
    } catch (error) {
      els.scenarioDesc.textContent = `场景列表加载失败：${error.message}`;
    }
  }

  function markScenarioButton(name) {
    for (const button of els.scenarioButtons.querySelectorAll(".scenario-btn")) {
      button.classList.toggle("active", button.dataset.scenario === name);
    }
  }

  async function chooseScenario(name) {
    activeScenario = name;
    markScenarioButton(name);
    try {
      const switched = await api("/api/scenario", { name });
      els.scenarioDesc.textContent = `${switched.scenario.title}：${switched.scenario.description}`;
      els.scriptRecord.textContent = "场景已切换，点击「取下一条记录」按调用顺序读取。";
      await playScenario(name);
      pollRecords();
    } catch (error) {
      toast(`场景切换失败：${error.message}`, true);
    }
  }

  async function postSample(scrollId, sample) {
    return api("/api/guard/scroll/sample", Object.assign({ scrollId }, sample));
  }

  async function playOverBudgetSequence() {
    const strictResult = await api("/api/guard/strict", { enabled: true });
    applyPlan(strictResult.plan);
    const begin = await api("/api/guard/scroll/begin", {
      anchor: { firstVisibleIndex: 120, scrollTop: 4080, viewportHeight: 560, rowHeight: 34 },
      keyboard: { focusedRow: 123, activeCell: "name" },
    });
    await postSample(begin.scrollId, { renderCalls: 40, visibleNodes: 40, inputLatencyMs: 8 });
    await postSample(begin.scrollId, { renderCalls: 90, visibleNodes: 80, inputLatencyMs: 20 });
    await postSample(begin.scrollId, { renderCalls: 260, visibleNodes: 120, inputLatencyMs: 48 });
    const settlement = await api("/api/guard/scroll/finish", { scrollId: begin.scrollId });
    applySettlement(settlement);
    return settlement;
  }

  async function playScenario(name) {
    if (name === "normal") {
      const off = await api("/api/guard/strict", { enabled: false });
      applyPlan(off.plan);
      const begin = await api("/api/guard/scroll/begin", { anchor: table.anchor(), keyboard: table.keyboardPos() });
      await postSample(begin.scrollId, { renderCalls: 18, visibleNodes: 18, inputLatencyMs: 6 });
      await postSample(begin.scrollId, { renderCalls: 36, visibleNodes: 20, inputLatencyMs: 8 });
      const settlement = await api("/api/guard/scroll/finish", { scrollId: begin.scrollId });
      applySettlement(settlement);
    } else if (name === "scroll-settle") {
      const begin = await api("/api/guard/scroll/begin", { anchor: table.anchor(), keyboard: table.keyboardPos() });
      await postSample(begin.scrollId, { renderCalls: 12, visibleNodes: 16, inputLatencyMs: 5 });
      await postSample(begin.scrollId, { renderCalls: 25, visibleNodes: 19, inputLatencyMs: 7 });
      await postSample(begin.scrollId, { renderCalls: 41, visibleNodes: 21, inputLatencyMs: 9 });
      const first = await api("/api/guard/scroll/finish", { scrollId: begin.scrollId });
      const second = await api("/api/guard/scroll/finish", { scrollId: begin.scrollId });
      applySettlement(first);
      els.settleLine.textContent += ` · 第二次结算返回 alreadySettled=${second.alreadySettled}`;
    } else if (name === "over-budget") {
      await playOverBudgetSequence();
      toast("超预算：已降级非关键绘制，10000 行数据与选择保留");
    } else if (name === "exit-strict") {
      await playOverBudgetSequence();
      const exit = await api("/api/guard/strict", { enabled: false });
      applyStrictExit(exit);
      toast("已退出严格模式：完整交互恢复，锚点与键盘位置已还原并重新测量");
    } else if (name === "late-result") {
      const run2 = await api("/api/guard/rerun", { reason: "scenario-late" });
      const run3 = await api("/api/guard/rerun", { reason: "scenario-late" });
      const stale = await api("/api/guard/result", { version: run2.version, source: "late-sampler" });
      const current = await api("/api/guard/result", { version: run3.version, source: "current-sampler" });
      const late = await apiGet("/api/guard/late");
      els.scriptRecord.textContent =
        `重跑至 v${run3.version}\n迟到结果 v${run2.version}：isolated=${stale.isolated} reason=${stale.reason}\n` +
        `当前结果 v${run3.version}：accepted=${current.accepted}\n隔离区共 ${late.late.length} 条`;
      toast(stale.isolated ? "迟到结果已按版本隔离，未覆盖当前运行" : "版本核对异常");
    } else if (name === "cancel-resume") {
      const task = await api("/api/guard/tasks", { kind: "measure", total: 4 });
      currentTaskId = task.taskId;
      renderTask(task);
      let updated = await api(`/api/guard/tasks/${encodeURIComponent(task.taskId)}/advance`, { count: 2 });
      renderTask(updated);
      const canceled = await api(`/api/guard/tasks/${encodeURIComponent(task.taskId)}/cancel`, {});
      renderTask(canceled);
      const resumed = await api(`/api/guard/tasks/${encodeURIComponent(task.taskId)}/resume`, {});
      renderTask(resumed);
      updated = await api(`/api/guard/tasks/${encodeURIComponent(task.taskId)}/advance`, { count: 2 });
      renderTask(updated);
      toast(`任务 ${task.taskId} 取消后暂存 ${canceled.staged.length} 条，已按同一身份续作至完成`);
    }
  }

  function applyStrictExit(result) {
    applyPlan(result.plan);
    if (result.restore) {
      table.restorePosition(result.restore.anchor, result.restore.keyboard, result.restore.selection);
      els.versionChip.textContent = result.run ? result.run.runId : `run-${result.restore.version}`;
    }
    window.__lastMetric = null;
    paintMetricPanels({ renderCalls: 0, visibleNodes: 0, inputLatencyMs: 0 }, false, []);
    els.settleLine.textContent = "已退出严格模式并开启新版本重新测量；下一次滚动只结算新周期的最终指标。";
  }

  function renderTask(task) {
    if (!task) return;
    const chips = (task.staged || []).map((record) =>
      `<span class="staged-chip" title="taskId=${esc(record.taskId)}｜run v${record.runVersion}｜${esc(record.kind)}">#${record.seq} ${esc(record.taskId.slice(-4))}</span>`
    ).join("");
    els.taskBox.innerHTML =
      `<div class="task-card">` +
        `<div class="task-head">` +
          `<span class="task-id">${esc(task.taskId)}</span>` +
          `<span class="task-status ${esc(task.status)}">${esc(task.status)}</span>` +
        `</div>` +
        `<div class="task-meta">kind=${esc(task.kind)} · 进度 ${task.cursor}/${task.total} · 暂存 ${(task.staged || []).length} 条 · 每条记录均带任务身份</div>` +
        `<div class="staged-chips">${chips || '<span class="staged-chip">暂无暂存记录</span>'}</div>` +
      `</div>`;
  }

  async function loadLatestTask() {
    try {
      const data = await apiGet("/api/guard/tasks");
      const tasks = data.tasks || [];
      if (tasks.length > 0) {
        const latest = tasks[tasks.length - 1];
        currentTaskId = latest.taskId;
        renderTask(latest);
      }
    } catch (_) {}
  }

  function bindUI() {
    els.strictToggle.addEventListener("change", async () => {
      const enabled = els.strictToggle.checked;
      try {
        const result = await api("/api/guard/strict", { enabled });
        if (enabled) {
          applyPlan(result.plan);
          toast("严格模式已开启：超预算将降级非关键绘制，不删除数据或选择");
        } else {
          applyStrictExit(result);
          toast("已退出严格模式：重新测量，滚动锚点与键盘位置恢复");
        }
        pollRecords();
      } catch (error) {
        els.strictToggle.checked = !enabled;
        toast(`严格模式切换失败：${error.message}`, true);
      }
    });

    els.remeasureBtn.addEventListener("click", async () => {
      try {
        const run = await api("/api/guard/rerun", { reason: "button-remeasure" });
        els.versionChip.textContent = run.runId;
        toast(`已开始新测量版本 ${run.runId}，旧版本结果将被隔离`);
        pollRecords();
      } catch (error) {
        toast(error.message, true);
      }
    });

    els.nextRecordBtn.addEventListener("click", async () => {
      try {
        const result = await api("/api/test/records/next", {});
        if (result.done) {
          els.scriptRecord.textContent = "当前场景记录已全部按调用顺序返回；切换其他场景可重新开始。";
        } else {
          els.scriptRecord.textContent = JSON.stringify(result.record, null, 2);
        }
      } catch (error) {
        toast(error.message, true);
      }
    });

    els.lateBtn.addEventListener("click", async () => {
      try {
        const state = await apiGet("/api/guard/state");
        const rerun = await api("/api/guard/rerun", { reason: "late-button" });
        const stale = await api("/api/guard/result", { version: state.version, source: "late-button" });
        toast(stale.isolated
          ? `迟到结果 v${state.version} 已核对版本并隔离（当前 v${rerun.version}）`
          : "结果被当前版本接收", !stale.isolated);
        pollRecords();
      } catch (error) {
        toast(error.message, true);
      }
    });

    els.taskCreateBtn.addEventListener("click", async () => {
      try {
        const task = await api("/api/guard/tasks", { kind: "measure", total: 4 });
        currentTaskId = task.taskId;
        renderTask(task);
        toast(`已创建任务 ${task.taskId}`);
        pollRecords();
      } catch (error) { toast(error.message, true); }
    });

    els.taskAdvanceBtn.addEventListener("click", async () => {
      if (!currentTaskId) return toast("请先新建或选择一个任务", true);
      try {
        const task = await api(`/api/guard/tasks/${encodeURIComponent(currentTaskId)}/advance`, { count: 1 });
        renderTask(task);
        pollRecords();
      } catch (error) { toast(error.message, true); }
    });

    els.taskCancelBtn.addEventListener("click", async () => {
      if (!currentTaskId) return toast("请先新建或选择一个任务", true);
      try {
        const task = await api(`/api/guard/tasks/${encodeURIComponent(currentTaskId)}/cancel`, {});
        renderTask(task);
        toast(`任务已取消，${task.staged.length} 条暂存记录保留并带任务身份，可续作`);
        pollRecords();
      } catch (error) { toast(error.message, true); }
    });

    els.taskResumeBtn.addEventListener("click", async () => {
      if (!currentTaskId) return toast("请先新建或选择一个任务", true);
      try {
        const task = await api(`/api/guard/tasks/${encodeURIComponent(currentTaskId)}/resume`, {});
        renderTask(task);
        toast(`任务 ${task.taskId} 已按同一身份续作`);
        pollRecords();
      } catch (error) { toast(error.message, true); }
    });

    els.selectAll.addEventListener("change", () => {
      const window = table.lastWindow;
      if (!window) return;
      const indices = [];
      for (let i = window.startIndex; i < window.endIndex; i += 1) indices.push(i);
      if (els.selectAll.checked) {
        table.setSelection(Array.from(new Set(table.selectedArray().concat(indices))));
      } else {
        const windowSet = new Set(indices);
        table.setSelection(table.selectedArray().filter((i) => !windowSet.has(i)));
      }
    });
  }

  async function loadInitialState() {
    try {
      const state = await apiGet("/api/guard/state");
      window.__lastMetric = state.lastMetric;
      applyPlan(state.plan);
      els.versionChip.textContent = state.runId;
    } catch (error) {
      els.planBox.textContent = `无法连接 Go 守卫端点：${error.message}`;
    }
  }

  function init() {
    initTable();
    bindUI();
    loadScenarios();
    loadInitialState();
    loadLatestTask();
    pollRecords();
    setInterval(pollRecords, 1500);
    window.__guardDemo = {
      get table() { return table; },
      api,
      apiGet,
      Core,
      pollRecords,
      chooseScenario,
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
