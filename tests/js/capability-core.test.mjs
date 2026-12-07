import assert from "node:assert/strict";
import test from "node:test";

import {
  CAPABILITIES,
  STATUS,
} from "../../web/js/definitions.js";
import {
  CapabilityStore,
  GuidePreferences,
  TransactionScope,
  createPageIdentity,
} from "../../web/js/capability-store.js";
import { CapabilityGuideController } from "../../web/js/guide-controller.js";

function pageIdentity() {
  return createPageIdentity({
    locationRef: {
      origin: "http://localhost:8090",
      pathname: "/",
      href: "http://localhost:8090/",
    },
    cryptoRef: {
      randomUUID: () => "00000000-0000-4000-8000-000000000001",
    },
  });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

class FakeAdapter {
  calls = 0;
  cancellations = 0;
  contexts = [];

  constructor(requestFactory) {
    this.requestFactory = requestFactory;
  }

  async detectCapability() {
    return { status: STATUS.PENDING, reason: "需要用户申请" };
  }

  requestCapability(capabilityId, context) {
    this.calls += 1;
    this.contexts.push({ capabilityId, context });
    return this.requestFactory(capabilityId, context);
  }

  async cancelCapability() {
    this.cancellations += 1;
  }
}

function makeController(adapter) {
  const store = new CapabilityStore();
  const identity = pageIdentity();
  const controller = new CapabilityGuideController({ store, adapter, pageIdentity: identity });
  return { store, identity, controller };
}

test("store emits only the capability that changed", () => {
  const store = new CapabilityStore();
  const events = [];
  store.subscribe((event) => events.push(event));

  assert.equal(store.setStatus("clipboard", STATUS.AVAILABLE, { reason: "已授权" }), true);
  assert.equal(events.length, 1);
  assert.equal(events[0].capabilityId, "clipboard");
  assert.equal(events[0].item.status, STATUS.AVAILABLE);

  assert.equal(store.setStatus("clipboard", STATUS.AVAILABLE, { reason: "已授权" }), false);
  assert.equal(events.length, 1);
  assert.equal(store.get("notifications").status, STATUS.PENDING);
});

test("manual guide dismissal persists for the page key", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const preferences = new GuidePreferences(storage, "http://localhost:8090/");
  assert.equal(preferences.isDismissed(), false);
  preferences.dismiss();
  assert.equal(preferences.isDismissed(), true);
});

test("confirmed request updates one item and disposes transaction listeners", async () => {
  let captured;
  const adapter = new FakeAdapter((_capabilityId, context) => {
    captured = context;
    context.signal.addEventListener("abort", () => {}, { once: true });
    return Promise.resolve({ status: STATUS.AVAILABLE, reason: "已授权" });
  });
  const { store, controller } = makeController(adapter);

  const result = await controller.request("clipboard");
  assert.equal(result.code, "resolved");
  assert.equal(store.get("clipboard").status, STATUS.AVAILABLE);
  assert.equal(store.get("notifications").status, STATUS.PENDING);
  assert.equal(controller.operations().length, 0);
  assert.equal(captured.signal.aborted, true);
});

test("duplicate clicks reuse the pending transaction", async () => {
  const pending = deferred();
  const adapter = new FakeAdapter(() => pending.promise);
  const { controller } = makeController(adapter);

  const first = controller.request("notifications");
  const second = await controller.request("notifications");
  assert.equal(second.code, "already_pending");
  assert.equal(adapter.calls, 1);
  pending.resolve({ status: STATUS.AVAILABLE, reason: "已授权" });
  await first;
});

test("timeout remains undoable while the user continues with another item", async () => {
  const secondRequest = deferred();
  let calls = 0;
  const adapter = new FakeAdapter((capabilityId) => {
    calls += 1;
    if (capabilityId === "orientation") {
      return Promise.resolve({
        status: STATUS.PENDING,
        timedOut: true,
        diagnostic: [{ code: "orientation_event_timeout" }],
      });
    }
    return secondRequest.promise;
  });
  const { store, controller } = makeController(adapter);

  const timedOut = await controller.request("orientation");
  assert.equal(timedOut.code, "timeout");
  assert.equal(controller.operations().length, 1);

  const continued = controller.request("notifications");
  assert.equal(controller.operations().length, 2);
  assert.equal(
    controller.operations().find((operation) => operation.capabilityId === "orientation").undoable,
    true,
  );

  const undone = controller.undo(timedOut.operation.id);
  assert.equal(undone.ok, true);
  assert.equal(store.get("orientation").status, STATUS.PENDING);
  assert.equal(controller.operations().some((operation) => operation.capabilityId === "notifications"), true);
  assert.equal(controller.operations().length, 1);
  assert.equal(adapter.cancellations, 1);

  secondRequest.resolve({ status: STATUS.AVAILABLE, reason: "已授权" });
  await continued;
});

test("stale page results are discarded and cannot mutate current state", async () => {
  const pending = deferred();
  const adapter = new FakeAdapter(() => pending.promise);
  const { store, controller } = makeController(adapter);

  const request = controller.request("fullscreen");
  await Promise.resolve();
  controller.dispose("page_changed");
  assert.equal(adapter.contexts[0].context.signal.aborted, true);
  pending.resolve({ status: STATUS.AVAILABLE, reason: "late result" });
  const result = await request;
  assert.equal(result.code, "stale");
  assert.equal(store.get("fullscreen").status, STATUS.PENDING);
});

test("a denied capability is not requested again", async () => {
  const adapter = new FakeAdapter(() =>
    Promise.resolve({ status: STATUS.DENIED, reason: "用户拒绝" }),
  );
  const { controller } = makeController(adapter);
  await controller.request("clipboard");
  const retry = await controller.request("clipboard");
  assert.equal(retry.code, "denied_use_alternative");
  assert.equal(adapter.calls, 1);
});

test("transaction scope releases every registered listener", () => {
  const scope = new TransactionScope({ pageId: "page_1", name: "test" });
  const cleanup = [];
  scope.track(() => cleanup.push("permission-status"));
  scope.track(() => cleanup.push("fullscreen-change"));
  assert.equal(scope.listenerCount, 2);
  scope.dispose("settled");
  assert.equal(scope.listenerCount, 0);
  assert.deepEqual(cleanup, ["fullscreen-change", "permission-status"]);
  assert.equal(scope.signal.aborted, true);
});

test("page identity includes a unique request-bound page id", () => {
  const identity = pageIdentity();
  assert.match(identity.id, /^page_/);
  assert.equal(identity.pageKey, "http://localhost:8090/");
  assert.equal(CAPABILITIES.length, 4);
});
