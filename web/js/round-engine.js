// Pure focus-round progression helpers. The Go mock is the durable ledger;
// these helpers decide the next client action from a round snapshot.

export function seqState(round, seq) {
  const rows = (round.ops || []).filter((op) => op.seq === seq);
  if (rows.some((op) => op.status === "ok")) return "ok";
  if (rows.some((op) => op.kind === "skip" && op.status === "skipped")) return "skipped";
  if (rows.some((op) => op.status === "error")) return "error";
  return "pending";
}

export function resolvedSeqs(round) {
  const resolved = new Set();
  for (const op of round.ops || []) {
    if (op.status === "ok" || (op.kind === "skip" && op.status === "skipped")) resolved.add(op.seq);
  }
  return resolved;
}

// The next action the UI should offer/perform: recover the error point,
// run the next pending sequence, or finish.
export function nextAction(round) {
  if (!round || !Array.isArray(round.planned) || round.planned.length === 0) {
    return { type: "done" };
  }
  if (round.status === "failed" && round.errorPoint) {
    return { type: "recover", seq: round.errorPoint.seq, errorPoint: round.errorPoint };
  }
  const resolved = resolvedSeqs(round);
  for (let seq = 1; seq <= round.planned.length; seq += 1) {
    if (!resolved.has(seq)) {
      const state = seqState(round, seq);
      return { type: "op", seq, retry: state === "error" };
    }
  }
  return { type: "done" };
}

export function ledgerSummary(round) {
  const ops = round?.ops || [];
  return {
    total: ops.length,
    ok: ops.filter((o) => o.status === "ok").length,
    error: ops.filter((o) => o.status === "error").length,
    skipped: ops.filter((o) => o.kind === "skip" && o.status === "skipped").length,
    recovery: (round?.recovery || []).length,
    diffs: (round?.diffs || []).length,
    openDiffs: (round?.diffs || []).filter((d) => d.status === "open").length,
  };
}

export function formatErrorPoint(ep) {
  if (!ep) return "";
  return `seq=${ep.seq} · ${ep.code} · ${ep.coordinate} · 第 ${ep.attempt || 1} 次尝试：${ep.reason}`;
}

export function roundStatusLabel(status) {
  return {
    running: "进行中",
    completed: "已完成",
    recovered: "失败后已恢复",
    failed: "异常待恢复",
  }[status] || status;
}
