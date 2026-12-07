import test from "node:test";
import assert from "node:assert/strict";
import { FocusRelay, VirtualAnnouncer, VirtualFocusSink } from "../src/index.js";

function region(id, priority, order, controls) {
  return {
    id,
    kind: id,
    priority,
    order,
    fallbackId: `${id}-container`,
    controls: [
      ...controls,
      { id: `${id}-container`, kind: "region", label: `${id} container`,
        focusable: true, regionId: id, isContainer: true },
    ],
  };
}

function control(id, kind, label, regionId) {
  return { id, kind, label, focusable: true, regionId: regionId };
}

function baseTree() {
  return [
    region("nav", 1, 1, [
      control("nav-a", "link", "nav link A", "nav"),
    ]),
    region("list", 2, 2, [
      control("list-a", "listitem", "list item A", "list"),
      control("list-b", "listitem", "list item B", "list"),
    ]),
    region("form", 3, 3, [
      control("form-a", "textbox", "form input A", "form"),
    ]),
  ];
}

test("retargeting creates an independent run identity and fences stale updates", () => {
  const announcer = new VirtualAnnouncer();
  const sink = new VirtualFocusSink();
  const relay = new FocusRelay({
    announcer,
    focusSink: sink,
    initialFocusId: "nav-a",
  });
  const firstRun = relay.beginRun("run-1");

  relay.apply({
    runId: firstRun,
    op: "filter",
    triggerId: "nav-a",
    updatedRegions: ["list"],
    previousFocusId: "nav-a",
    regionsBefore: baseTree(),
    regionsAfter: baseTree(),
  });

  const secondRun = relay.beginRun("run-2");
  assert.notEqual(secondRun, firstRun);

  const stale = relay.apply({
    runId: firstRun,
    op: "filter",
    updatedRegions: ["form"],
    previousFocusId: relay.focusId,
    regionsBefore: baseTree(),
    regionsAfter: baseTree(),
  });
  assert.equal(stale.stale, true);
  assert.equal(stale.finalFocusCount, 0);
  assert.equal(relay.metrics.staleIgnored, 1);
  assert.equal(sink.history.at(-1)?.controlId, "list-a");
});

test("batched multi-region updates settle on exactly one final focus", () => {
  const announcer = new VirtualAnnouncer();
  const sink = new VirtualFocusSink();
  const relay = new FocusRelay({
    announcer,
    focusSink: sink,
    initialFocusId: "nav-a",
  });
  relay.beginRun("run-batch");

  const before = baseTree();
  const afterNav = baseTree();
  afterNav[0].controls.push(control("nav-b", "link", "nav link B", "nav"));
  const afterList = baseTree();
  afterList[1].controls.push(control("list-c", "listitem", "list item C", "list"));

  relay.queueUpdate({
    runId: "run-batch",
    op: "batch_update",
    updatedRegions: ["nav"],
    previousFocusId: "nav-a",
    regionsBefore: before,
    regionsAfter: afterNav,
  });
  relay.queueUpdate({
    runId: "run-batch",
    op: "batch_update",
    updatedRegions: ["list"],
    previousFocusId: "nav-a",
    regionsBefore: before,
    regionsAfter: afterList,
  });

  const decision = relay.flushBatch();
  assert.ok(decision);
  assert.equal(decision.finalFocusCount, 1);
  assert.equal(sink.history.length, 1, "flush moves focus once regardless of region count");
  assert.equal(decision.regionId, "nav", "highest priority region wins arbitration");
});

test("a failure inside a batch returns focus to the triggering control", () => {
  const announcer = new VirtualAnnouncer();
  const sink = new VirtualFocusSink();
  const relay = new FocusRelay({
    announcer,
    focusSink: sink,
    initialFocusId: "form-a",
  });
  relay.beginRun("run-fail");
  const tree = baseTree();

  relay.queueUpdate({
    runId: "run-fail",
    op: "filter",
    triggerId: "form-a",
    updatedRegions: ["list"],
    previousFocusId: "form-a",
    regionsBefore: tree,
    regionsAfter: tree,
  });
  relay.queueUpdate({
    runId: "run-fail",
    op: "save_failed",
    triggerId: "form-a",
    updatedRegions: ["form"],
    previousFocusId: "form-a",
    regionsBefore: tree,
    regionsAfter: tree,
  });

  const decision = relay.flushBatch();
  assert.equal(decision.behavior, "return_trigger");
  assert.equal(decision.focusId, "form-a");
  assert.match(decision.announce, /保存失败/);
});

test("removed control relocates to nearest same-kind region, never the top", () => {
  const announcer = new VirtualAnnouncer();
  const sink = new VirtualFocusSink();
  const relay = new FocusRelay({
    announcer,
    focusSink: sink,
    initialFocusId: "list-b",
  });
  relay.beginRun("run-remove");

  const before = baseTree();
  const after = baseTree();
  after[1].controls = after[1].controls.filter((item) => item.id !== "list-b");

  const decision = relay.apply({
    runId: "run-remove",
    op: "remove_control",
    updatedRegions: ["list"],
    previousFocusId: "list-b",
    regionsBefore: before,
    regionsAfter: after,
  });

  assert.equal(decision.behavior, "nearest_same_kind");
  assert.notEqual(decision.focusId, "list-b");
  assert.ok(decision.announce.includes("已被移除"));
  assert.equal(relay.focusId, decision.focusId);
});
