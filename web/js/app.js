// app.js — 键盘数据标注器入口：装配状态引擎、增量渲染、键盘映射与批量运行。

import { fetchBootstrap, setStubConfig, submitAnnotation } from "./api.js";
import {
  AnnotationModel,
  FILTER_OPTIONS,
  SORT_OPTIONS,
  filterOptionForLabel,
  planBatch,
} from "./model.js";
import {
  BatchRunner,
  createRun,
  buildRetryPlan,
  openRetryWave,
  summarize,
} from "./runner.js";
import { QueueView } from "./dom.js";
import { WorkbenchRenderer } from "./render.js";
import { bindKeyboard } from "./keyboard.js";
import { createAnnouncer } from "./announcer.js";

const qs = (testid) => document.querySelector(`[data-testid="${testid}"]`);
const qid = (id) => document.getElementById(id);

function collectEls() {
  return {
    announcer: qs("announcer"),
    toast: qs("toast"),
    stubPolicy: qs("stub-policy"),
    helpBtn: qs("help-btn"),
    helpModal: qs("help-modal"),
    helpClose: qs("help-close"),
    helpList: qs("help-list"),
    searchInput: qs("search-input"),
    filterSelect: qs("filter-select"),
    sortSelect: qs("sort-select"),
    selectVisibleBtn: qs("select-visible-btn"),
    clearSelectionBtn: qs("clear-selection-btn"),
    selectionCount: qs("selection-count"),
    queueList: qs("queue"),
    queueCount: qs("queue-count"),
    workbench: qs("workbench"),
    currentCard: qs("current-card"),
    currentId: qs("current-id"),
    currentPos: qs("current-pos"),
    currentMeta: qs("current-meta"),
    currentText: qs("current-text"),
    currentStatus: qs("current-status"),
    currentBase: qs("current-base"),
    filterNotice: qs("filter-notice"),
    labelButtons: qid("labelButtons"),
    undoBtn: qs("undo-btn"),
    prevBtn: qs("prev-btn"),
    nextBtn: qs("next-btn"),
    batchBtn: qs("batch-btn"),
    retryBtn: qs("retry-btn"),
    batchProgress: qs("batch-progress"),
    workbenchStats: qs("workbench-stats"),
    batchPanel: qs("batch-panel"),
    batchSummary: qs("batch-summary"),
    reuseInfo: qs("reuse-info"),
    successCount: qs("success-count"),
    failedCount: qs("failed-count"),
    skippedCount: qs("skipped-count"),
    successList: qs("success-list"),
    failedList: qs("failed-list"),
    skippedList: qs("skipped-list"),
    apiVersion: qs("api-version"),
  };
}

