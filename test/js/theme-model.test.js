import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SCHEMA, defaultTheme, cloneTheme, validateTheme, outlineVars,
  filterTargets, planTargets, faultActive, buildDiffItems, normalizeFilters,
} from "../../web/js/theme-model.js";

const catalog = [
  { id: "btn-primary", section: "buttons", kind: "button", label: "主要按钮", selector: '[data-focus-target="btn-primary"]', coordinate: "buttons/btn-primary/outline", focusable: true, bg: "#0969da" },
  { id: "btn-disabled", section: "buttons", kind: "button", label: "禁用", selector: '[data-focus-target="btn-disabled"]', coordinate: "buttons/btn-disabled/outline", focusable: false },
  { id: "link-docs", section: "links", kind: "link", label: "文档", selector: '[data-focus-target="link-docs"]', coordinate: "links/link-docs/outline", focusable: true },
  { id: "cmp-tabs", section: "composites", kind: "tabs", label: "标签页", selector: '[data-focus-target="cmp-tabs"]', coordinate: "composites/cmp-tabs/outline", focusable: true, composite: true },
];

test("default theme is valid and cloned independently", () => {
  const theme = defaultTheme();
  assert.equal(theme.schema, SCHEMA);
  assert.equal(validateTheme(theme).ok, true);
  const copy = cloneTheme(theme);
  copy.outlines.light.color = "#000000";
  assert.equal(theme.outlines.light.color, "#0969da");
});

test("validation collects coordinates and never partially validates", () => {
  const bad = { schema: "nope", version: 0, outlines: {
    light: { color: "bad", width: 99, style: "x", offset: 99 },
    dark: { color: "#58a6ff", width: 3, style: "solid", offset: 2 },
    hc: { color: "#ffe500", width: 3, style: "solid", offset: 2 },
  } };
  const result = validateTheme(bad);
  assert.equal(result.ok, false);
  const coords = result.errors.map((e) => e.coordinate);
  assert.ok(coords.includes("theme/outlines/light/color"));
  assert.ok(coords.includes("theme/outlines/light/width"));
  assert.ok(coords.includes("theme/schema"));
  assert.ok(result.errors.every((e) => e.code && e.message));
  assert.equal(validateTheme(null).ok, false);
});

test("outlineVars scope four custom properties to one section", () => {
  const vars = outlineVars({ color: "#123456", width: 4, style: "dashed", offset: 3 });
  assert.equal(vars["--fo-outline-color"], "#123456");
  assert.equal(vars["--fo-outline-width"], "4px");
  assert.equal(vars["--fo-outline-style"], "dashed");
  assert.equal(vars["--fo-outline-offset"], "3px");
});

test("filters match section categories with plural tolerance and drop disabled", () => {
  const f = normalizeFilters({ kinds: ["composite"] });
  const got = filterTargets(catalog, f);
  assert.deepEqual(got.map((t) => t.id), ["cmp-tabs"]);
  const buttons = filterTargets(catalog, { kinds: ["button"], focusableOnly: true });
  assert.deepEqual(buttons.map((t) => t.id), ["btn-primary"]);
  const query = filterTargets(catalog, { query: "标签" });
  assert.deepEqual(query.map((t) => t.id), ["cmp-tabs"]);
});

test("planTargets puts selected object first and snapshots order", () => {
  const plan = planTargets(catalog, "link-docs", { kinds: ["button", "link", "composite"], focusableOnly: true });
  assert.equal(plan[0].id, "link-docs");
  assert.equal(plan.length, 3);
  const noSelection = planTargets(catalog, "", { kinds: ["link"] });
  assert.deepEqual(noSelection.map((t) => t.id), ["link-docs"]);
});

test("faultActive implements fail-once and always policies", () => {
  const once = { mode: "fail-once", atSeq: 2 };
  assert.equal(faultActive(once, 1, false), false);
  assert.equal(faultActive(once, 2, false), true);
  assert.equal(faultActive(once, 2, true), false);
  const always = { mode: "always", atSeq: 2 };
  assert.equal(faultActive(always, 2, true), true);
  assert.equal(faultActive({ mode: "off", atSeq: 2 }, 2, false), false);
});

test("buildDiffItems carries source version and todo coordinates", () => {
  const target = catalog[0];
  const diffs = buildDiffItems({
    roundId: "round-1-0001", seq: 1, sourceVersion: "v7", mode: "light",
    expected: { color: "#0969da", width: 3, style: "solid", offset: 2 },
    target,
    observation: { focused: true, outlineColor: "#cccccc", outlineWidth: 2, outlineStyle: "dashed", outlineOffset: 0, ratioSurface: 1.6, occlusionPct: 32 },
  });
  const kinds = new Set(diffs.map((d) => d.kind));
  for (const kind of ["outline-color-mismatch", "outline-width-mismatch", "outline-style-mismatch", "outline-offset-mismatch", "contrast-below-3", "ring-occluded"]) {
    assert.ok(kinds.has(kind), `missing ${kind}`);
  }
  for (const d of diffs) {
    assert.equal(d.source.type, "theme-version");
    assert.equal(d.source.version, "v7");
    assert.equal(d.source.mode, "light");
    assert.ok(d.source.token.startsWith("outlines.light."));
    assert.equal(d.source.roundId, "round-1-0001");
    assert.match(d.todo.coordinate, /^buttons\/btn-primary\/[a-z-]+$/);
    assert.equal(d.todo.selector, '[data-focus-target="btn-primary"]');
    assert.equal(d.todo.targetId, "btn-primary");
    assert.equal(d.status, "open");
  }
  const lost = buildDiffItems({ roundId: "r", seq: 2, sourceVersion: "v1", mode: "hc", expected: {}, target: catalog[2], observation: { focused: false } });
  assert.equal(lost[0].kind, "focus-lost");
  assert.equal(lost[0].todo.coordinate, "links/link-docs/focus");
});
