// Theme document model, validation and round planning. Pure and testable.
import { parseColor, sameColor } from "./color.js";

export const SCHEMA = "focus-outline-theme/v1";

export const MODES = [
  { id: "light", label: "浅色", surface: "#ffffff", panel: "#f6f8fa", text: "#1f2328", border: "#d0d7de", systemRules: false },
  { id: "dark", label: "深色", surface: "#0d1117", panel: "#161b22", text: "#e6edf3", border: "#30363d", systemRules: false },
  { id: "hc", label: "高对比度", surface: "#000000", panel: "#000000", text: "#ffffff", border: "#ffffff", systemRules: true },
];

export const SECTIONS = [
  { id: "buttons", label: "真实按钮" },
  { id: "links", label: "链接" },
  { id: "composites", label: "复合控件" },
];

export const VALID_STYLES = ["solid", "dashed", "dotted", "double"];

export function defaultTheme() {
  return {
    schema: SCHEMA,
    version: 1,
    updatedAt: "",
    outlines: {
      light: { color: "#0969da", width: 3, style: "solid", offset: 2 },
      dark: { color: "#58a6ff", width: 3, style: "solid", offset: 2 },
      hc: { color: "#ffe500", width: 3, style: "solid", offset: 2 },
    },
  };
}

export function cloneTheme(theme) {
  return JSON.parse(JSON.stringify(theme));
}

export function modePalette(modeId) {
  return MODES.find((m) => m.id === modeId) || MODES[0];
}

