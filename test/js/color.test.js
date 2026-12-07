import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseColor, contrastRatio, ratioLevel, evaluateVisibility,
  ringRect, clipFraction, coveredFraction, measureOcclusion, sameColor,
} from "../../web/js/color.js";

test("parseColor accepts hex and rgb forms and rejects garbage", () => {
  assert.deepEqual(parseColor("#fff"), { r: 255, g: 255, b: 255, a: 1 });
  const yellow = parseColor("rgb(255, 229, 0)");
  assert.equal(yellow.g, 229);
  assert.throws(() => parseColor("nope"));
  assert.throws(() => parseColor("#gg0000"));
});

test("contrast ratios match WCAG known pairs", () => {
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 0.01);
  assert.ok(contrastRatio("#ffe500", "#000000") > 15);
  assert.ok(Math.abs(contrastRatio("#0969da", "#ffffff") - 5.19) < 0.1);
  assert.equal(ratioLevel(16.4), "AAA");
  assert.equal(ratioLevel(5.2), "AA");
  assert.equal(ratioLevel(3.2), "UI");
  assert.equal(ratioLevel(1.6), "FAIL");
});

test("sameColor tolerates rgb() and hex representations", () => {
  assert.ok(sameColor("#0969da", "rgb(9, 105, 218)"));
  assert.ok(!sameColor("#cccccc", "#ffffff"));
});

test("visibility verdict flags low contrast", () => {
  const good = evaluateVisibility("#ffe500", "#000000", "#000000", 3);
  assert.equal(good.pass, true);
  assert.equal(good.level, "AAA");
  const bad = evaluateVisibility("#cccccc", "#ffffff", "#ffffff", 1);
  assert.equal(bad.pass, false);
  assert.equal(bad.level, "FAIL");
});

test("ring geometry expands and detects clipping/overlap", () => {
  const ring = ringRect({ x: 100, y: 100, width: 80, height: 40 }, 3, 2);
  assert.ok(ring.x < 100 && ring.y < 100);
  assert.ok(clipFraction(ring, { x: 0, y: 0, width: 120, height: 120 }) > 0);
  const blocker = { x: ring.x + ring.width * 0.2, y: ring.y, width: ring.width * 0.5, height: ring.height };
  assert.ok(coveredFraction(ring, [blocker]) > 0.2);
  const report = measureOcclusion(ring, null, [blocker]);
  assert.equal(report.occluded, true);
  assert.notEqual(report.severity, "none");
  const clear = measureOcclusion(ring, null, [{ x: 0, y: 0, width: 1, height: 1 }]);
  assert.equal(clear.occluded, false);
});
