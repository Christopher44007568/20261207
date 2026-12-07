// Focus-wheel round controller: builds the round from the current selected
// object and filters, drives REAL focus on the stage controls, reports the
// measured ring to the Go mock, and runs the retry/skip recovery flow.
import { api, ApiError } from "./api.js";
import { el, clear } from "./dom.js";
import { modePalette } from "./theme-model.js";
import { contrastRatio } from "./color.js";
import { nextAction } from "./round-engine.js";
import { renderStatus, renderContext, renderLedger, renderDiffs, renderRecoveryTimeline } from "./round-view.js";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const FAULT_PRESETS = {
  off: { mode: "off", atSeq: 2, code: "", reason: "" },
  "occlude-once": {
    mode: "fail-once", atSeq: 2, code: "FOCUS_RING_OCCLUDED",
    reason: "焦点环被悬浮遮挡条覆盖，Go mock 延迟响应后返回遮挡异常原因",
  },
  "timeout-always": {
    mode: "always", atSeq: 2, code: "ROUND_UPSTREAM_TIMEOUT",
    reason: "焦点轮 mock 延迟超过阈值，持续返回超时原因（用于演练反复恢复）",
  },
};

export function createRoundController(deps) {
  const { ui, catalog, stage, announce, getPublished, getActiveMode, onContextChange, onLocateDiff, notify } = deps;
  let round = null;
  let busy = false;
  const resolvedDiffs = new Set();

  function currentFilters() {
    const kinds = Array.from(ui.kindInputs)
      .filter((input) => input.checked)
      .map((input) => input.dataset.filterKind);
    return { kinds, query: ui.queryInput.value.trim(), focusableOnly: true };
  }

  function currentContext() {
    return { selection: { objectId: ui.objectSelect.value || "" }, filters: currentFilters() };
  }

  function faultConfig() {
    return FAULT_PRESETS[ui.faultMode.value] || FAULT_PRESETS.off;
  }

  function refreshObjectOptions(selectedId) {
    clear(ui.objectSelect);
    ui.objectSelect.appendChild(el("option", { value: "", text: "（不指定所选对象，按过滤顺序）" }));
    for (const target of catalog.targets.filter((t) => t.focusable !== false)) {
      ui.objectSelect.appendChild(el("option", {
        value: target.id,
        selected: target.id === selectedId ? "selected" : undefined,
        text: `${target.section} / ${target.label} — ${target.coordinate}`,
      }));
    }
    if (selectedId) ui.objectSelect.value = selectedId;
  }

  function updateButtons() {
    ui.runBtn.disabled = busy;
    ui.runBtn.textContent = busy ? "轮次执行中…" : "运行焦点轮";
    const failed = round?.status === "failed";
    ui.recoverBtn.hidden = !failed;
    ui.skipBtn.hidden = !failed;
    ui.recoverBtn.disabled = busy;
    ui.skipBtn.disabled = busy;
  }

  function renderAll() {
    renderStatus(ui.statusHost, round);
    renderContext(ui.contextLine, round, currentContext());
    renderLedger(ui.ledgerBody, round);
    renderDiffs(ui.diffList, round, resolvedDiffs, handleLocate, handleResolve);
    renderRecoveryTimeline(ui.recoveryHost, round);
    ui.sourceVersion.textContent = round?.sourceVersion || `v${getPublished().version}`;
    updateButtons();
  }

  function handleLocate(diff) {
    onLocateDiff?.(diff);
  }

  function handleResolve(diff) {
    if (resolvedDiffs.has(diff.id)) resolvedDiffs.delete(diff.id);
    else resolvedDiffs.add(diff.id);
    renderDiffs(ui.diffList, round, resolvedDiffs, handleLocate, handleResolve);
  }

  async function syncServerConfig() {
    try {
      await api.setRoundConfig({ delayMs: Number(ui.delayInput.value) || 0, fault: faultConfig() });
    } catch { /* per-round payload is authoritative; config sync is best effort */ }
  }

  async function drive() {
    while (round) {
      const action = nextAction(round);
      if (action.type === "done") break;
      if (action.type === "recover") break;
      const target = round.planned[action.seq - 1];
      if (!target) { notify?.(`计划缺少 seq=${action.seq} 的目标`, "error"); break; }
      const focused = stage.focus(target.id);
      await wait(90);
      const measured = stage.measure(target.id);
      let ratioSurface = 0;
      try {
        const palette = modePalette(getActiveMode());
        ratioSurface = Math.round(contrastRatio(measured.outline.outlineColor, palette.surface) * 100) / 100;
      } catch { ratioSurface = 0; }
      const occlusionPct = Math.round(Math.max(measured.occlusion.coveredFraction, measured.occlusion.clippedFraction) * 100);
      const observation = {
        focused: Boolean(focused),
        outlineColor: measured.outline.outlineColor,
        outlineWidth: measured.outline.outlineWidth,
        outlineStyle: measured.outline.outlineStyle,
        outlineOffset: measured.outline.outlineOffset,
        ratioSurface,
        occlusionPct,
      };
      try {
        const res = await api.submitOp(round.id, { seq: action.seq, sourceVersion: round.sourceVersion, observation });
        round = res.round;
        renderAll();
      } catch (err) {
        if (err instanceof ApiError && err.body?.round) {
          round = err.body.round;
          renderAll();
          announce(`焦点轮在 ${err.coordinate || "错误点"} 异常：${err.reason || err.message}。可从错误点恢复。`, { assertive: true });
          notify?.(`异常已记录：${err.code} — ${err.reason}`, "error");
          break;
        }
        throw err;
      }
    }
    renderAll();
    if (round?.status === "completed" || round?.status === "recovered") {
      const msg = `焦点轮${round.status === "recovered" ? "经恢复后完成" : "完成"}：${round.planned.length} 个目标，${round.diffs.length} 条差异，${round.recovery.length} 次恢复记录。`;
      announce(msg);
      notify?.(msg, round.diffs.length ? "warn" : "success");
    }
  }

  async function run() {
    if (busy) return;
    busy = true;
    resolvedDiffs.clear();
    updateButtons();
    try {
      const context = currentContext();
      const published = getPublished();
      const mode = getActiveMode();
      const payload = {
        selection: context.selection,
        filters: context.filters,
        sourceVersion: `v${published.version}`,
        mode,
        outline: published.outlines[mode],
        delayMs: Number(ui.delayInput.value) || 0,
        fault: faultConfig(),
      };
      await syncServerConfig();
      const created = await api.createRound(payload);
      round = created;
      renderAll();
      announce(`已创建焦点轮 ${round.id}，来源版本 ${payload.sourceVersion}，计划 ${round.planned.length} 个目标。`);
      await drive();
    } catch (err) {
      const message = err instanceof ApiError ? `${err.code}：${err.reason || err.message}` : String(err);
      notify?.(`焦点轮启动失败：${message}`, "error");
      announce(`焦点轮启动失败：${message}`, { assertive: true });
    } finally {
      busy = false;
      updateButtons();
    }
  }

  async function recover(strategy) {
    if (!round?.id || busy) return;
    busy = true;
    updateButtons();
    try {
      const res = await api.recoverRound(round.id, { strategy, note: strategy === "skip" ? "控制台选择跳过错误点" : "控制台从错误点重试" });
      round = res.round;
      renderAll();
      announce(strategy === "skip" ? "已跳过错误点，继续后续目标。" : "已从错误点恢复，重试该操作。");
      await drive();
    } catch (err) {
      const message = err instanceof ApiError ? `${err.code}：${err.reason || err.message}` : String(err);
      notify?.(`恢复失败：${message}`, "error");
    } finally {
      busy = false;
      updateButtons();
    }
  }

  function bind() {
    ui.runBtn.addEventListener("click", run);
    ui.recoverBtn.addEventListener("click", () => recover("retry"));
    ui.skipBtn.addEventListener("click", () => recover("skip"));
    ui.objectSelect.addEventListener("change", () => { renderContext(ui.contextLine, round, currentContext()); onContextChange?.(currentContext()); });
    ui.kindInputs.forEach((input) => input.addEventListener("change", () => { renderContext(ui.contextLine, round, currentContext()); onContextChange?.(currentContext()); }));
    ui.queryInput.addEventListener("input", () => renderContext(ui.contextLine, round, currentContext()));
    ui.delayInput.addEventListener("input", () => {
      if (ui.delayValue) ui.delayValue.textContent = `${ui.delayInput.value}ms`;
    });
    ui.faultMode.addEventListener("change", () => { syncServerConfig(); });
  }

  return {
    init(initialSelection = "btn-primary") {
      refreshObjectOptions(initialSelection);
      bind();
      renderAll();
    },
    run, recover,
    getRound: () => round,
    setRound(next) { round = next; renderAll(); },
    currentContext,
  };
}
