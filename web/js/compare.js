// The three-environment comparison grid: each card renders REAL controls
// (button / link / segmented composite) in its own palette and reports
// contrast, visibility and geometry occlusion for that mode's outline.
import { MODES, outlineVars } from "./theme-model.js";
import { evaluateVisibility, ringRect, measureOcclusion } from "./color.js";
import { el } from "./dom.js";

function miniButton(modeId) {
  const btn = el("button", {
    class: "fo-btn fo-btn--primary compare-control", type: "button",
    "data-focus-target": `compare-${modeId}-btn`, "data-coordinate": `${modeId}/compare-btn/outline`,
    "data-testid": `compare-${modeId}-btn`, "aria-label": `${MODES.find((m) => m.id === modeId).label}环境真实按钮`,
  }, ["主要按钮"]);
  return btn;
}

function miniLink(modeId) {
  return el("a", {
    class: "fo-link compare-control", href: "#compare-grid",
    "data-focus-target": `compare-${modeId}-link`, "data-coordinate": `${modeId}/compare-link/outline`,
    "data-testid": `compare-${modeId}-link`,
  }, ["真实链接"]);
}

function miniSegmented(modeId) {
  const group = el("div", {
    class: "fo-segmented compare-control", role: "radiogroup", tabindex: "0",
    "data-focus-target": `compare-${modeId}-seg`, "data-coordinate": `${modeId}/compare-seg/outline`,
    "data-testid": `compare-${modeId}-seg`, "aria-label": "分段复合控件",
  });
  for (const label of ["A", "B", "C"]) {
    group.appendChild(el("button", { class: "fo-seg-item", type: "button", role: "radio", "aria-checked": label === "A" ? "true" : "false", tabindex: label === "A" ? "0" : "-1" }, [label]));
  }
  return group;
}

export function buildCompareGrid(container) {
  const cards = new Map();
  const grid = el("div", { class: "compare-grid", "data-testid": "compare-grid" });
  for (const mode of MODES) {
    const card = el("article", {
      class: `env-card env-card--${mode.id} fo-ring-host`,
      "data-env-card": mode.id, "data-ring-scope": mode.id,
    });
    const head = el("header", { class: "env-card-head" }, [
      el("h3", { class: "env-card-title", text: mode.label }),
      el("span", { class: "env-source", "data-compare-source": mode.id, "data-testid": `compare-source-${mode.id}`, text: "v1" }),
    ]);
    const preview = el("div", { class: "env-preview", "data-env-surface": mode.id }, [
      miniButton(mode.id), miniLink(mode.id), miniSegmented(mode.id),
      el("span", { class: "card-occluder", "data-testid": `card-occluder-${mode.id}`, "aria-hidden": "true" }, ["遮挡探针"]),
    ]);
    const metrics = el("dl", { class: "env-metrics" }, [
      metricRow("对比度", "metric-contrast", mode.id),
      metricRow("可见性", "metric-visibility", mode.id),
      metricRow("遮挡", "metric-occlusion", mode.id),
    ]);
    const systemNote = el("p", {
      class: "env-system-note", "data-testid": `system-note-${mode.id}`,
      hidden: mode.id !== "hc",
      text: "高对比度模式优先系统规则：强制颜色（forced-colors）开启时，轮廓使用系统 Highlight/CanvasText，编辑器颜色仅作建议。",
    });
    card.append(head, preview, metrics, systemNote);
    grid.appendChild(card);
    cards.set(mode.id, { card, preview, metrics, systemNote, button: preview.querySelector(`[data-testid="compare-${mode.id}-btn"]`), occluder: preview.querySelector(`[data-testid="card-occluder-${mode.id}"]`) });
  }
  container.appendChild(grid);
  return {
    grid,
    cards,
    // Apply a published theme's per-mode specs and recompute metric readouts.
    syncTheme(theme) {
      for (const mode of MODES) {
        const entry = cards.get(mode.id);
        const spec = theme.outlines[mode.id];
        Object.entries(outlineVars(spec)).forEach(([k, v]) => entry.card.style.setProperty(k, v));
        entry.card.querySelector(`[data-compare-source="${mode.id}"]`).textContent = `v${theme.version}`;
        const pal = MODES.find((m) => m.id === mode.id);
        const vis = evaluateVisibility(spec.color, pal.surface, "", spec.width);
        const contrastEl = entry.metrics.querySelector(`[data-testid="metric-contrast-${mode.id}"]`);
        contrastEl.textContent = `${vis.ratioSurface.toFixed(2)}:1 ${vis.level}`;
        contrastEl.title = `对比度 ${vis.ratioSurface.toFixed(2)}:1，等级 ${vis.level}`;
        const visEl = entry.metrics.querySelector(`[data-testid="metric-visibility-${mode.id}"]`);
        visEl.textContent = `${vis.pass ? "通过" : "不足"} ${vis.score}`;
        visEl.dataset.level = vis.level;
        requestAnimationFrame(() => this.refreshOcclusion(mode.id, spec));
      }
    },
    refreshOcclusion(modeId, spec) {
      const entry = cards.get(modeId);
      if (!entry) return;
      const border = entry.button.getBoundingClientRect();
      const ring = ringRect({ x: border.left, y: border.top, width: border.width, height: border.height }, spec.width, spec.offset);
      const blocker = entry.occluder.getBoundingClientRect();
      const report = measureOcclusion(ring, null, [{ x: blocker.left, y: blocker.top, width: blocker.width, height: blocker.height }]);
      const occEl = entry.metrics.querySelector(`[data-testid="metric-occlusion-${modeId}"]`);
      const pct = Math.round(Math.max(report.coveredFraction, report.clippedFraction) * 100);
      occEl.textContent = report.occluded ? `${pct}% ${report.severity === "high" ? "高" : "中"}` : "0%";
      occEl.title = report.occluded ? `遮挡 ${pct}%（${report.severity}）` : "无遮挡";
      occEl.dataset.severity = report.severity;
    },
  };
}

function metricRow(label, testidPrefix, modeId) {
  return el("div", { class: "env-metric" }, [
    el("dt", { text: label }),
    el("dd", { class: "env-metric-value", "data-testid": `${testidPrefix}-${modeId}` }),
  ]);
}
