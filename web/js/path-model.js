// path-model.js — framework-free domain logic for the slot event bubble
// debugger. Shared by the browser UI and the Node unit tests. Nothing here
// touches the DOM, so the replay schedule is fully deterministic and testable.

export const FORMAT = "slot-bubble-debug";
export const SCHEMA_VERSION = 2;
export const LEGACY_VERSION = 1;

export const PATH_KIND_META = {
  target: { role: "目标节点（被分配的事件目标）", landmark: false, tree: "light" },
  slot: { role: "插槽分配节点 <slot>", landmark: true, tree: "shadow" },
  "shadow-inner": { role: "Shadow 内部节点", landmark: false, tree: "shadow" },
  "shadow-root": { role: "Shadow Root", landmark: true, tree: "shadow" },
  host: { role: "宿主元素 <slot-debug-host>", landmark: true, tree: "light" },
  "light-ancestor": { role: "宿主外层祖先", landmark: false, tree: "light" },
  document: { role: "Document", landmark: false, tree: "light" },
  window: { role: "Window", landmark: false, tree: "light" },
};

export const LANDMARK_KINDS = ["slot", "shadow-root", "host"];

export const PHASE_LABELS = {
  capture: "捕获阶段",
  target: "目标阶段",
  bubble: "冒泡阶段",
};

export function phaseLabel(phase) {
  return PHASE_LABELS[phase] || phase || "未知阶段";
}

/** Compare dotted numeric versions; returns -1 | 0 | 1. */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

function parseVersion(v) {
  if (typeof v === "number") return [v];
  return String(v ?? "")
    .trim()
    .replace(/^[vV]/, "")
    .split(".")
    .map((part) => {
      const m = /^\d+/.exec(part);
      return m ? Number(m[0]) : 0;
    });
}

/** Build a version comparison report (mirrors internal/version in Go). */
export function versionReport(from, to = SCHEMA_VERSION, migrated = false) {
  const relation = from === to ? "same" : from < to ? "older" : "newer";
  const supported = from === 1 || from === 2;
  const migratable = relation === "older" && supported;
  const report = {
    from,
    to,
    fromLabel: String(from),
    toLabel: String(to),
    relation,
    comparable: from > 0 && to > 0,
    supported,
    migratable,
    migrated: migrated && migratable,
    compatible: relation === "same" || migratable,
    message: "",
  };
  if (relation === "same") report.message = `数据版本 v${from} 与当前 v${to} 一致，可直接重跑。`;
  else if (report.migrated) report.message = `旧数据 v${from} 已迁移到 v${to}；重跑前已核对版本并分配新任务号。`;
  else if (migratable) report.message = `检测到旧版本 v${from}（当前 v${to}），导入时将自动迁移。`;
  else if (relation === "newer") report.message = `数据版本 v${from} 新于服务支持的 v${to}，请升级数据服务。`;
  else report.message = "无法识别的数据版本，已阻止重跑。";
  return report;
}

/** Migrate a legacy v1 bundle shape to the canonical v2 session shape. */
export function migrateV1ToV2(oldDoc) {
  const v2 = {};
  for (const [key, value] of Object.entries(oldDoc || {})) {
    if (["version", "nodes", "listeners", "trace", "taskId", "scenario"].includes(key)) continue;
    v2[key] = value;
  }
  v2.format = FORMAT;
  v2.schemaVersion = SCHEMA_VERSION;
  v2.source = "import";
  v2.migratedFrom = LEGACY_VERSION;
  v2.exportedAt = oldDoc?.exportedAt || new Date().toISOString();
  if (oldDoc?.taskId) v2.sourceTaskNo = String(oldDoc.taskId);
  v2.scenarioId = oldDoc?.scenario || "full-bubble";

  v2.path = Array.isArray(oldDoc?.nodes)
    ? oldDoc.nodes.map((n) => {
        const kind = String(n?.type || "light-ancestor");
        const node = {
          id: String(n?.id ?? ""),
          kind,
          label: String(n?.label ?? n?.selector ?? kind),
          selector: n?.selector ? String(n.selector) : "",
          tree: n?.tree || PATH_KIND_META[kind]?.tree || "light",
        };
        if (PATH_KIND_META[kind]?.landmark) node.landmark = true;
        if (n?.role) node.role = String(n.role);
        if (n?.slotName) node.slotName = String(n.slotName);
        if (Array.isArray(n?.assigned)) node.assigned = n.assigned.map(String);
        if (n?.mode) node.mode = String(n.mode);
        return node;
      })
    : [];

  const legacyListeners = Array.isArray(oldDoc?.listeners) ? oldDoc.listeners : [];
  const sorted = [...legacyListeners].sort((a, b) => Number(a?.order ?? 0) - Number(b?.order ?? 0));
  v2.listeners = sorted.map((l) => ({
    id: String(l?.id ?? ""),
    name: String(l?.name ?? l?.id ?? "监听器"),
    nodeId: String(l?.node ?? ""),
    phase: l?.phase || "bubble",
    orderIndex: Number(l?.order ?? 0),
    replayAction: l?.replayAction || "pass",
  }));
  v2.originalOrder = v2.listeners.map((l) => l.id);

  v2.trace = Array.isArray(oldDoc?.trace)
    ? oldDoc.trace.map((t) => ({
        seq: Number(t?.seq ?? 0),
        kind: "business",
        listenerId: String(t?.listener ?? ""),
        phase: t?.phase || "bubble",
        nodeId: String(t?.node ?? ""),
        targetLabel: t?.target ? String(t.target) : "",
      }))
    : [];
  return v2;
}

