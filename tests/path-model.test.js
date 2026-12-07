import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  SCHEMA_VERSION,
  compareVersions,
  versionReport,
  migrateV1ToV2,
  normalizeBundle,
  isValidPermutation,
  moveOrderItem,
  moveOrderIndex,
  ordersEqual,
  buildReplayPlan,
  summarizeSession,
} from "../web/js/path-model.js";

const here = dirname(fileURLToPath(import.meta.url));
const legacyFixture = JSON.parse(
  readFileSync(join(here, "..", "internal", "server", "testdata", "old-session-v1.json"), "utf8"),
);

function makeLiveSession() {
  const path = [
    { id: "n-target", kind: "target", label: "button#triggerBtn", tree: "light" },
    { id: "n-slot", kind: "slot", label: "slot", tree: "shadow", landmark: true },
    { id: "n-shell", kind: "shadow-inner", label: "div.slot-shell", tree: "shadow" },
    { id: "n-wrap", kind: "shadow-inner", label: "div.shadow-wrap", tree: "shadow" },
    { id: "n-root", kind: "shadow-root", label: "#shadow-root", tree: "shadow", landmark: true },
    { id: "n-host", kind: "host", label: "slot-debug-host#debugHost", tree: "light", landmark: true },
    { id: "n-outer", kind: "light-ancestor", label: "div#outerAncestor", tree: "light" },
    { id: "n-doc", kind: "document", label: "#document", tree: "light" },
    { id: "n-win", kind: "window", label: "window", tree: "light" },
  ];
  const ids = ["L-target", "L-slot", "L-root", "L-host", "L-outer", "L-doc", "L-win"];
  const nodeFor = {
    "L-target": "n-target",
    "L-slot": "n-slot",
    "L-root": "n-root",
    "L-host": "n-host",
    "L-outer": "n-outer",
    "L-doc": "n-doc",
    "L-win": "n-win",
  };
  const listeners = ids.map((id, i) => ({
    id,
    name: `${id} listener`,
    nodeId: nodeFor[id],
    phase: "bubble",
    orderIndex: i,
    replayAction: "pass",
  }));
  return {
    format: "slot-bubble-debug",
    schemaVersion: SCHEMA_VERSION,
    source: "live",
    event: { type: "click", bubbles: true, composed: true, defaultPrevented: false },
    path,
    listeners,
    originalOrder: [...ids],
    trace: ids.map((id, i) => ({ seq: i + 1, listenerId: id, phase: "bubble" })),
  };
}

test("compareVersions handles numeric and dotted strings", () => {
  assert.equal(compareVersions("1", "2"), -1);
  assert.equal(compareVersions(2, 1), 1);
  assert.equal(compareVersions("v2.0", "2"), 0);
  assert.equal(compareVersions("1.9", "2.0"), -1);
});

test("versionReport describes legacy migration and newer rejection", () => {
  const old = versionReport(1, 2, true);
  assert.equal(old.relation, "older");
  assert.equal(old.compatible, true);
  assert.equal(old.migrated, true);
  const newer = versionReport(99, 2, false);
  assert.equal(newer.relation, "newer");
  assert.equal(newer.compatible, false);
});

test("migrateV1ToV2 converts the shipped legacy fixture", () => {
  const v2 = migrateV1ToV2(legacyFixture);
  assert.equal(v2.schemaVersion, 2);
  assert.equal(v2.source, "import");
  assert.equal(v2.sourceTaskNo, "OLD-SBD-20261120-007");
  assert.deepEqual(v2.originalOrder, [
    "L-target", "L-slot", "L-root", "L-host", "L-outer", "L-doc", "L-win",
  ]);
  const kinds = v2.path.map((n) => n.kind);
  assert.ok(kinds.includes("slot"));
  assert.ok(kinds.includes("shadow-root"));
  assert.ok(kinds.includes("host"));
  const slot = v2.path.find((n) => n.kind === "slot");
  assert.equal(slot.tree, "shadow");
  assert.deepEqual(slot.assigned, ["button#legacy-trigger"]);
  assert.equal(v2.listeners[0].id, "L-target");
  assert.equal(v2.trace[6].listenerId, "L-win");
});

