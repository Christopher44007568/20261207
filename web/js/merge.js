/*
 * 字段级合并引擎（纯函数，无 DOM 依赖，可在 Node 中单测）。
 *
 * 规则：
 * 1. 值相同 → 保留较新的元数据（时间 + 来源），自动合并。
 * 2. 仅一方修改（相对共同基线 base）→ 自动合并，但保留修改来源。
 * 3. 双方都改了同一字段且值不同 → 互斥字段，进入选择界面。
 * 4. 时间较晚但来源不明确（sourceKnown=false）的修改不能静默胜出 → 冲突。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.MergeEngine = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  function valuesEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function changedSince(fv, base) {
    if (!fv) return false;
    if (!base) return true;
    return !valuesEqual(fv.value, base.value);
  }

  /*
   * mergeField(base, local, remote) →
   *   { kind: "auto", winner, keptSource } |
   *   { kind: "conflict", reason, local, remote }
   */
  function mergeField(base, local, remote) {
    if (!remote) return { kind: "auto", winner: local, keptSource: local.source };
    if (!local) return { kind: "auto", winner: remote, keptSource: remote.source };

    if (valuesEqual(local.value, remote.value)) {
      const winner = local.updatedAt >= remote.updatedAt ? local : remote;
      return { kind: "auto", winner, keptSource: winner.source };
    }

    const localChanged = changedSince(local, base);
    const remoteChanged = changedSince(remote, base);

    if (localChanged && remoteChanged) {
      return { kind: "conflict", reason: "both-modified", local, remote };
    }

    const winner = localChanged ? local : remote;
    const loser = localChanged ? remote : local;

    // 来源不明确的较晚修改不能静默胜出：若唯一改动方来源不明，
    // 且另一方（未变的一方）时间更晚或相等，则升级为冲突由用户裁决。
    if (!winner.sourceKnown && loser.updatedAt >= winner.updatedAt) {
      return { kind: "conflict", reason: "unknown-source", local, remote };
    }

    return { kind: "auto", winner, keptSource: winner.source };
  }

  /*
   * mergeAll(baseFields, localFields, remoteFields) →
   *   { autoMerged: {field: fv}, conflicted: [{field, reason, local, remote}],
   *     keptSource: {field: source} }
   */
  function mergeAll(baseFields, localFields, remoteFields) {
    const result = { autoMerged: {}, conflicted: [], keptSource: {} };
    const names = new Set([
      ...Object.keys(localFields || {}),
      ...Object.keys(remoteFields || {}),
    ]);
    for (const name of names) {
      const r = mergeField(
        (baseFields || {})[name] || null,
        (localFields || {})[name] || null,
        (remoteFields || {})[name] || null
      );
      if (r.kind === "auto") {
        result.autoMerged[name] = r.winner;
        result.keptSource[name] = r.keptSource;
      } else {
        result.conflicted.push({ field: name, reason: r.reason, local: r.local, remote: r.remote });
      }
    }
    return result;
  }

  return { mergeField, mergeAll, valuesEqual };
});
