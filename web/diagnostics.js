// LifecycleDiagnostics tracks every listener, timer and observer acquired by
// a widget instance so leaks can be attributed to the owning instance.
// All entries are mirrored with performance.mark/measure so they are visible
// in the DevTools Performance panel.
export const LifecycleDiagnostics = (() => {
  const entries = [];
  let seq = 0;

  function acquire(instanceId, kind, label) {
    const token = { id: ++seq, instanceId, kind, label };
    entries.push({
      ...token,
      acquiredAt: performance.now(),
      releasedAt: null,
      releaseReason: null,
    });
    performance.mark(`lc:acquire:${kind}`, {
      detail: { instanceId, label, token: token.id },
    });
    return token;
  }

  function release(token, reason = "cleanup") {
    const entry = entries.find((e) => e.id === token.id);
    if (!entry || entry.releasedAt !== null) return false;
    entry.releasedAt = performance.now();
    entry.releaseReason = reason;
    performance.mark(`lc:release:${entry.kind}`, {
      detail: { instanceId: entry.instanceId, label: entry.label },
    });
    performance.measure(
      `lc:lifetime:${entry.kind}:${entry.instanceId}`,
      { start: entry.acquiredAt, end: entry.releasedAt }
    );
    return true;
  }

  // Resources still held by instances that are no longer connected.
  function leaks(aliveInstanceIds) {
    return entries.filter(
      (e) => e.releasedAt === null && !aliveInstanceIds.has(e.instanceId)
    );
  }

  function summaryByInstance() {
    const byInstance = new Map();
    for (const e of entries) {
      if (!byInstance.has(e.instanceId)) {
        byInstance.set(e.instanceId, { acquired: 0, released: 0, pending: [] });
      }
      const bucket = byInstance.get(e.instanceId);
      bucket.acquired += 1;
      if (e.releasedAt !== null) bucket.released += 1;
      else bucket.pending.push(`${e.kind}:${e.label}`);
    }
    return byInstance;
  }

  function reset() {
    entries.length = 0;
    performance.clearMarks();
    performance.clearMeasures();
  }

  return { acquire, release, leaks, summaryByInstance, reset, entries };
})();