// Validate a candidate document WITHOUT touching the active theme. Returns
// all field problems with stable coordinates for the import error panel.
export function validateTheme(doc) {
  const errors = [];
  const push = (field, code, message, coordinate) => errors.push({ field, code, message, coordinate });
  if (!doc || typeof doc !== "object") {
    push("document", "EMPTY_THEME", "主题为空或不是对象", "theme/document");
    return { ok: false, errors };
  }
  if (doc.schema !== SCHEMA) {
    push("schema", "BAD_SCHEMA", `schema 必须是 ${SCHEMA}`, "theme/schema");
  }
  if (!Number.isInteger(doc.version) || doc.version < 1) {
    push("version", "BAD_VERSION", "version 必须是正整数", "theme/version");
  }
  const outlines = doc.outlines;
  if (!outlines || typeof outlines !== "object") {
    push("outlines", "MISSING_MODES", "缺少 outlines 三环境配置", "theme/outlines");
    return { ok: false, errors };
  }
  for (const mode of MODES) {
    const o = outlines[mode.id];
    const coord = `theme/outlines/${mode.id}`;
    if (!o || typeof o !== "object") {
      push(`outlines.${mode.id}`, "MISSING_MODE", `缺少环境 ${mode.label}`, coord);
      continue;
    }
    try { parseColor(o.color); }
    catch (err) { push(`outlines.${mode.id}.color`, "BAD_COLOR", err.message, `${coord}/color`); }
    if (!Number.isInteger(o.width) || o.width < 1 || o.width > 8) {
      push(`outlines.${mode.id}.width`, "BAD_WIDTH", "轮廓宽度必须在 1..8 px", `${coord}/width`);
    }
    if (!VALID_STYLES.includes(o.style)) {
      push(`outlines.${mode.id}.style`, "BAD_STYLE", "样式必须是 solid/dashed/dotted/double", `${coord}/style`);
    }
    if (!Number.isInteger(o.offset) || o.offset < 0 || o.offset > 8) {
      push(`outlines.${mode.id}.offset`, "BAD_OFFSET", "偏移必须在 0..8 px", `${coord}/offset`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// CSS custom properties applied to ONE section subtree. Scoping the variables
// to the section element is what makes a color edit preview only that section.
export function outlineVars(spec) {
  return {
    "--fo-outline-color": spec.color,
    "--fo-outline-width": `${spec.width}px`,
    "--fo-outline-style": spec.style,
    "--fo-outline-offset": `${spec.offset}px`,
  };
}

export function outlineShorthand(spec) {
  return `${spec.width}px ${spec.style} ${spec.color}`;
}

function categoryMatches(target, wanted) {
  const candidates = [String(target.kind || "").toLowerCase(), String(target.section || "").toLowerCase()];
  for (const c of candidates) {
    if (wanted.has(c)) return true;
    if (c.endsWith("s") && wanted.has(c.slice(0, -1))) return true;
    if (wanted.has(`${c}s`)) return true;
  }
  return false;
}

export function normalizeFilters(filters = {}) {
  return {
    kinds: Array.isArray(filters.kinds) ? filters.kinds.map((k) => String(k).toLowerCase()) : [],
    query: String(filters.query || "").trim().toLowerCase(),
    focusableOnly: filters.focusableOnly !== false,
  };
}

export function filterTargets(targets, filters = {}) {
  const f = normalizeFilters(filters);
  const wanted = new Set(f.kinds);
  return targets.filter((t) => {
    if (f.focusableOnly && t.focusable === false) return false;
    if (wanted.size > 0 && !categoryMatches(t, wanted)) return false;
    if (f.query) {
      const hay = `${t.id} ${t.label} ${t.coordinate} ${t.section}`.toLowerCase();
      if (!hay.includes(f.query)) return false;
    }
    return true;
  });
}

// The selected object leads the cycle when it passes the filters; selection
// and filters are snapshotted into the round context.
export function planTargets(targets, selectionObjectId, filters) {
  const filtered = filterTargets(targets, filters);
  if (!selectionObjectId) return filtered;
  const idx = filtered.findIndex((t) => t.id === selectionObjectId);
  if (idx === -1) {
    const selected = targets.find((t) => t.id === selectionObjectId);
    return selected ? [selected, ...filtered] : filtered;
  }
  const ordered = [filtered[idx]];
  filtered.forEach((t, i) => { if (i !== idx) ordered.push(t); });
  return ordered;
}

export function faultActive(fault, seq, consumed) {
  if (!fault || fault.mode === "off" || seq !== fault.atSeq || fault.atSeq <= 0) return false;
  if (fault.mode === "always") return true;
  if (fault.mode === "fail-once") return !consumed;
  return false;
}

// Builds sourced diff items for one observed operation (mirrors Go buildDiffs).
export function buildDiffItems({ roundId, seq, sourceVersion, mode, expected, target, observation }) {
  const diffs = [];
  const mk = (kind, severity, message, token, property) => ({
    id: `${roundId}-seq${seq}-${kind}`,
    seq, kind, severity, message, status: "open",
    source: { type: "theme-version", version: sourceVersion, mode, token: `outlines.${mode}.${token}`, roundId },
    todo: {
      section: target.section, targetId: target.id, selector: target.selector,
      property, coordinate: `${target.section}/${target.id}/${property}`,
    },
  });
  const obs = observation || null;
  if (!obs || !obs.focused) {
    diffs.push(mk("focus-lost", "high", `seq=${seq} 目标 ${target.label} 操作后未保持焦点，轮廓无法在真实控件上检查`, "focus", "focus"));
    return diffs;
  }
  if (obs.outlineColor && !sameColor(obs.outlineColor, expected.color)) {
    diffs.push(mk("outline-color-mismatch", "medium", `轮廓颜色实测 ${obs.outlineColor} 与来源版本 ${sourceVersion} 期望 ${expected.color} 不一致`, "color", "outline-color"));
  }
  if (obs.outlineWidth && obs.outlineWidth !== expected.width) {
    diffs.push(mk("outline-width-mismatch", "low", `轮廓宽度实测 ${obs.outlineWidth}px，期望 ${expected.width}px`, "width", "outline-width"));
  }
  if (obs.outlineStyle && obs.outlineStyle !== expected.style) {
    diffs.push(mk("outline-style-mismatch", "low", `轮廓样式实测 ${obs.outlineStyle}，期望 ${expected.style}`, "style", "outline-style"));
  }
  if (obs.outlineOffset !== undefined && obs.outlineOffset !== expected.offset) {
    diffs.push(mk("outline-offset-mismatch", "low", `轮廓偏移实测 ${obs.outlineOffset}px，期望 ${expected.offset}px`, "offset", "outline-offset"));
  }
  if (obs.ratioSurface && obs.ratioSurface < 3) {
    diffs.push(mk("contrast-below-3", "high", `轮廓与表面对比度 ${obs.ratioSurface.toFixed(2)}:1，低于非文本控件 3:1 下限`, "color", "outline-color"));
  }
  if (obs.occlusionPct > 8) {
    diffs.push(mk("ring-occluded", obs.occlusionPct > 25 ? "high" : "medium", `焦点环约 ${Math.round(obs.occlusionPct)}% 被遮挡或裁剪，需要移开遮挡物或调整 offset`, "offset", "ring-occlusion"));
  }
  return diffs;
}