async function main() {
  const els = collectEls();
  const { labels, samples, config } = await fetchBootstrap();

  fetch("/api/v1/health")
    .then((r) => r.json())
    .then((health) => {
      if (health?.apiVersion) els.apiVersion.textContent = health.apiVersion;
    })
    .catch(() => {});

  const model = new AnnotationModel({ labels, samples });
  const { announce } = createAnnouncer(els.announcer, els.toast);

  let run = null;
  let busy = false;
  let lastVisibleIds = [];
  let currentCursorId = model.cursorId;

  const renderer = new WorkbenchRenderer(els, {
    onLabel: (labelId) => applyLabel(labelId),
    onJumpResult: (id) => jumpToResult(id),
    onHelpClose: () => els.workbench.focus(),
  });
  renderer.setLabels(labels, model);

  const queue = new QueueView(els.queueList, model, {
    onToggleCheck: (id, checked) => {
      const selected = model.selectedIds.has(id);
      if (checked !== selected) model.toggleSelect(id);
    },
    onRowClick: (id) => model.setCursor(id),
    onRowKeyDown: () => {},
  });

  // 填充筛选/排序下拉（筛选含每个标签的按当前标签过滤）。
  for (const option of FILTER_OPTIONS) {
    els.filterSelect.append(new Option(option.label, option.value));
  }
  for (const label of labels) {
    const option = filterOptionForLabel(label);
    els.filterSelect.append(new Option(option.label, option.value));
  }
  for (const option of SORT_OPTIONS) {
    els.sortSelect.append(new Option(option.label, option.value));
  }
  if (config?.mode && ["mixed", "fail-all", "ok-all", "custom"].includes(config.mode)) {
    els.stubPolicy.value = config.mode;
  }

  // ---- 模型事件 -> 作用域化 DOM 补丁 ----
  model.subscribe((event) => {
    switch (event.type) {
      case "view": {
        lastVisibleIds = queue.sync();
        renderer.renderCurrent(model, lastVisibleIds);
        renderer.renderChrome(model, lastVisibleIds);
        queue.scrollToCurrent();
        break;
      }
      case "cursor": {
        if (currentCursorId && currentCursorId !== event.id) queue.patchRow(currentCursorId);
        queue.patchRow(event.id);
        currentCursorId = event.id;
        renderer.renderCurrent(model, queue.lastIds);
        renderer.renderChrome(model, queue.lastIds);
        if (event.moved) {
          queue.focusRow(event.id);
          queue.scrollToCurrent();
        }
        break;
      }
      case "draft":
      case "undo": {
        for (const id of event.changedIds) queue.patchRow(id);
        // 仅当筛选依赖草稿状态导致成员变化时才做结构协调；否则不碰其他行。
        queue.reconcileMembership();
        lastVisibleIds = queue.lastIds;
        renderer.renderCurrent(model, lastVisibleIds);
        renderer.renderChrome(model, lastVisibleIds);
        break;
      }
      case "selection": {
        const ids = new Set(event.changedIds || []);
        for (const id of ids) queue.patchRow(id);
        renderer.renderChrome(model, queue.lastIds);
        break;
      }
      case "submit": {
        queue.patchRow(event.changedIds[0]);
        renderer.renderCurrent(model, queue.lastIds);
        renderer.renderChrome(model, queue.lastIds);
        break;
      }
      default:
        break;
    }
  });

  lastVisibleIds = queue.sync();
  renderer.renderCurrent(model, lastVisibleIds);
  renderer.renderChrome(model, lastVisibleIds);
  renderer.renderBatch(null);
  els.workbench.focus();

  const runner = new BatchRunner({ submit: submitAnnotation, concurrency: 3 });

  function setBusy(value) {
    busy = value;
    renderer.setBatchBusy(value);
    els.batchBtn.setAttribute("aria-busy", value ? "true" : "false");
  }

  function applyLabel(labelId) {
    const id = model.cursorId;
    if (!id) return;
    const patch = model.applyLabel(id, labelId);
    if (!patch.changed) {
      if (patch.reason === "same-label") announce(`${id} 当前已是该标签`);
      return;
    }
    const label = model.labelById(labelId);
    announce(`${id} 已选择标签「${label.name}」草稿，可继续按 → 下一条`);
  }

  function undoLast() {
    const event = model.undo();
    if (!event) {
      announce("没有可撤销的标签修改");
      return;
    }
    const entry = event.entry;
    const label = entry.from ? model.labelById(entry.from) : null;
    queue.focusRow(entry.id);
    queue.scrollToCurrent();
    announce(
      `已撤销：${entry.id} 的标签恢复为${label ? `「${label.name}」` : "无标签"}，队列位置回到 ${entry.id}`,
      "assertive",
    );
  }

  function jumpToResult(id) {
    model.setCursor(id);
    queue.focusRow(id);
    queue.scrollToCurrent();
    announce(`已定位到样本 ${id}`);
  }

  function selectionSummary() {
    renderer.renderChrome(model, queue.lastIds);
  }

  async function startBatch() {
    if (busy || runner.active) {
      announce("批量确认正在进行中，请等待当前范围处理完成", "assertive");
      return;
    }
    const scope = model.scopeIds();
    if (scope.length === 0) {
      announce("未选择范围：先用 Shift+方向键、X 或 Ctrl+A 选择样本，再按 Ctrl+Enter", "assertive");
      els.workbench.focus();
      return;
    }
    const plan = planBatch(scope, model, null);
    run = createRun({ runId: `run-${Date.now()}`, scopeIds: scope, plan });
    renderer.renderBatch(run);
    for (const id of scope) queue.patchRow(id);
    setBusy(true);
    announce(
      `开始批量确认所选范围 ${scope.length} 条：提交 ${plan.items.length} 条，无标签跳过 ${plan.skipped.length} 条`,
    );

    await runWave(run, 1, plan.items);
    finishRun(run);
  }

  async function retryFailed() {
    if (busy || runner.active) {
      announce("批量确认正在进行中，暂不能续跑", "assertive");
      return;
    }
    if (!run || run.status !== "done") {
      announce("当前没有已完成的批量结果；请先执行批量确认");
      return;
    }
    const retryPlan = buildRetryPlan(run, model);
    if (retryPlan.failedIds.length === 0) {
      announce("没有失败项需要续跑，已完成结果全部保留");
      return;
    }
    openRetryWave(run, retryPlan);
    renderer.renderBatch(run);
    setBusy(true);
    announce(
      `续跑 ${retryPlan.failedIds.length} 个失败项；复用 ${retryPlan.reusedSuccessIds.length} 个已成功结果，不重复提交`,
      "assertive",
    );
    await runWave(run, run.wave, retryPlan.items);
    finishRun(run);
  }

  async function runWave(runState, wave, items) {
    await runner.runWave({
      runId: runState.runId,
      wave,
      items,
      onItem: ({ phase, item, opId, entry }) => {
        if (phase === "running") {
          runState.entries[item.id] = {
            ...runState.entries[item.id],
            status: "running",
            opId,
            attempts: (runState.entries[item.id]?.attempts || 0) + 1,
          };
          renderer.upsertResultEntry(runState, item.id);
          return;
        }
        if (phase === "settled" && entry) {
          runState.entries[entry.id] = { ...runState.entries[entry.id], ...entry };
          model.setSubmitState(entry.id, {
            status: entry.status,
            code: entry.code,
            runId: runState.runId,
            wave,
          });
          renderer.upsertResultEntry(runState, entry.id);
          renderer.updateBatchCounts(runState);
        }
      },
    });
  }

  function finishRun(runState) {
    runState.status = "done";
    runState.finishedAt = Date.now();
    const waveRecord = runState.waves[runState.waves.length - 1];
    if (waveRecord) waveRecord.finishedAt = Date.now();
    setBusy(false);
    // 结束时按 run.order 全量对账一次三栏，保证续跑后条目顺序与分栏最终一致；
    // 进行中的逐项反馈仍走 upsertResultEntry 的单项补丁路径。
    renderer.renderBatch(runState);
    renderer.renderCurrent(model, queue.lastIds);
    renderer.renderChrome(model, queue.lastIds);
    const counts = summarize(runState);
    const reused = runState.waves.reduce((sum, waveItem) => sum + (waveItem.reusedIds?.length || 0), 0);
    announce(
      `批量确认完成：成功 ${counts.success} 项，失败 ${counts.failed} 项，跳过 ${counts.skipped} 项` +
        (reused > 0 ? `，续跑复用 ${reused} 项` : "") +
        (counts.failed > 0 ? "；按 R 续跑失败项" : ""),
      counts.failed > 0 ? "assertive" : "polite",
    );
  }

  // ---- 键盘绑定 ----
  bindKeyboard(
    {
      onLabel: (key) => {
        const label = model.labelByKey(key);
        if (label) applyLabel(label.id);
        else announce(`数字键 ${key} 没有对应标签`);
      },
      onNext: () => {
        const event = model.moveCursor(1);
        if (event.boundary === "end") announce("已是当前队列最后一条");
        else announceCursor();
      },
      onPrev: () => {
        const event = model.moveCursor(-1);
        if (event.boundary === "start") announce("已是当前队列第一条");
        else announceCursor();
      },
      onExtend: (delta) => {
        model.moveCursor(delta);
        model.extendRangeTo(model.cursorId);
        selectionSummary();
        announce(`范围已扩展，当前选择 ${model.selectedIds.size} 条`);
      },
      onToggleSelect: () => {
        model.toggleSelect(model.cursorId);
        selectionSummary();
        announce(
          model.selectedIds.has(model.cursorId)
            ? `已勾选 ${model.cursorId}，共选 ${model.selectedIds.size} 条`
            : `已取消 ${model.cursorId}，共选 ${model.selectedIds.size} 条`,
        );
      },
      onSelectAll: () => {
        model.selectAllVisible();
        selectionSummary();
        announce(`已选择当前视图全部 ${model.selectedIds.size} 条`);
      },
      onClearSelection: () => {
        model.clearSelection();
        selectionSummary();
        announce("已清除选择范围");
      },
      onBatch: () => void startBatch(),
      onRetry: () => void retryFailed(),
      onUndo: () => undoLast(),
      onHelp: () => renderer.openHelp(),
      onEscape: (modalOpen) => {
        if (modalOpen) {
          renderer.closeHelp();
          return;
        }
        if (document.activeElement === els.searchInput) {
          els.searchInput.blur();
          return;
        }
        if (model.selectedIds.size > 0) {
          model.clearSelection();
          selectionSummary();
          announce("已清除选择范围");
          return;
        }
        els.workbench.focus();
      },
    },
    { getModalOpen: () => renderer.helpOpen },
  );

  function announceCursor() {
    const id = model.cursorId;
    const value = model.working[id] ?? null;
    const label = value ? model.labelById(value) : null;
    const sample = model.byId.get(id);
    const visible = queue.lastIds;
    const pos = visible.indexOf(id);
    announce(
      `第 ${pos >= 0 ? pos + 1 : "?"} / ${visible.length} 条 ${id}，` +
        `${label ? `标签 ${label.name}` : "未标注"}：${sample.text.slice(0, 28)}…`,
    );
  }

  // ---- 鼠标 / 控件路径（与键盘等价）----
  els.prevBtn.addEventListener("click", () => {
    model.moveCursor(-1);
    announceCursor();
  });
  els.nextBtn.addEventListener("click", () => {
    model.moveCursor(1);
    announceCursor();
  });
  els.undoBtn.addEventListener("click", undoLast);
  els.helpBtn.addEventListener("click", () => renderer.openHelp());
  els.selectVisibleBtn.addEventListener("click", () => {
    model.selectAllVisible();
    selectionSummary();
    announce(`已选择当前视图全部 ${model.selectedIds.size} 条`);
  });
  els.clearSelectionBtn.addEventListener("click", () => {
    model.clearSelection();
    selectionSummary();
    announce("已清除选择范围");
  });
  els.batchBtn.addEventListener("click", () => void startBatch());
  els.retryBtn.addEventListener("click", () => void retryFailed());
  els.filterSelect.addEventListener("change", (event) => model.setFilter(event.target.value));
  els.sortSelect.addEventListener("change", (event) => model.setSort(event.target.value));
  els.searchInput.addEventListener("input", (event) => model.setQuery(event.target.value));
  els.stubPolicy.addEventListener("change", async (event) => {
    const mode = event.target.value;
    try {
      const cfg = await setStubConfig({ mode });
      announce(`Go 接口桩故障策略已切换为「${cfg.mode}」，后续提交按新策略返回`);
    } catch (error) {
      announce(`桩策略切换失败：${error.message}`, "assertive");
      event.target.value = config?.mode || "mixed";
    }
  });

  // 调试 / 自动化自省钩子：只读快照，供冒烟测试与本地联调核对。
  window.keyAnnotator = {
    version: "keyannot.web.v1",
    model,
    runner,
    getRun: () => run,
    getState: () => ({
      ...model.snapshot(),
      run: run
        ? {
            runId: run.runId,
            status: run.status,
            wave: run.wave,
            order: run.order,
            counts: summarize(run),
            entries: run.entries,
          }
        : null,
    }),
  };

  announce("键盘数据标注器已就绪：按 1–6 选标签，→ 下一条，Ctrl+A 全选，Ctrl+Enter 批量确认");
}

main().catch((error) => {
  console.error("keyannot 启动失败：", error);
  const banner = document.querySelector('[data-testid="current-status"]');
  if (banner) {
    banner.textContent = `前端启动失败：${error.message}（请确认 Go 桩服务已启动并由其提供 /js/app.js）`;
    banner.className = "current-status status-fail";
  }
});
