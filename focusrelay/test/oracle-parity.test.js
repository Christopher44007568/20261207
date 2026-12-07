import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { FocusRelay, VirtualAnnouncer, VirtualFocusSink, decideFocus } from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.join(here, "..", "..", "testdata", "scenarios", "focus-relay-20261207.json");
const scenario = JSON.parse(readFileSync(fixturePath, "utf8"));

test("JS decisions match the Go oracle for every replayable step", () => {
  for (const step of scenario.steps) {
    // Each fixture step already records the previous focus used by the Go
    // oracle, so pure-function parity compares identical inputs directly.
    const decision = decideFocus(step);
    assert.equal(decision.behavior, step.expect.behavior, `step ${step.seq} behavior`);
    assert.equal(decision.focusId, step.expect.focusId, `step ${step.seq} focusId`);
    assert.equal(decision.announced, step.expect.announced, `step ${step.seq} announced`);
    assert.equal(decision.announce, step.expect.announce, `step ${step.seq} announce text`);
    assert.equal(decision.finalFocusCount, step.expect.finalFocusCount,
      `step ${step.seq} finalFocusCount`);
  }
});

test("FocusRelay replays the fixture with one final focus per live step", () => {
  const announcer = new VirtualAnnouncer();
  const sink = new VirtualFocusSink();
  const relay = new FocusRelay({
    announcer,
    focusSink: sink,
    initialFocusId: scenario.initial.focusId,
  });
  relay.beginRun(scenario.steps[0].runId);

  for (const step of scenario.steps) {
    if (step.runId && step.runId !== relay.activeRunId && !step.stale) {
      relay.beginRun(step.runId);
    }
    const decision = relay.apply(step);
    assert.equal(decision.focusId, step.expect.focusId, `step ${step.seq} relay focus`);
  }

  const liveSteps = scenario.steps.filter((step) => !step.stale).length;
  assert.equal(relay.metrics.applied, liveSteps);
  assert.equal(relay.metrics.staleIgnored, 1);
  assert.equal(relay.metrics.failedReturned, 2);
  assert.equal(announcer.messages.length, relay.metrics.announcements);
  assert.ok(relay.metrics.focusChanges <= liveSteps, "one final focus per step at most");
});

test("no live step ever resolves to an empty or page-top focus", () => {
  for (const step of scenario.steps) {
    const decision = decideFocus(step);
    if (!decision.stale) {
      assert.ok(decision.focusId, `step ${step.seq} must name a control`);
      assert.notEqual(decision.focusId, "page-top");
      assert.notEqual(decision.focusId, "body");
    }
  }
});

test("every non-stale step explains the change to screen readers", () => {
  for (const step of scenario.steps) {
    const decision = decideFocus(step);
    if (decision.stale) {
      assert.equal(decision.announce, "");
    } else {
      assert.ok(decision.announce.length > 0, `step ${step.seq} needs an explanation`);
      assert.match(decision.announce, /焦点/);
    }
  }
});
