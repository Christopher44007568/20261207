// recorder.js — read-only instrumentation for the live event.
// The recorder only observes: it snapshots composedPath() and records
// business-listener invocations. It never calls stopPropagation /
// preventDefault / stopImmediatePropagation and never retains the live Event
// object (only a plain-data snapshot).

import { FORMAT, SCHEMA_VERSION } from "./path-model.js";

const PHASE_NAMES = ["NONE", "CAPTURING", "AT_TARGET", "BUBBLING"];
let sessionCounter = 0;

const nodeKeys = new WeakMap();
let domKeyCounter = 0;

function domKey(node) {
  if (!node) return "none";
  let key = nodeKeys.get(node);
  if (!key) {
    domKeyCounter += 1;
    key = `dom-${domKeyCounter}`;
    nodeKeys.set(node, key);
  }
  return key;
}

/** Stable semantic id for the fixed fixture nodes along the path. */
export function semanticNodeId(node) {
  if (node === window) return "n-win";
  if (node === document) return "n-doc";
  if (node instanceof ShadowRoot) return "n-root";
  if (node && node.nodeType === 1) {
    if (node.tagName === "SLOT") return "n-slot";
    if (node.id === "debugHost" || node.hasAttribute?.("data-dbg-host")) return "n-host";
    if (node.id === "outerAncestor") return "n-outer";
    if (node.id === "triggerBtn") return "n-target";
    const dataNode = node.getAttribute?.("data-node");
    if (dataNode) return `n-${dataNode}`;
    if (node.classList?.contains("sdd-slot-shell")) return "n-slot-shell";
    if (node.classList?.contains("sdd-wrap")) return "n-wrap";
  }
  return null;
}

export function describeLabel(node) {
  if (node === window) return "window";
  if (node === document) return "#document";
  if (node instanceof ShadowRoot) {
    return `#shadow-root(${node.host?.id || node.host?.tagName?.toLowerCase() || "host"})`;
  }
  if (node && node.nodeType === 1) {
    let label = node.tagName.toLowerCase();
    if (node.id) label += `#${node.id}`;
    const dataNode = node.getAttribute?.("data-node");
    if (dataNode) label += `[${dataNode}]`;
    if (node.tagName === "SLOT" && node.getAttribute("name")) label += `[name=${node.getAttribute("name")}]`;
    return label;
  }
  return String(node);
}

function kindOf(node, index) {
  if (index === 0) return "target";
  if (node.tagName === "SLOT") return "slot";
  if (node instanceof ShadowRoot) return "shadow-root";
  if (node && node.nodeType === 1) {
    if (node.id === "debugHost" || node.hasAttribute?.("data-dbg-host") || node.shadowRoot) return "host";
    const root = node.getRootNode?.();
    if (root instanceof ShadowRoot) return "shadow-inner";
    if (node === document.documentElement || node.tagName === "BODY" || node.id === "outerAncestor") return "light-ancestor";
  }
  if (node === document) return "document";
  if (node === window) return "window";
  return "light-ancestor";
}

function snapshotEvent(event) {
  return {
    type: event.type,
    isTrusted: Boolean(event.isTrusted),
    bubbles: Boolean(event.bubbles),
    cancelable: Boolean(event.cancelable),
    composed: Boolean(event.composed),
    defaultPrevented: Boolean(event.defaultPrevented),
    detail: safeDetail(event.detail),
    timeStamp: event.timeStamp,
  };
}

function safeDetail(detail) {
  if (detail == null) return null;
  try {
    return JSON.parse(JSON.stringify(detail));
  } catch {
    return { note: "detail 不可序列化" };
  }
}