test("normalizeBundle accepts envelopes and rejects unsupported versions", () => {
  const env = { bundle: legacyFixture };
  const res = normalizeBundle(env);
  assert.equal(res.sourceVersion, 1);
  assert.equal(res.versionCheck.migrated, true);
  assert.equal(res.bundle.schemaVersion, 2);
  assert.throws(() => normalizeBundle({ format: "slot-bubble-debug", version: 99 }), /新于/);
  assert.throws(() => normalizeBundle({ format: "slot-bubble-debug" }), /版本号/);
  assert.throws(() => normalizeBundle("{not json"), /JSON/);
});

test("order helpers produce valid permutations", () => {
  const ids = ["a", "b", "c"];
  assert.equal(isValidPermutation(["a", "b", "c"], ids), true);
  assert.equal(isValidPermutation(["a", "a", "c"], ids), false);
  assert.equal(isValidPermutation(["a", "c"], ids), false);
  assert.deepEqual(moveOrderItem(["a", "b", "c"], "c", -1), ["a", "c", "b"]);
  assert.deepEqual(moveOrderItem(["a", "b", "c"], "a", -1), ["a", "b", "c"]);
  assert.deepEqual(moveOrderIndex(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
  assert.equal(ordersEqual(["a", "b"], ["a", "b"]), true);
  assert.equal(ordersEqual(["a", "b"], ["b", "a"]), false);
});

test("replay invokes listeners in the adjusted order and never the original trace order", () => {
  const session = makeLiveSession();
  const adjusted = ["L-host", "L-slot", "L-target", "L-root", "L-outer", "L-doc", "L-win"];
  const plan = buildReplayPlan(session, adjusted, {});
  const invokes = plan.steps.filter((s) => s.kind === "invoke").map((s) => s.listenerId);
  assert.deepEqual(invokes, adjusted);
  assert.deepEqual(plan.executed, adjusted);
  assert.deepEqual(plan.skipped, []);
  // The live trace keeps the canonical registration order.
  assert.deepEqual(session.trace.map((e) => e.listenerId), session.originalOrder);
  const done = plan.steps.at(-1);
  assert.equal(done.kind, "done");
  assert.match(done.detail, /恢复为原始注册顺序/);
});

test("replay default order equals canonical order", () => {
  const session = makeLiveSession();
  const plan = buildReplayPlan(session, session.originalOrder, {});
  const invokes = plan.steps.filter((s) => s.kind === "invoke").map((s) => s.listenerId);
  assert.deepEqual(invokes, session.originalOrder);
});

test("simulated host stop blocks only outer downstream listeners not yet run", () => {
  const session = makeLiveSession();
  // Host moved to the front of the queue; canonical path index of host is 5,
  // outer/doc/win are downstream (6/7/8); slot/root/target are upstream.
  const order = ["L-host", "L-win", "L-doc", "L-outer", "L-root", "L-slot", "L-target"];
  const plan = buildReplayPlan(session, order, { simulateHostStop: true });
  const invokes = plan.steps.filter((s) => s.kind === "invoke").map((s) => s.listenerId);
  const skipped = plan.steps.filter((s) => s.kind === "skip").map((s) => s.listenerId);
  assert.ok(invokes.includes("L-host"));
  assert.ok(invokes.includes("L-target"));
  assert.ok(invokes.includes("L-slot"));
  assert.ok(invokes.includes("L-root"));
  assert.deepEqual([...skipped].sort(), ["L-doc", "L-outer", "L-win"]);
  assert.deepEqual([...plan.skipped].sort(), ["L-doc", "L-outer", "L-win"]);
  const blockStep = plan.steps.find((s) => s.kind === "block");
  assert.equal(blockStep.action, "stop");
});

test("listeners already queued before a stop still execute", () => {
  const session = makeLiveSession();
  // Document runs first (downstream of host), then host stop blocks the rest
  // of the outer chain but document already ran.
  const order = ["L-doc", "L-host", "L-win", "L-outer", "L-slot", "L-root", "L-target"];
  const plan = buildReplayPlan(session, order, { simulateHostStop: true });
  const invokes = plan.steps.filter((s) => s.kind === "invoke").map((s) => s.listenerId);
  assert.ok(invokes.includes("L-doc"));
  assert.ok(invokes.includes("L-host"));
  assert.ok(!invokes.includes("L-win"));
  assert.ok(!invokes.includes("L-outer"));
});

test("summarizeSession flags the three required landmarks", () => {
  const summary = summarizeSession(makeLiveSession());
  assert.equal(summary.hasSlot, true);
  assert.equal(summary.hasShadowRoot, true);
  assert.equal(summary.hasHost, true);
  assert.equal(summary.landmarkCount, 3);
  assert.equal(summary.listenerCount, 7);
});
