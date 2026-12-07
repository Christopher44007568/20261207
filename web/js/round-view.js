// Rendering for the focus-round console: status, ledger rows, sourced diff
// cards and the recovery timeline. Pure DOM rendering driven by round data.
import { el, clear, escapeHtml } from "./dom.js";
import { roundStatusLabel, ledgerSummary, formatErrorPoint } from "./round-engine.js";

export function renderStatus(host, round) {
  if (!host) return;
  const summary = round ? ledgerSummary(round) : null;
  host.innerHTML = "";
  if (!round) {
    host.appendChild(el("span", { class: "round-status-pill", "data-testid": "round-status", "data-status": "idle", text: "尚未运行焦点轮" }));
    return;
  }
  const pill = el("span", {
    class: `round-status-pill round-status--${round.status}`,
    "data-testid": "round-status", "data-status": round.status,
    text: roundStatusLabel(round.status),
  });
  const progress = el("span", { class: "round-progress-text", "data-testid": "round-progress",
    text: `计划 ${round.planned.length} · 台账 ${summary.ok} 成功 / ${summary.error} 异常 / ${summary.skipped} 跳过 · 差异 ${summary.openDiffs} 待办` });
  host.append(pill, progress);
}

export function renderContext(host, round, currentContext) {
  if (!host) return;
  const ctx = round?.context || currentContext;
  const sel = ctx?.selection?.objectId || "（未选对象）";
  const kinds = (ctx?.filters?.kinds || []).join(",") || "全部分区";
  const query = ctx?.filters?.query ? ` · 搜索“${ctx.filters.query}”` : "";
  host.textContent = `上下文快照：对象 ${sel} · 过滤 ${kinds}${query} · 来源 ${round?.sourceVersion || "—"}`;
}

export function renderLedger(tbody, round) {
  if (!tbody) return;
  clear(tbody);
  const ops = round?.ops || [];
  if (ops.length === 0) {
    tbody.appendChild(el("tr", { class: "ledger-empty-row" }, [el("td", { colspan: "7", text: "运行焦点轮后，每个操作都会在这里记录来源版本与错误点。" })]));
    return;
  }
  for (const op of ops) {
    const ep = op.errorPoint;
    const statusText = op.status === "ok" ? "成功" : op.status === "error" ? "异常" : op.kind === "skip" ? "跳过" : op.status;
    const row = el("tr", {
      class: `ledger-row ledger-row--${op.status}`,
      "data-ledger-row": op.seq, "data-seq": String(op.seq), "data-status": op.status,
    }, [
      el("td", { class: "cell-seq", text: `${op.seq}${op.attempt > 1 ? `#${op.attempt}` : ""}` }),
      el("td", { class: "cell-target" }, [
        el("span", { class: "cell-label", text: op.target.label }),
        el("code", { class: "cell-coordinate", text: op.target.coordinate }),
      ]),
      el("td", { class: "cell-source", "data-testid": "ledger-source", text: op.sourceVersion }),
      el("td", { class: "cell-status" }, [el("span", { class: `op-badge op-badge--${op.status}`, text: statusText })]),
      el("td", { class: "cell-latency", text: `${op.latencyMs}ms` }),
      el("td", { class: "cell-error", "data-testid": "ledger-error" }, [
        ep ? el("span", { class: "error-point", title: formatErrorPoint(ep), text: `${ep.code} @ ${ep.coordinate}` })
          : el("span", { class: "error-none", text: "—" }),
      ]),
      el("td", { class: "cell-time", text: (op.recordedAt || "").slice(11, 19) }),
    ]);
    tbody.appendChild(row);
  }
}

export function renderDiffs(list, round, resolvedIds = new Set(), onLocate, onResolve) {
  if (!list) return;
  clear(list);
  const diffs = round?.diffs || [];
  if (diffs.length === 0) {
    list.appendChild(el("div", { class: "diff-empty", "data-testid": "diff-empty", text: "本轮没有列出差异：真实轮廓与来源版本一致，遮挡与对比度均通过。" }));
    return;
  }
  for (const diff of diffs) {
    const done = resolvedIds.has(diff.id) || diff.status === "done";
    const card = el("article", {
      class: `diff-card diff-card--${diff.severity}${done ? " is-done" : ""}`,
      "data-diff-id": diff.id, "data-severity": diff.severity, "data-status": done ? "done" : "open",
      "data-testid": "diff-item",
    }, [
      el("header", { class: "diff-head" }, [
        el("span", { class: `diff-severity diff-severity--${diff.severity}`, text: severityLabel(diff.severity) }),
        el("span", { class: "diff-kind", text: diff.kind }),
        el("button", {
          class: "diff-resolve-btn", type: "button", "data-testid": "resolve-diff",
          text: done ? "已处理 ✓" : "标记已处理",
          onclick: () => onResolve?.(diff),
        }),
      ]),
      el("p", { class: "diff-message", text: diff.message }),
      el("dl", { class: "diff-meta" }, [
        metaRow("来源", `${diff.source.type} · ${diff.source.version} · ${diff.source.mode} · ${diff.source.token}`, "diff-source"),
        metaRow("待办坐标", `${diff.todo.coordinate}（${diff.todo.selector} · ${diff.todo.property}）`, "diff-todo"),
      ]),
      el("div", { class: "diff-actions" }, [
        el("button", {
          class: "fo-btn fo-btn--small fo-btn--primary", type: "button",
          "data-testid": "locate-diff", text: "定位到真实控件",
          onclick: () => onLocate?.(diff),
        }),
      ]),
    ]);
    list.appendChild(card);
  }
}

function metaRow(label, value, testid) {
  return el("div", { class: "diff-meta-row" }, [
    el("dt", { text: label }),
    el("dd", { class: "diff-meta-value", "data-testid": testid }, [el("code", { text: value })]),
  ]);
}

function severityLabel(sev) {
  return { high: "高优先级", medium: "中优先级", low: "低优先级" }[sev] || sev;
}

export function renderRecoveryTimeline(host, round) {
  if (!host) return;
  clear(host);
  const records = round?.recovery || [];
  if (records.length === 0) {
    host.appendChild(el("p", { class: "recovery-empty", text: "尚无恢复记录。注入异常后可从错误点重试或跳过。" }));
    return;
  }
  const ol = el("ol", { class: "recovery-list", "data-testid": "recovery-list" });
  for (const rec of records) {
    ol.appendChild(el("li", { class: "recovery-item" }, [
      el("span", { class: "recovery-strategy", text: rec.strategy === "skip" ? "跳过恢复" : "重试恢复" }),
      el("span", { class: "recovery-note", text: rec.note }),
      el("time", { class: "recovery-time", text: (rec.at || "").slice(11, 19) }),
    ]));
  }
  host.appendChild(ol);
}

export { escapeHtml };
