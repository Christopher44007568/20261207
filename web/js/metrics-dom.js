// DOM adapter: reads the REAL computed focus outline and measures ring
// occlusion from viewport rects and element stacking. Pure geometry lives in
// color.js so it is unit-testable without a browser.
import { ringRect, measureOcclusion } from "./color.js";

export function rectFromDOM(domRect) {
  return { x: domRect.left, y: domRect.top, width: domRect.width, height: domRect.height };
}

// Read the computed outline of an element (works for the native focus ring
// driven by the section CSS variables).
export function readComputedOutline(el) {
  const cs = getComputedStyle(el);
  const widthPx = Number.parseFloat(cs.outlineWidth) || 0;
  const offsetPx = Number.parseFloat(cs.outlineOffset) || 0;
  return {
    outlineColor: cs.outlineColor || "",
    outlineWidth: Math.round(widthPx),
    outlineStyle: cs.outlineStyle || "none",
    outlineOffset: Math.round(offsetPx),
  };
}

// Collect blocker rectangles that may paint over the ring: the explicit
// occluder fixture plus any element returned by elementsFromPoint at the
// ring's four edge midpoints that is not the target or its ancestor.
export function collectBlockerRects(targetEl, ring, extraBlockers = []) {
  const rects = extraBlockers.map((el) => rectFromDOM(el.getBoundingClientRect()));
  const points = [
    { x: ring.x + ring.width / 2, y: ring.y },
    { x: ring.x + ring.width / 2, y: ring.y + ring.height },
    { x: ring.x, y: ring.y + ring.height / 2 },
    { x: ring.x + ring.width, y: ring.y + ring.height / 2 },
    { x: ring.x + ring.width / 2, y: ring.y + ring.height / 2 },
  ];
  const seen = new Set(rects.map((r) => `${r.x},${r.y},${r.width},${r.height}`));
  for (const p of points) {
    let stack = [];
    try { stack = document.elementsFromPoint(p.x, p.y) || []; } catch { continue; }
    for (const node of stack) {
      if (node === targetEl || targetEl.contains(node) || node.contains(targetEl)) continue;
      if (node.closest?.("[data-ring-measure-overlay]")) continue;
      const r = node.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const key = `${r.left},${r.top},${r.width},${r.height}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rects.push(rectFromDOM(r));
    }
  }
  return rects;
}

// Full measurement for one focused target. `clipEl` is the scroll/clipping
// ancestor; `occluderEl` is the optional floating occlusion fixture.
export function measureTargetRing(targetEl, { clipEl = null, occluderEl = null } = {}) {
  const border = rectFromDOM(targetEl.getBoundingClientRect());
  const outline = readComputedOutline(targetEl);
  const ring = ringRect(border, outline.outlineWidth || 1, outline.outlineOffset || 0);
  const clip = clipEl ? rectFromDOM(clipEl.getBoundingClientRect()) : null;
  const blockers = collectBlockerRects(targetEl, ring, occluderEl ? [occluderEl] : []);
  const occlusion = measureOcclusion(ring, clip, blockers);
  return { outline, border, ring, occlusion };
}

// Apply an outline token set as CSS variables on ONE section subtree. The
// stylesheet consumes these variables for every [data-focus-target] inside.
export function applySectionOutline(sectionEl, spec) {
  sectionEl.style.setProperty("--fo-outline-color", spec.color);
  sectionEl.style.setProperty("--fo-outline-width", `${spec.width}px`);
  sectionEl.style.setProperty("--fo-outline-style", spec.style);
  sectionEl.style.setProperty("--fo-outline-offset", `${spec.offset}px`);
  sectionEl.dataset.appliedSource = spec.sourceVersion || sectionEl.dataset.appliedSource || "";
}

export function focusTarget(el) {
  if (!el) return false;
  try {
    el.focus({ preventScroll: false });
    return document.activeElement === el;
  } catch {
    el.focus();
    return document.activeElement === el;
  }
}
