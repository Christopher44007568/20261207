// render.js — 工作台视图渲染。结构性队列协调在 dom.js；本模块负责
// 当前样本卡片、标签快捷按钮、计数条与批量结果三栏（成功/失败/跳过）。

import { h } from "./dom.js";
import { summarize } from "./runner.js";
import { SHORTCUT_HELP } from "./keyboard.js";

export class WorkbenchRenderer {
  constructor(els, { onLabel, onJumpResult, onHelpClose } = {}) {
    this.els = els;
    this.onLabel = onLabel;
    this.onJumpResult = onJumpResult;
    this.onHelpClose = onHelpClose;
    this.labelButtons = new Map();
    this.resultNodes = new Map();
    this.buildHelp();
    els.helpClose?.addEventListener("click", () => this.closeHelp());
    els.helpModal?.addEventListener("click", (event) => {
      if (event.target === els.helpModal) this.closeHelp();
    });
  }

  setLabels(labels, model) {
    this.labels = labels;
    const container = this.els.labelButtons;
    container.replaceChildren();
    this.labelButtons.clear();
    labels.forEach((label, index) => {
      const button = h("button", {
        type: "button",
        class: "label-btn",
        dataset: { testid: `label-btn-${label.id}`, labelId: label.id },
        "aria-pressed": "false",
        "aria-keyshortcuts": label.key,
        onClick: () => this.onLabel?.(label.id),
      }, [
        h("span", { class: "label-btn-dot", style: `background:${label.color}` }),
        h("span", { class: "label-btn-name", text: label.name }),
        h("kbd", { class: "label-key", text: label.key }),
      ]);
      button.style.setProperty("--label-color", label.color);
      this.labelButtons.set(label.id, button);
      container.append(button);
      if (index === 0) button.dataset.first = "true";
    });
    this.syncPalette(model);
  }

  syncPalette(model) {
    const currentId = model.cursorId;
    const activeLabel = currentId ? model.working[currentId] ?? null : null;
    for (const [labelId, button] of this.labelButtons) {
      const active = labelId === activeLabel;
      button.setAttribute("aria-pressed", active ? "true" : "false");
      button.classList.toggle("is-active", active);
    }
  }

  buildHelp() {
    const list = this.els.helpList;
    if (!list) return;
    list.replaceChildren();
    for (const item of SHORTCUT_HELP) {
      const kbds = h("span", { class: "help-keys" },
        item.keys.map((key) => h("kbd", { text: key })));
      list.append(h("li", { class: "help-row" }, [kbds, h("span", { text: item.action })]));
    }
  }

  openHelp() {
    this.els.helpModal.hidden = false;
    this.els.helpClose?.focus();
  }

  closeHelp() {
    this.els.helpModal.hidden = true;
    this.onHelpClose?.();
  }

  get helpOpen() {
    return !this.els.helpModal.hidden;
  }

  // ---- 当前样本卡片（永远绑定 cursorId，而非行号）----

  renderCurrent(model, visibleIds = null) {
    const id = model.cursorId;
    const sample = id ? model.byId.get(id) : null;
    const els = this.els;
    if (!sample) {
      els.currentId.textContent = "无样本";
      els.currentText.textContent = "当前筛选条件下没有样本。";
      return;
    }
    const visible = visibleIds || model.computeView();
    const position = visible.indexOf(id);
    els.currentId.textContent = sample.id;
    els.currentId.dataset.id = id;
    els.currentPos.textContent = position >= 0
      ? `当前视图第 ${position + 1} / ${visible.length} 条`
      : "不在当前筛选/排序视图中";
    els.currentMeta.textContent = `${sample.channel} · 接收于 ${sample.receivedAt.replace("T", " ").slice(0, 16)}`;
    els.currentText.textContent = sample.text;
    const base = sample.baseLabel ? model.labelById(sample.baseLabel) : null;
    els.currentBase.textContent = base ? `数据集原标签：${base.name}（快捷键 ${base.key}）` : "数据集原标签：无";
    els.filterNotice.hidden = position >= 0;

    const value = model.working[id] ?? null;
    const label = value ? model.labelById(value) : null;
    const submit = model.submitState[id] || null;
    let statusText;
    let statusClass = "status-neutral";
    if (submit?.status === "success") {
      statusText = `批量提交成功（Go 桩已记录，未真实提交）${submit.reused ? "· 复用结果" : ""}`;
      statusClass = "status-ok";
    } else if (submit?.status === "failed") {
      statusText = `提交失败：${submit.code || "ERROR"} ${submit.message || ""}`;
      statusClass = "status-fail";
    } else if (value !== (sample.baseLabel || null)) {
      statusText = label ? `标注草稿：${label.name}（尚未批量确认）` : "草稿已清空";
      statusClass = "status-draft";
    } else if (label) {
      statusText = `沿用原标签：${label.name}（按数字键可改）`;
      statusClass = "status-base";
    } else {
      statusText = "未标注：按 1–6 选择标签";
      statusClass = "status-empty";
    }
    els.currentStatus.textContent = statusText;
    els.currentStatus.className = `current-status ${statusClass}`;
    els.undoBtn.disabled = !model.canUndo();
    this.syncPalette(model);
  }