/**
 * Normalize an imported bundle (object or JSON string, possibly an envelope).
 * Returns { bundle, sourceVersion, versionCheck }. Throws Error for invalid
 * or unsupported payloads; the Go service remains the authoritative gate.
 */
export function normalizeBundle(input) {
  let doc = input;
  if (typeof input === "string") {
    try {
      doc = JSON.parse(input);
    } catch (err) {
      throw new Error(`JSON 解析失败：${err.message}`);
    }
  }
  if (!doc || typeof doc !== "object") throw new Error("数据不是有效的调试记录对象");
  if (doc.bundle && typeof doc.bundle === "object") doc = doc.bundle;
  if (doc.format && doc.format !== FORMAT) throw new Error(`未知数据格式：${doc.format}`);

  const rawVersion = doc.schemaVersion ?? doc.version;
  const sourceVersion = Number(rawVersion);
  if (!Number.isInteger(sourceVersion) || sourceVersion <= 0) {
    throw new Error("缺少版本号（version / schemaVersion）");
  }
  if (sourceVersion > SCHEMA_VERSION || sourceVersion < LEGACY_VERSION) {
    const check = versionReport(sourceVersion, SCHEMA_VERSION, false);
    const err = new Error(check.message);
    err.code = "version_mismatch";
    err.versionCheck = check;
    throw err;
  }
  if (sourceVersion === LEGACY_VERSION) {
    const bundle = migrateV1ToV2(doc);
    return { bundle, sourceVersion, versionCheck: versionReport(LEGACY_VERSION, SCHEMA_VERSION, true) };
  }
  const bundle = { ...doc, format: FORMAT, schemaVersion: SCHEMA_VERSION };
  if (!Array.isArray(bundle.originalOrder) || bundle.originalOrder.length === 0) {
    bundle.originalOrder = (bundle.listeners || []).map((l) => l.id);
  }
  return { bundle, sourceVersion, versionCheck: versionReport(SCHEMA_VERSION, SCHEMA_VERSION, false) };
}

