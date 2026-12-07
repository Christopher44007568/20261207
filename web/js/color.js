// Color, WCAG contrast and occlusion geometry — pure functions shared by the
// editor UI and the Node test suite. Semantics mirror internal/theme in Go.

export function parseColor(input) {
  const s = String(input ?? "").trim();
  let m = /^#([0-9a-fA-F]{6})$/.exec(s);
  if (m) {
    const n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  m = /^#([0-9a-fA-F]{3})$/.exec(s);
  if (m) {
    const h = m[1];
    const expanded = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const n = parseInt(expanded, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([0-9.]+)\s*)?\)$/i.exec(s);
  if (m) {
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    if (r > 255 || g > 255 || b > 255) throw new Error(`颜色通道超出 0..255：${input}`);
    const a = m[4] === undefined ? 1 : Number(m[4]);
    if (Number.isNaN(a) || a < 0 || a > 1) throw new Error(`alpha 超出 0..1：${input}`);
    return { r, g, b, a };
  }
  throw new Error(`不支持的颜色格式：${input}（支持 #rrggbb / rgb()）`);
}

export function sameColor(a, b) {
  try {
    const ca = parseColor(a);
    const cb = parseColor(b);
    return Math.round(ca.r) === Math.round(cb.r) &&
      Math.round(ca.g) === Math.round(cb.g) &&
      Math.round(ca.b) === Math.round(cb.b);
  } catch {
    return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  }
}

export function luminance(c) {
  const channel = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

export function compositeOver(fg, bg) {
  const a = Math.min(1, Math.max(0, fg.a ?? 1));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

export function contrastRatio(fg, bg) {
  let ca = parseColor(fg);
  const cb = parseColor(bg);
  if (ca.a < 1) ca = compositeOver(ca, cb);
  const la = luminance(ca);
  const lb = luminance(cb);
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}

export function ratioLevel(ratio) {
  if (ratio >= 7) return "AAA";
  if (ratio >= 4.5) return "AA";
  if (ratio >= 3) return "UI";
  return "FAIL";
}

export function evaluateVisibility(outlineColor, surface, controlBg = "", width = 3) {
  const ratioSurface = contrastRatio(outlineColor, surface);
  let ratioControl = 0;
  if (controlBg && controlBg !== "transparent") {
    try { ratioControl = contrastRatio(outlineColor, controlBg); } catch { ratioControl = 0; }
  }
  const worst = ratioControl > 0 ? Math.min(ratioSurface, ratioControl) : ratioSurface;
  let score = Math.round(Math.min(1, worst / 6) * 100);
  if (width >= 3 && worst >= 2.2) score = Math.min(100, score + 6);
  return {
    ratioSurface: Math.round(ratioSurface * 100) / 100,
    ratioControl: Math.round(ratioControl * 100) / 100,
    level: ratioLevel(worst),
    score,
    pass: worst >= 3,
  };
}

export function ringRect(border, width, offset) {
  const pad = offset + width / 2;
  return { x: border.x - pad, y: border.y - pad, width: border.width + 2 * pad, height: border.height + 2 * pad };
}

function intersectArea(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

export function clipFraction(ring, clip) {
  const area = ring.width * ring.height;
  if (area <= 0) return 0;
  return Math.min(1, Math.max(0, (area - intersectArea(ring, clip)) / area));
}

export function coveredFraction(ring, blockers = []) {
  const area = ring.width * ring.height;
  if (area <= 0) return 0;
  let covered = 0;
  for (const b of blockers) covered = Math.max(covered, intersectArea(ring, b) / area);
  return Math.min(1, Math.max(0, covered));
}

export function measureOcclusion(ring, clip = null, blockers = []) {
  const clipped = clip ? clipFraction(ring, clip) : 0;
  const covered = coveredFraction(ring, blockers);
  const worst = Math.max(clipped, covered);
  const report = {
    clippedFraction: Math.round(clipped * 1000) / 1000,
    coveredFraction: Math.round(covered * 1000) / 1000,
    occluded: worst > 0.08,
    severity: worst > 0.25 ? "high" : worst > 0.08 ? "medium" : "none",
  };
  return report;
}
