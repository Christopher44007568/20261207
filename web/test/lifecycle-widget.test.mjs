import assert from "node:assert/strict";
import { installDomStub, FakeElement } from "./dom-stub.mjs";

const { mainWindow, mainDocument, observerLog } = installDomStub();
globalThis.HTMLElement = class extends FakeElement {
  attachShadow() {
    this.shadowCount = (this.shadowCount ?? 0) + 1;
    return new FakeElement("shadow-root");
  }
};

const { LifecycleWidget } = await import("../lifecycle-widget.js");
const { LifecycleDiagnostics } = await import("../diagnostics.js");

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const pending = (id) =>
  LifecycleDiagnostics.entries.filter(
    (e) => e.instanceId === id && e.releasedAt === null && e.id !== -1
  );
const released = (id) =>
  LifecycleDiagnostics.entries.filter(
    (e) => e.instanceId === id && e.releasedAt !== null && e.id !== -1
  );

function makeWidget() {
  const el = new LifecycleWidget();
  const page = new FakeElement("section");
  page.dataset.page = "alpha";
  const status = new FakeElement("span");
  page.querySelector = () => status;
  el.closest = () => page;
  el._ownerDocument = mainDocument;
  return { el, status };
}

// 1. connect: acquires 2 listeners + 2 timers + 2 observers, one-time init.
const { el, status } = makeWidget();
mainDocument.body.append(el);
el.connectedCallback();
assert.equal(pending(el.instanceId).length, 6, "connect acquires 6 resources");
assert.equal(el.shadowCount, 1, "shadow initialized once");
assert.match(status.textContent, /已连接/);

// 2. synchronous move: disconnect+connect keeps ownership, no re-init.
el.disconnectedCallback();
el.connectedCallback();
await flush();
assert.equal(pending(el.instanceId).length, 6, "move keeps resources");
assert.equal(released(el.instanceId).length, 0, "move releases nothing");
assert.equal(el.shadowCount, 1, "move does not re-run one-time init");

// 3. real disconnect: everything released per instance.
const intervalId = [...mainWindow.timers.entries()].find(
  ([, t]) => t.kind === "interval"
)[0];
el.remove();
el.disconnectedCallback();
await flush();
assert.equal(pending(el.instanceId).length, 0, "disconnect releases all");
assert.equal(released(el.instanceId).length, 6);
assert.ok(
  released(el.instanceId).every((e) => e.releaseReason === "disconnect"),
  "release reason recorded"
);
assert.ok(
  observerLog.every((o) => o.observer.disconnectCount >= 1),
  "observers disconnected"
);

// 4. stale timer must not touch the DOM.
status.textContent = "新页面内容";
mainWindow.fireTimer(intervalId);
assert.equal(status.textContent, "新页面内容", "stale timer cannot write DOM");

// 5. reconnect: fresh generation, init still ran only once.
mainDocument.body.append(el);
el.connectedCallback();
assert.equal(pending(el.instanceId).length, 6, "reconnect re-acquires");
assert.equal(el.shadowCount, 1, "reconnect does not re-init");

// 6. adopt into another document: old-document resources released.
const iframeWindow = new mainWindow.constructor();
const iframeDocument = new mainDocument.constructor(iframeWindow);
el.remove();
el.disconnectedCallback();
iframeDocument.adoptNode(el);
el.adoptedCallback(mainDocument, iframeDocument);
assert.ok(
  released(el.instanceId).some((e) => e.releaseReason?.startsWith("adopt:")),
  "adopt releases old-document resources"
);
iframeDocument.body.append(el);
el.connectedCallback();
assert.equal(el.ownerDocument, iframeDocument);
assert.equal(pending(el.instanceId).length, 6, "re-acquired in new document");

// 7. server-replayed timeout: ownership check decides.
const armedId = el._armedTimeoutId;
assert.equal(
  el.handleReplayedTimeout({ id: armedId, instanceId: el.instanceId }),
  true,
  "live instance accepts its replay"
);
el.remove();
el.disconnectedCallback();
await flush();
assert.equal(
  el.handleReplayedTimeout({ id: armedId, instanceId: el.instanceId }),
  false,
  "disconnected instance drops replay"
);
assert.ok(
  LifecycleDiagnostics.entries.some((e) => e.label?.includes("dropped stale replay")),
  "dropped replay recorded in diagnostics"
);

// 8. leak check: cleaned instance has no leaks; a leaked one is located.
const alive = new Set(
  [...LifecycleWidget.registry.values()]
    .filter((w) => w.isConnected)
    .map((w) => w.instanceId)
);
assert.equal(LifecycleDiagnostics.leaks(alive).length, 0, "no leaks after cleanup");

const leaky = makeWidget().el;
mainDocument.body.append(leaky);
leaky.connectedCallback();
leaky.remove(); // never runs disconnectedCallback -> simulates a leak
const leaks = LifecycleDiagnostics.leaks(alive);
assert.ok(
  leaks.some((e) => e.instanceId === leaky.instanceId),
  "diagnostics locate unreleased resources by instance"
);

console.log("lifecycle-widget: all 8 scenario groups passed");