/** Validate that order is a permutation of the listener ids. */
export function isValidPermutation(order, ids) {
  if (!Array.isArray(order) || order.length !== ids.length) return false;
  const seen = new Set();
  for (const id of order) {
    if (!ids.includes(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

/** Move an id one step up (-1) or down (+1); returns a new array. */
export function moveOrderItem(order, id, direction) {
  const next = [...order];
  const from = next.indexOf(id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= next.length) return next;
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Move an item from one index to another (drag-and-drop support). */
export function moveOrderIndex(order, fromIndex, toIndex) {
  const next = [...order];
  if (fromIndex < 0 || fromIndex >= next.length) return next;
  const [item] = next.splice(fromIndex, 1);
  const target = Math.max(0, Math.min(next.length, toIndex));
  next.splice(target, 0, item);
  return next;
}

export function ordersEqual(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function nodeById(session, nodeId) {
  return (session.path || []).find((n) => n.id === nodeId) || null;
}

export function nodeLabel(session, nodeId) {
  const node = nodeById(session, nodeId);
  return node ? node.label || node.id : nodeId || "未知节点";
}

function isHostListener(listener, session) {
  const node = nodeById(session, listener.nodeId);
  return Boolean(node && node.kind === "host");
}

/**
 * Build the deterministic replay schedule for a (possibly reordered) listener
 * queue. The replay never touches the live Event or the real DOM: every step
 * is a plain descriptor that the UI animates and the Node tests assert on.
 *
 * With the default options every business listener is invoked exactly once in
 * the configured order, so the replay sequence mirrors the user's ordering.
 * When `simulateHostStop` is enabled (or a listener carries replayAction
 * stop/stop-immediate), the sandbox models propagation blocking using the
 * canonical path position: listeners on outer/downstream nodes that have not
 * run yet are marked skipped.
 */
export function buildReplayPlan(session, order, options = {}) {
  const listeners = Array.isArray(session.listeners) ? session.listeners : [];
  const canonicalIds = listeners.map((l) => l.id);
  const byId = new Map(listeners.map((l) => [l.id, l]));
  const pathIndex = new Map((session.path || []).map((n, i) => [n.id, i]));

  // Sanitize the requested order into a complete permutation.
  const requested = Array.isArray(order) ? order.filter((id) => byId.has(id)) : [];
  const seen = new Set();
  const orderUsed = [];
  for (const id of requested) {
    if (!seen.has(id)) {
      seen.add(id);
      orderUsed.push(id);
    }
  }
  for (const id of canonicalIds) {
    if (!seen.has(id)) orderUsed.push(id);
  }

  const steps = [];
  let seq = 0;
  const push = (step) => steps.push({ seq: (seq += 1), ...step });

  push({
    kind: "start",
    title: "开始重放（沙箱）",
    detail: `按调整后的顺序执行 ${orderUsed.length} 个监听器；使用事件快照克隆，原始事件与真实监听器不受影响。`,
  });

  let barrierIndex = null;
  const immediateNodes = new Set();
  const executed = [];
  const skipped = [];

  orderUsed.forEach((id, queuePosition) => {
    const listener = byId.get(id);
    const nodeIndex = pathIndex.has(listener.nodeId) ? pathIndex.get(listener.nodeId) : -1;
    const action =
      options.simulateHostStop && isHostListener(listener, session)
        ? "stop"
        : listener.replayAction === "stop" || listener.replayAction === "stop-immediate"
          ? listener.replayAction
          : "pass";

    let skipReason = null;
    if (barrierIndex !== null && nodeIndex > barrierIndex) {
      skipReason = "该节点位于阻断点外侧（冒泡下游），真实传播不会到达";
    } else if (barrierIndex !== null && nodeIndex === barrierIndex && immediateNodes.has(listener.nodeId)) {
      skipReason = "同一节点的 stopImmediatePropagation 已阻止后续监听器";
    }

    if (skipReason) {
      skipped.push(id);
      push({
        kind: "skip",
        listenerId: id,
        nodeId: listener.nodeId,
        phase: listener.phase,
        title: `跳过「${listener.name}」`,
        detail: skipReason,
      });
      return;
    }

    executed.push(id);
    push({
      kind: "invoke",
      listenerId: id,
      nodeId: listener.nodeId,
      phase: listener.phase,
      action,
      queuePosition: queuePosition + 1,
      total: orderUsed.length,
      title: `调用「${listener.name}」`,
      detail: `节点 ${nodeLabel(session, listener.nodeId)} · ${phaseLabel(listener.phase)} · 重放队列 ${queuePosition + 1}/${orderUsed.length}`,
    });

    if (action === "stop" || action === "stop-immediate") {
      if (nodeIndex >= 0) {
        barrierIndex = barrierIndex === null ? nodeIndex : Math.min(barrierIndex, nodeIndex);
      }
      if (action === "stop-immediate") immediateNodes.add(listener.nodeId);
      push({
        kind: "block",
        listenerId: id,
        nodeId: listener.nodeId,
        action,
        title: `沙箱模拟 ${action === "stop-immediate" ? "stopImmediatePropagation()" : "stopPropagation()"}`,
        detail: "调用发生在重放克隆事件上；原始事件对象未被修改，实时轨迹保持完整。",
      });
    }
  });

  push({
    kind: "done",
    title: "重放结束",
    detail: `执行 ${executed.length} 个监听器${skipped.length ? `，跳过 ${skipped.length} 个` : ""}；原始实时轨迹顺序不变，监听器顺序已恢复为原始注册顺序。`,
    executed,
    skipped,
    orderUsed,
  });

  return { steps, executed, skipped, orderUsed };
}

/** Count listeners and path landmarks for summaries / comparisons. */
export function summarizeSession(session) {
  const path = Array.isArray(session?.path) ? session.path : [];
  const listeners = Array.isArray(session?.listeners) ? session.listeners : [];
  return {
    schemaVersion: session?.schemaVersion ?? session?.version ?? 0,
    eventType: session?.event?.type || "",
    pathCount: path.length,
    listenerCount: listeners.length,
    traceCount: Array.isArray(session?.trace) ? session.trace.length : 0,
    landmarkCount: path.filter((n) => PATH_KIND_META[n.kind]?.landmark || n.landmark).length,
    hasSlot: path.some((n) => n.kind === "slot"),
    hasShadowRoot: path.some((n) => n.kind === "shadow-root"),
    hasHost: path.some((n) => n.kind === "host"),
  };
}
