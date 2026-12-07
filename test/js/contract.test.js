import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

test("editor stylesheet isolates edit rings in print and yields to forced-colors system rules", () => {
  const css = read("web/styles.css");
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important\s*;?\s*\}/);
  assert.match(css, /\.fo-ring-host\s+\[data-focus-target\]:focus/);
  assert.match(css, /--fo-outline-color/);
  const printBlock = css.slice(css.indexOf("@media print"));
  assert.match(printBlock, /outline:\s*none\s*!important/);
  assert.match(printBlock, /\.panel-audit/);
  const forcedBlock = css.slice(css.indexOf("@media (forced-colors: active)"));
  assert.match(forcedBlock, /Highlight\s*!important/);
  assert.match(forcedBlock, /CanvasText/);
});

test("normal page is a standalone document without the editor bundle", () => {
  const normalHtml = read("web/normal.html");
  assert.match(normalHtml, /\/normal\.js/);
  assert.doesNotMatch(normalHtml, /app\.js/);
  const normalCss = read("web/normal.css");
  assert.match(normalCss, /:focus-visible/);
  assert.match(normalCss, /@media print/);
  const indexHtml = read("web/index.html");
  assert.match(indexHtml, /\/js\/app\.js/);
  for (const testid of [
    "token-color", "target-section", "compare-mount", "stage-mount",
    "round-panel", "run-round", "recover-round", "diff-list", "ledger-body",
    "import-dialog", "system-rule-banner", "round-delay-value",
  ]) {
    assert.ok(indexHtml.includes(`data-testid="${testid}"`), `index.html 缺少 testid ${testid}`);
  }
});

test("catalog has three sections and twelve real targets with coordinates", () => {
  const catalog = JSON.parse(read("web/catalog.json"));
  assert.deepEqual(catalog.sections.map((s) => s.id), ["buttons", "links", "composites"]);
  assert.equal(catalog.targets.length, 12);
  const ids = new Set();
  for (const target of catalog.targets) {
    assert.ok(target.id && target.section && target.kind && target.selector && target.coordinate);
    assert.match(target.coordinate, /^(buttons|links|composites)\//);
    assert.ok(!ids.has(target.id), `duplicate target ${target.id}`);
    ids.add(target.id);
  }
  assert.ok(catalog.targets.some((t) => t.kind === "button" && t.tag === "button"));
  assert.ok(catalog.targets.some((t) => t.kind === "link" && t.tag === "a"));
  assert.ok(catalog.targets.filter((t) => t.composite).length >= 4);
});

test("package scripts expose zero-dependency tests and the playwright smoke", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts.test, "node --test test/js/*.test.js");
  assert.match(pkg.scripts.e2e, /node e2e\/smoke\.mjs/);
  assert.match(pkg.scripts.server, /go run \.\/cmd\/focus-editor/);
});