export function buildPathSnapshot(event) {
  const composed = typeof event.composedPath === "function" ? event.composedPath() : [];
  return composed.map((node, index) => {
    const kind = kindOf(node, index);
    const id = semanticNodeId(node) || `n-path-${index}`;
    const meta = {
      id,
      kind,
      label: describeLabel(node),
      tree: kind === "slot" || kind === "shadow-root" || kind === "shadow-inner" ? "shadow" : "light",
      index,
      domKey: domKey(node),
    };
    if (kind === "slot" && typeof node.assignedElements === "function") {
      const assigned = node.assignedElements().map(describeLabel);
      if (assigned.length) meta.assigned = assigned;
      meta.slotName = node.getAttribute("name") || "default";
    }
    if (kind === "shadow-root") meta.mode = node.mode || "open";
    if (kind === "host" && node.shadowRoot) meta.shadowMode = node.shadowRoot.mode || "open";
    return meta;
  });
}

export function createRecorder() {
  const business = [];
  const listeners = { capture: [], trace: [] };
  // Map each tracked click Event to its capture context. Scoping invocations
  // to the exact Event keeps nested/re-entrant dispatches (e.g. the toolbar
  // button dispatching a fixture click inside its own click handler) and
  // debugger-chrome clicks that bubble to document/window from polluting a
  // fixture capture's trace.
  const contexts = new WeakMap();
	let captureFilter = null;

  function emit(channel, payload) {
    for (const fn of listeners[channel] || []) {
      try {
        fn(payload);
      } catch (err) {
        console.error("[slot-debug] listener callback failed", err);
      }
    }
  }

  function onWindowCapture(event) {
    if (event.type !== "click") return;
    if (captureFilter && !captureFilter(event)) return;
    const path = buildPathSnapshot(event);
    const session = {
      id: `sess-${Date.now().toString(36)}-${(sessionCounter += 1)}`,
      format: FORMAT,
      schemaVersion: SCHEMA_VERSION,
      createdAt: new Date().toISOString(),
      source: "live",
      taskNo: null,
      scenarioId: "full-bubble",
      event: snapshotEvent(event),
      path,
      listeners: business.map((b, i) => ({
        id: b.id,
        name: b.name,
        nodeId: b.nodeId,
        phase: b.phase || "bubble",
        orderIndex: i,
        replayAction: "pass",
      })),
      originalOrder: business.map((b) => b.id),
      trace: [],
    };
    contexts.set(event, { session, seq: 0 });
    emit("capture", session);
  }

  return {
    on(event, fn) {
      if (listeners[event]) listeners[event].push(fn);
      return () => {
        const arr = listeners[event];
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      };
    },
    /** Install the outermost read-only capture probe. Call once at boot. */
    install(filter) {
      if (typeof filter === "function") captureFilter = filter;
      window.addEventListener("click", onWindowCapture, true);
    },
    /**
     * Register a real business listener on a fixture node. The DOM listener
     * is wrapped so every invocation is recorded in the active capture.
     * Registration order is the canonical original listener order.
     */
    registerBusiness(desc) {
      const phase = desc.phase || "bubble";
      const wrapper = (event) => {
        const ctx = contexts.get(event);
        if (!ctx) return;
        const eventPhase = PHASE_NAMES[event.eventPhase] || "UNKNOWN";
        let note = "";
        if (typeof desc.handler === "function") {
          try {
            note = desc.handler(event) || "";
          } catch (err) {
            note = `处理器异常：${err.message}`;
          }
        }
        ctx.seq += 1;
        const entry = {
          seq: ctx.seq,
          kind: "business",
          listenerId: desc.id,
          phase,
          eventPhase,
          nodeId: desc.nodeId,
          nodeLabel: describeLabel(desc.node),
          targetLabel: describeLabel(event.target),
          currentLabel: describeLabel(event.currentTarget),
          note,
          defaultPrevented: Boolean(event.defaultPrevented),
          ts: Math.round(performance.now()),
        };
        ctx.session.trace.push(entry);
        emit("trace", { session: ctx.session, entry });
      };
      desc.node.addEventListener("click", wrapper, phase === "capture");
      business.push({ ...desc, phase });
      return desc.id;
    },
    get businessCount() {
      return business.length;
    },
  };
}
