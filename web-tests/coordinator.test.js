import test from "node:test";
import assert from "node:assert/strict";

import {
  Owner,
  State,
  nestedAtBottom,
  resolveOwner,
  validateEnvironment,
} from "../internal/server/web/js/coordinator.js";
import { RefreshCoordinator } from "../internal/server/web/js/refresh-coordinator.js";

function environment(overrides = {}) {
  return {
    pageScrollTop: 0,
    nestedScrollTop: 0,
    nestedScrollHeight: 900,
    nestedClientHeight: 400,
    inputFocused: false,
    composing: false,
    target: "following",
    ...overrides,
  };
}

function context(id = "req-a", target = "following") {
  return {
    requestId: id,
    target,
    filter: "",
    trigger: "gesture",
    startedAt: 123,
  };
}

test("environment validation rejects missing prerequisites instead of defaulting", () => {
  const missing = environment();
  delete missing.nestedScrollTop;
  assert.equal(validateEnvironment(missing).ok, false);
  assert.equal(validateEnvironment({ ...environment(), target: "" }).reason, "missing:target");
  assert.equal(validateEnvironment(null).reason, "missing-snapshot");

  const coordinator = new RefreshCoordinator();
  coordinator.setEnvironment(missing);
  assert.equal(coordinator.state, State.NEEDS_RESYNC);
  assert.equal(coordinator.environment, null);
});

test("boundary rule gives nested scroll, page, input, and pull clear owners", () => {
  assert.equal(resolveOwner(environment({ nestedScrollTop: 120 }), 1).owner, Owner.NESTED);
  assert.equal(resolveOwner(environment({ pageScrollTop: 40 }), 1).owner, Owner.PAGE);
  assert.equal(resolveOwner(environment({ inputFocused: true }), 1).owner, Owner.BLOCKED_INPUT);
  assert.equal(resolveOwner(environment(), 1).owner, Owner.REFRESH);
  assert.equal(resolveOwner(environment({ nestedScrollTop: 200 }), -1).owner, Owner.NESTED);
  assert.equal(nestedAtBottom(environment({ nestedScrollTop: 500 })), true);
  assert.equal(resolveOwner(environment({ nestedScrollTop: 500 }), -1).owner, Owner.PAGE);
});

test("pull is only created when the effective distance reaches the threshold", () => {
  const coordinator = new RefreshCoordinator();
  coordinator.setEnvironment(environment());
  assert.equal(coordinator.beginGesture({ startY: 100, context: context() }).ok, true);

  coordinator.moveGesture(160);
  assert.equal(coordinator.state, State.PULLING);
  assert.equal(coordinator.pullDistance, 37.2);

  const event = coordinator.endGesture();
  assert.equal(event.action, "restore");
  assert.equal(event.reason, "below-threshold");
  assert.equal(coordinator.operations.size, 0);
});

test("a completed pull freezes the original operation context", () => {
  const coordinator = new RefreshCoordinator();
  coordinator.setEnvironment(environment());
  const original = context("req-long", "following");
  coordinator.beginGesture({ startY: 40, context: original });
  coordinator.moveGesture(260);
  const event = coordinator.endGesture();

  assert.equal(event.action, "refresh");
  assert.equal(event.operation.context.requestId, "req-long");
  assert.equal(event.operation.context.target, "following");
  assert.equal(Object.isFrozen(event.operation.context), true);
  assert.equal(coordinator.state, State.REFRESHING);

  coordinator.setEnvironment(environment({ target: "nearby" }));
  const completion = coordinator.completeOperation("req-long");
  assert.equal(completion.context.target, "following");
  assert.equal(completion.context.requestId, "req-long");
  assert.equal(coordinator.state, State.IDLE);
});

test("input ownership blocks pull while preserving nested gesture tracking", () => {
  const coordinator = new RefreshCoordinator();
  coordinator.setEnvironment(environment({ inputFocused: true }));
  coordinator.beginGesture({ startY: 10, context: context() });
  const routed = coordinator.moveGesture(140);
  assert.equal(routed.owner, Owner.BLOCKED_INPUT);
  assert.equal(coordinator.pullDistance, 0);
  assert.equal(coordinator.endGesture().action, "none");
});

test("drag cancellation restores the captured baseline", () => {
  const coordinator = new RefreshCoordinator();
  const baseline = environment({ pageScrollTop: 0, nestedScrollTop: 0 });
  coordinator.setEnvironment(baseline);
  coordinator.beginGesture({ startY: 20, context: context() });
  coordinator.moveGesture(220);
  const event = coordinator.cancelGesture();
  assert.equal(event.action, "restore");
  assert.equal(event.canceled, true);
  assert.equal(event.baseline.pageScrollTop, 0);
  assert.equal(event.baseline.nestedScrollTop, 0);
});

test("hide aborts in-flight work and resume never invents a snapshot", () => {
  const coordinator = new RefreshCoordinator();
  coordinator.setEnvironment(environment());
  coordinator.beginGesture({ startY: 20, context: context("req-hide") });
  coordinator.moveGesture(260);
  coordinator.endGesture();

  const suspended = coordinator.suspend("page-hidden");
  assert.equal(coordinator.state, State.SUSPENDED);
  assert.equal(coordinator.environment, null);
  assert.deepEqual(suspended.abortedOperationIds, ["req-hide"]);
  assert.equal(coordinator.completeOperation("req-hide").ok, false);

  assert.equal(coordinator.resume(null).ok, false);
  assert.equal(coordinator.state, State.NEEDS_RESYNC);
  assert.equal(coordinator.environment, null);

  const valid = environment();
  assert.equal(coordinator.resume(valid).ok, true);
  assert.equal(coordinator.state, State.IDLE);
});

test("keyboard refresh has an explicit equivalent entry and immutable identity", () => {
  const coordinator = new RefreshCoordinator();
  coordinator.setEnvironment(environment());
  const keyboardContext = context("req-key", "discover");
  const event = coordinator.beginKeyboardRefresh(keyboardContext);
  assert.equal(event.ok, true);
  assert.equal(event.operation.trigger, "keyboard");
  assert.equal(event.context.requestId, "req-key");
  assert.equal(event.context.target, "discover");
  assert.equal(coordinator.state, State.REFRESHING);
  assert.equal(coordinator.beginGesture({ startY: 1, context: context("second") }).ok, false);

  coordinator.suspend("page-hidden");
  assert.equal(coordinator.beginKeyboardRefresh(keyboardContext).ok, false);
});

test("missing operation context is rejected rather than filled with defaults", () => {
  const coordinator = new RefreshCoordinator();
  coordinator.setEnvironment(environment());
  const event = coordinator.beginGesture({ startY: 10, context: { target: "following" } });
  assert.equal(event.ok, false);
  assert.equal(event.reason, "missing:requestId");
});
