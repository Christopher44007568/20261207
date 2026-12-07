import { test } from "node:test";
import assert from "node:assert/strict";
import { nextAction, seqState, resolvedSeqs, ledgerSummary, formatErrorPoint, roundStatusLabel } from "../../web/js/round-engine.js";

const planned = [{ id: "a" }, { id: "b" }, { id: "c" }];
const op = (seq, status, extra = {}) => ({ seq, status, ...extra });

test("nextAction walks pending sequences in order", () => {
  const round = { status: "running", planned, ops: [] };
  assert.deepEqual(nextAction(round), { type: "op", seq: 1, retry: false });
  round.ops = [op(1, "ok")];
  assert.equal(nextAction(round).seq, 2);
  round.ops.push(op(2, "ok"), op(3, "ok"));
  assert.equal(nextAction(round).type, "done");
});

test("failed round surfaces the error point for recovery", () => {
  const ep = { seq: 2, code: "FOCUS_RING_OCCLUDED", reason: "被遮挡", coordinate: "links/b/outline/focus-cycle", attempt: 1 };
  const round = { status: "failed", planned, errorPoint: ep, ops: [op(1, "ok"), op(2, "error", { errorPoint: ep })] };
  const action = nextAction(round);
  assert.equal(action.type, "recover");
  assert.equal(action.seq, 2);
  assert.equal(formatErrorPoint(ep).includes("FOCUS_RING_OCCLUDED"), true);
  assert.equal(seqState(round, 2), "error");
});

test("after retry success the failed seq becomes resolved and cycle advances", () => {
  const round = {
    status: "running", planned, errorPoint: null, recovery: [{ strategy: "retry" }],
    ops: [op(1, "ok"), op(2, "error"), op(2, "ok", { attempt: 2 })],
  };
  assert.equal(seqState(round, 2), "ok");
  assert.deepEqual([...resolvedSeqs(round)].sort(), [1, 2]);
  assert.equal(nextAction(round).seq, 3);
});

test("skip marks the sequence resolved without an ok row", () => {
  const round = {
    status: "running", planned,
    ops: [op(1, "ok"), op(2, "error"), op(2, "skipped", { kind: "skip" }), op(3, "ok")],
  };
  assert.equal(seqState(round, 2), "skipped");
  assert.equal(nextAction(round).type, "done");
  const summary = ledgerSummary(round);
  assert.equal(summary.ok, 2);
  assert.equal(summary.error, 1);
  assert.equal(summary.skipped, 1);
});

test("summary counts diffs and recovery and labels status", () => {
  const round = {
    status: "recovered", recovery: [{}],
    ops: [op(1, "ok"), op(2, "error"), op(2, "ok")],
    diffs: [{ status: "open" }, { status: "done" }],
  };
  const s = ledgerSummary(round);
  assert.equal(s.recovery, 1);
  assert.equal(s.diffs, 2);
  assert.equal(s.openDiffs, 1);
  assert.equal(roundStatusLabel("recovered"), "失败后已恢复");
  assert.equal(roundStatusLabel("unknown"), "unknown");
});

test("empty round is done", () => {
  assert.equal(nextAction(null).type, "done");
  assert.equal(nextAction({ planned: [] }).type, "done");
});