  renderChrome(model, visibleIds) {
    const counts = model.counts();
    this.els.queueCount.textContent = `视图 ${visibleIds.length} / 共 ${counts.total} 条`;
    this.els.selectionCount.textContent = `已选 ${counts.selected} 条`;
    this.els.selectionCount.dataset.count = String(counts.selected);
    this.els.workbenchStats.textContent =
      `已标注 ${counts.labeled}/${counts.total} · 修改草稿 ${counts.modified} · 成功 ${counts.confirmed} · 失败 ${counts.failed}`;
    this.els.batchBtn.disabled = this.batchBusy || counts.selected === 0;
    this.els.batchBtn.title = counts.selected === 0 ? "请先用 Shift+方向键、X 或 Ctrl+A 选择范围" : "对所选范围执行批量确认（Ctrl+Enter）";
    this.els.clearSelectionBtn.disabled = counts.selected === 0;
  }

  setBatchBusy(busy) {
    this.batchBusy = busy;
    this.els.batchBtn.disabled = busy || Number(this.els.selectionCount.dataset.count || 0) === 0;
    this.els.batchBtn.querySelector(".btn-label")?.replaceChildren();
    const label = this.els.batchBtn.querySelector("[data-btn-label]");
    if (label) label.textContent = busy ? "批量确认进行中…" : "批量确认所选范围";
  }

  // ---- 批量结果三栏 ----

  renderBatch(run) {
    this.resultNodes.clear();
    for (const list of [this.els.successList, this.els.failedList, this.els.skippedList]) {
      list.replaceChildren();
    }
    if (!run) {
      this.els.batchSummary.textContent = "尚未运行批量确认：勾选范围后按 Ctrl+Enter";
      this.els.successCount.textContent = "0";
      this.els.failedCount.textContent = "0";
      this.els.skippedCount.textContent = "0";
      this.els.retryBtn.hidden = true;
      this.els.reuseInfo.textContent = "";
      this.els.batchProgress.textContent = "";
      return;
    }
    for (const id of run.order) {
      const entry = run.entries[id];
      if (entry) this.upsertResultEntry(run, id, { skipCount: false });
    }
    this.updateBatchCounts(run);
  }

  upsertResultEntry(run, id) {
    const entry = run.entries[id];
    if (!entry) return;
    this.resultNodes.get(id)?.remove();
    this.resultNodes.delete(id);
    const column = entry.status === "success"
      ? this.els.successList
      : entry.status === "failed"
        ? this.els.failedList
        : entry.status === "skipped"
          ? this.els.skippedList
          : null;
    if (!column) {
      // 排队/在途项不进三栏（三栏只保留成功/失败/跳过），只用进度计数反馈。
      this.updateBatchCounts(run);
      return;
    }
    const label = entry.labelId ? this.labels?.find((l) => l.id === entry.labelId) : null;
    const reasonText = entry.status === "skipped"
      ? (entry.reason === "no-label" ? "无标签草稿，跳过" : "不在处理范围")
      : entry.status === "success"
        ? (entry.reused ? "复用上一轮成功结果" : "桩返回成功（假提交）")
        : `${entry.code || "ERROR"}${entry.message ? " · " + entry.message : ""}`;
    const item = h("li", {
      class: `result-item result-${entry.status}`,
      dataset: { testid: `result-${entry.status}-${id}`, id },
    }, [
      h("button", {
        type: "button",
        class: "result-jump",
        dataset: { testid: `result-jump-${id}` },
        "aria-label": `定位到样本 ${id}`,
        onClick: () => this.onJumpResult?.(id),
      }, [
        h("span", { class: "result-id", text: id }),
        h("span", { class: "result-label", text: label ? label.name : entry.labelId || "—" }),
      ]),
      h("span", { class: "result-reason", text: reasonText }),
    ]);
    this.resultNodes.set(id, item);
    column.append(item);
  }

  updateBatchCounts(run) {
    const counts = summarize(run);
    this.els.successCount.textContent = String(counts.success);
    this.els.failedCount.textContent = String(counts.failed);
    this.els.skippedCount.textContent = String(counts.skipped);
    const stateText = run.status === "running" ? "进行中" : "已完成";
    this.els.batchSummary.textContent =
      `第 ${run.wave} 波 · 范围 ${counts.total} 项 · ${stateText}：成功 ${counts.success} / 失败 ${counts.failed} / 跳过 ${counts.skipped}` +
      (counts.running || counts.pending ? ` · 在途/排队 ${counts.running + counts.pending}` : "");
    const reused = run.waves.reduce((sum, wave) => sum + (wave.reusedIds?.length || 0), 0);
    this.els.reuseInfo.textContent = reused > 0 ? `续跑已复用 ${reused} 项已完成结果，未重复提交` : "";
    this.els.retryBtn.hidden = !(run.status === "done" && counts.failed > 0);
    this.els.retryBtn.disabled = this.batchBusy;
    this.els.batchProgress.textContent = run.status === "running"
      ? `并发提交中（${counts.running} 在途，${counts.pending} 排队）…`
      : "";
  }
}
