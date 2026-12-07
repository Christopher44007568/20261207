/*
 * 大表格滚动性能守卫 - browser-side core.
 *
 * Framework-free and shared by the demo page (window.GuardCore) and the
 * Node test suite (require). The rules here mirror internal/guard in Go so
 * the interactive demo and the Go test endpoint agree on settlement, budget
 * degradation, version isolation and task staging semantics.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.GuardCore = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const MODE_FULL = "full";
  const MODE_DEGRADED = "degraded";

  const DEFAULT_BUDGET = { maxRenderCalls: 120, maxVisibleNodes: 48, maxInputLatencyMs: 24 };
  const STRICT_BUDGET = { maxRenderCalls: 60, maxVisibleNodes: 32, maxInputLatencyMs: 16 };

  const ALL_DRAW_FEATURES = [
    "row-stripes",
    "row-shadows",
    "rich-cells",
    "hover-effects",
    "overscan-buffer",
    "decorative-gradient",
  ];

  const KEPT_INTERACTIONS = [
    "virtual-scroll",
    "keyboard-navigation",
    "row-selection",
    "data-rendering",
    "anchor-restore",
  ];

  function evaluateBudget(metric, budget) {
    const breaches = [];
    const latency = Math.max(metric.inputLatencyMs || 0, metric.peakInputLatencyMs || 0);
    if (metric.renderCalls > budget.maxRenderCalls) {
      breaches.push({
        metric: "renderCalls",
        value: metric.renderCalls,
        limit: budget.maxRenderCalls,
        over: metric.renderCalls - budget.maxRenderCalls,
      });
    }
    if (metric.visibleNodes > budget.maxVisibleNodes) {
      breaches.push({
        metric: "visibleNodes",
        value: metric.visibleNodes,
        limit: budget.maxVisibleNodes,
        over: metric.visibleNodes - budget.maxVisibleNodes,
      });
    }
    if (latency > budget.maxInputLatencyMs) {
      breaches.push({
        metric: "inputLatencyMs",
        value: latency,
        limit: budget.maxInputLatencyMs,
        over: latency - budget.maxInputLatencyMs,
      });
    }
    return breaches;
  }

  function foldSamples(samples) {
    if (!samples || samples.length === 0) {
      return { renderCalls: 0, visibleNodes: 0, inputLatencyMs: 0, peakInputLatencyMs: 0, samples: 0 };
    }
    const last = samples[samples.length - 1];
    let peakNodes = last.visibleNodes || 0;
    let peakLatency = last.inputLatencyMs || 0;
    for (const sample of samples) {
      peakNodes = Math.max(peakNodes, sample.visibleNodes || 0);
      peakLatency = Math.max(peakLatency, sample.inputLatencyMs || 0);
    }
    return {
      renderCalls: last.renderCalls || 0,
      visibleNodes: peakNodes,
      inputLatencyMs: peakLatency,
      peakInputLatencyMs: peakLatency,
      samples: samples.length,
    };
  }

  function degradedFeaturesFor(breaches) {
    const disabled = new Set();
    for (const breach of breaches) {
      if (breach.metric === "renderCalls") {
        disabled.add("rich-cells");
        disabled.add("overscan-buffer");
        disabled.add("row-shadows");
      } else if (breach.metric === "visibleNodes") {
        disabled.add("overscan-buffer");
        disabled.add("rich-cells");
      } else if (breach.metric === "inputLatencyMs") {
        disabled.add("hover-effects");
        disabled.add("decorative-gradient");
        disabled.add("row-shadows");
        disabled.add("row-stripes");
      }
    }
    return ALL_DRAW_FEATURES.filter((feature) => disabled.has(feature));
  }

  function sortedSelection(selection) {
    const values = Array.from(selection || []).filter((value) => Number.isInteger(value));
    return Array.from(new Set(values)).sort((a, b) => a - b);
  }

  function buildPlan(options) {
    const strict = Boolean(options.strict);
    const metric = options.metric || {};
    const budget = strict ? STRICT_BUDGET : DEFAULT_BUDGET;
    const breaches = evaluateBudget(metric, budget);
    const selection = sortedSelection(options.selection);
    const base = {
      strict,
      breaches,
      keptInteractions: KEPT_INTERACTIONS.slice(),
      dataRows: options.dataRows || 0,
      dataRetained: true,
      selectionCount: selection.length,
      selection,
      anchor: options.anchor || { firstVisibleIndex: 0, scrollTop: 0, rowHeight: 34 },
      keyboard: options.keyboard || { focusedRow: -1 },
      version: options.version || 1,
      updatedAt: new Date().toISOString(),
    };
    if (strict && breaches.length > 0) {
      const disabledDraws = degradedFeaturesFor(breaches);
      const disabledSet = new Set(disabledDraws);
      return Object.assign(base, {
        active: true,
        mode: MODE_DEGRADED,
        disabledDraws,
        enabledDraws: ALL_DRAW_FEATURES.filter((feature) => !disabledSet.has(feature)),
        reason: `strict budget exceeded: ${breaches.length} budget line(s) over limit`,
      });
    }
    return Object.assign(base, {
      active: false,
      mode: MODE_FULL,
      disabledDraws: [],
      enabledDraws: ALL_DRAW_FEATURES.slice(),
      reason: strict
        ? "strict mode armed; latest metric within strict budget"
        : breaches.length > 0
          ? "strict mode off; over-budget observation recorded but no degradation"
          : "within budget; full interaction",
    });
  }

  function computeVisibleWindow(options) {
    const total = Math.max(0, options.total | 0);
    const rowHeight = options.rowHeight > 0 ? options.rowHeight : 34;
    const viewportHeight = options.viewportHeight > 0 ? options.viewportHeight : 560;
    const overscan = options.overscan >= 0 ? options.overscan : 6;
    const scrollTop = Math.max(0, options.scrollTop || 0);
    const firstVisible = Math.min(total - 1, Math.floor(scrollTop / rowHeight));
    const visibleRows = Math.ceil(viewportHeight / rowHeight) + 1;
    const startIndex = Math.max(0, firstVisible - overscan);
    const endIndex = Math.min(total, firstVisible + visibleRows + overscan);
    return {
      startIndex,
      endIndex,
      renderCount: Math.max(0, endIndex - startIndex),
      firstVisibleIndex: Math.max(0, firstVisible),
      topOffset: startIndex * rowHeight,
      totalHeight: total * rowHeight,
      rowHeight,
    };
  }

  function createVersionGate(initialVersion) {
    let version = initialVersion || 1;
    let runSeq = 0;
    const late = [];
    const accepted = [];

    function runInfo() {
      runSeq += 1;
      return { version, runId: `run-${version}`, seq: runSeq };
    }

    return {
      get version() {
        return version;
      },
      get runId() {
        return `run-${version}`;
      },
      lateResults() {
        return late.slice();
      },
      acceptedResults() {
        return accepted.slice();
      },
      rerun(reason) {
        version += 1;
        return { version, runId: `run-${version}`, reason: reason || "manual-rerun" };
      },
      submit(result) {
        if (!result || result.version !== version) {
          const entry = {
            arrivedAt: new Date().toISOString(),
            resultVersion: result ? result.version : 0,
            currentVersion: version,
            reason: "version_mismatch",
            payload: result || {},
          };
          late.push(entry);
          return { accepted: false, isolated: true, reason: "version_mismatch", currentVersion: version, currentRunId: `run-${version}` };
        }
        accepted.push(result);
        return { accepted: true, isolated: false, currentVersion: version, currentRunId: `run-${version}` };
      },
    };
  }

  function createTaskFlow() {
    const tasks = new Map();
    let taskSeq = 0;

    function stamp(task, seq, kind, payload) {
      return {
        seq,
        taskId: task.taskId,
        runVersion: task.runVersion,
        kind,
        payload: payload || {},
        stagedAt: new Date().toISOString(),
      };
    }

    function requireRunning(task) {
      if (task.status === "canceled") {
        const error = new Error(`task was canceled; resume it before staging more records: ${task.taskId}`);
        error.code = "task_canceled_flow";
        throw error;
      }
      if (task.status === "completed") {
        const error = new Error(`task already completed: ${task.taskId}`);
        error.code = "task_terminal";
        throw error;
      }
    }

    return {
      create(kind, total, runVersion) {
        taskSeq += 1;
        const now = new Date().toISOString();
        const task = {
          taskId: `task-${String(taskSeq).padStart(4, "0")}`,
          kind: kind || "measure",
          status: "running",
          total: total || 0,
          cursor: 0,
          runVersion: runVersion || 1,
          staged: [],
          history: [{ at: now, type: "created", detail: `kind=${kind || "measure"} total=${total || 0}` }],
          createdAt: now,
          updatedAt: now,
          canceledAt: null,
          resumedAt: null,
          completedAt: null,
        };
        tasks.set(task.taskId, task);
        return JSON.parse(JSON.stringify(task));
      },
      get(id) {
        const task = tasks.get(id);
        if (!task) {
          const error = new Error(`task not found: ${id}`);
          error.code = "task_not_found";
          throw error;
        }
        return JSON.parse(JSON.stringify(task));
      },
      list() {
        return Array.from(tasks.values()).map((task) => JSON.parse(JSON.stringify(task)));
      },
      advance(id, count) {
        const task = tasks.get(id);
        if (!task) throw new Error(`task not found: ${id}`);
        requireRunning(task);
        let steps = count > 0 ? count : 1;
        steps = Math.min(steps, Math.max(0, task.total - task.cursor));
        for (let i = 0; i < steps; i += 1) {
          task.cursor += 1;
          task.staged.push(stamp(task, task.cursor, "performance-sample", {
            cursor: task.cursor,
            renderCalls: 20 + task.cursor * 7,
            visibleNodes: 18 + (task.cursor % 6),
            inputLatencyMs: 6 + (task.cursor % 11),
          }));
        }
        const now = new Date().toISOString();
        task.updatedAt = now;
        task.history.push({ at: now, type: "advanced", detail: `cursor=${task.cursor}` });
        if (task.total > 0 && task.cursor >= task.total) {
          task.status = "completed";
          task.completedAt = now;
          task.history.push({ at: now, type: "completed" });
        }
        return JSON.parse(JSON.stringify(task));
      },
      stage(id, kind, payloads) {
        const task = tasks.get(id);
        if (!task) throw new Error(`task not found: ${id}`);
        requireRunning(task);
        for (const payload of payloads || []) {
          task.cursor += 1;
          task.staged.push(stamp(task, task.cursor, kind || "checkpoint", payload));
        }
        const now = new Date().toISOString();
        task.updatedAt = now;
        task.history.push({ at: now, type: "staged", detail: `added=${(payloads || []).length} cursor=${task.cursor}` });
        if (task.total > 0 && task.cursor >= task.total && task.status === "running") {
          task.status = "completed";
          task.completedAt = now;
          task.history.push({ at: now, type: "completed" });
        }
        return JSON.parse(JSON.stringify(task));
      },
      cancel(id) {
        const task = tasks.get(id);
        if (!task) throw new Error(`task not found: ${id}`);
        if (task.status === "completed") {
          const error = new Error(`task already completed: ${id}`);
          error.code = "task_terminal";
          throw error;
        }
        if (task.status !== "canceled") {
          const now = new Date().toISOString();
          task.status = "canceled";
          task.canceledAt = now;
          task.updatedAt = now;
          task.history.push({ at: now, type: "canceled", detail: `staged=${task.staged.length}` });
        }
        return JSON.parse(JSON.stringify(task));
      },
      resume(id) {
        const task = tasks.get(id);
        if (!task) throw new Error(`task not found: ${id}`);
        if (task.status !== "canceled") {
          const error = new Error(`resume only applies to canceled tasks: status=${task.status}`);
          error.code = "task_not_canceled";
          throw error;
        }
        const now = new Date().toISOString();
        task.status = "running";
        task.resumedAt = now;
        task.updatedAt = now;
        task.history.push({ at: now, type: "resumed", detail: `from-cursor=${task.cursor}` });
        return JSON.parse(JSON.stringify(task));
      },
    };
  }

  return {
    MODE_FULL,
    MODE_DEGRADED,
    DEFAULT_BUDGET,
    STRICT_BUDGET,
    ALL_DRAW_FEATURES,
    KEPT_INTERACTIONS,
    evaluateBudget,
    foldSamples,
    degradedFeaturesFor,
    buildPlan,
    computeVisibleWindow,
    createVersionGate,
    createTaskFlow,
  };
});
