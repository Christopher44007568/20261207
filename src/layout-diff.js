// 布局稳定性回归的纯判定引擎（浏览器与 Node 测试共用，无 DOM 依赖）。
// 规则与 internal/layoutdiff 完全一致，并由 testdata/diff-cases.json 双端向量锁定。

export const STATUS = Object.freeze({
  STABLE: 'stable',
  WITHIN_THRESHOLD: 'within-threshold',
  ACCEPTED: 'accepted',
  MOVED: 'moved',
  HIDDEN: 'hidden',
  ADDED: 'added',
  REMOVED: 'removed',
});

export const VERDICT = Object.freeze({
  PASS: 'pass',
  FAIL: 'fail',
  ASSET_CONFLICT: 'asset-conflict',
});

const EPS = 1e-3;

const round2 = (value) => Math.round(value * 100) / 100;

function acceptanceFor(policy, elementId) {
  const list = policy?.acceptances ?? [];
  const found = list.find((item) => item.elementId === elementId);
  if (!found) return null;
  return { ...found, axis: normalizeAxis(found.axis) };
}

export function normalizeAxis(axis) {
  const value = String(axis ?? 'both').trim().toLowerCase();
  return value === 'x' || value === 'y' ? value : 'both';
}

function metricFor(dx, dy, axis) {
  if (axis === 'x') return Math.abs(dx);
  if (axis === 'y') return Math.abs(dy);
  return Math.hypot(dx, dy);
}

export function assetVersionsMatch(before, after) {
  const warnings = [];
  const keys = new Set([
    ...Object.keys(before?.assetManifest ?? {}),
    ...Object.keys(after?.assetManifest ?? {}),
  ]);
  for (const key of [...keys].sort()) {
    const b = before?.assetManifest?.[key];
    const a = after?.assetManifest?.[key];
    if (b && a && (b.version !== a.version || b.sha256 !== a.sha256 || b.path !== a.path)) {
      warnings.push(`asset-version-mismatch:${key}`);
    } else if (Boolean(b) !== Boolean(a)) {
      warnings.push(`asset-manifest-missing:${key}`);
    }
  }
  return { ok: warnings.length === 0, warnings };
}

function conflictFor(meta, elementId, status) {
  if (!meta?.causeCode) return null;
  const conflict = {
    code: meta.causeCode,
    message: meta.message ?? `元素位移可归因于场景变更：${meta.causeCode}`,
    ...(meta.source ? { source: meta.source } : {}),
    ...(meta.triggerId ? { triggerId: meta.triggerId } : {}),
  };
  const relatedIds = [];
  if (meta.triggerId && meta.triggerId !== elementId) relatedIds.push(meta.triggerId);
  if (relatedIds.length) conflict.relatedIds = relatedIds;
  if (status === STATUS.HIDDEN) {
    conflict.code = 'HIDDEN_EXCLUDED';
    conflict.message = '元素在某一阶段不参与布局，其变化不计入回归结果';
  }
  return conflict;
}

function summarize(findings) {
  const summary = {
    total: findings.length,
    stable: 0,
    withinThreshold: 0,
    accepted: 0,
    moved: 0,
    hidden: 0,
    added: 0,
    removed: 0,
  };
  for (const finding of findings) {
    if (finding.status === STATUS.WITHIN_THRESHOLD) summary.withinThreshold += 1;
    else if (finding.status === STATUS.ACCEPTED) summary.accepted += 1;
    else if (finding.status === STATUS.MOVED) summary.moved += 1;
    else if (finding.status === STATUS.HIDDEN) summary.hidden += 1;
    else if (finding.status === STATUS.ADDED) summary.added += 1;
    else if (finding.status === STATUS.REMOVED) summary.removed += 1;
    else if (finding.status === STATUS.STABLE) summary.stable += 1;
  }
  return summary;
}

/**
 * 比较同一场景的前后快照。
 * @param {object} before 前快照
 * @param {object} after 后快照
 * @param {{thresholdPx?:number, acceptances?:Array}} policy 阈值与人工标记
 * @param {object|null} meta 场景冲突元数据
 * @param {string} [runId]
 */
export function compareSnapshots(before, after, policy = {}, meta = null, runId = '') {
  const threshold = Math.max(0, Number(policy.thresholdPx ?? 0) || 0);
  const { ok: assetOK, warnings } = assetVersionsMatch(before, after);
  const scenarioId = after?.scenarioId ?? before?.scenarioId ?? '';
  const beforeMap = new Map((before?.elements ?? []).map((el) => [el.id, el]));
  const afterMap = new Map((after?.elements ?? []).map((el) => [el.id, el]));
  const order = [];
  const seen = new Set();
  for (const el of before?.elements ?? []) {
    if (!seen.has(el.id)) { seen.add(el.id); order.push(el.id); }
  }
  for (const el of after?.elements ?? []) {
    if (!seen.has(el.id)) { seen.add(el.id); order.push(el.id); }
  }

  const findings = order.map((id) => {
    const b = beforeMap.get(id);
    const a = afterMap.get(id);
    const finding = {
      elementId: id,
      ...(b?.label || a?.label ? { label: b?.label ?? a?.label ?? '' } : {}),
      status: STATUS.STABLE,
      dx: 0, dy: 0, distance: 0, metric: 0,
      thresholdPx: threshold,
    };
    if (b) finding.before = { ...b.rect };
    if (a) finding.after = { ...a.rect };

    if (b && a) {
      const dx = a.rect.x - b.rect.x;
      const dy = a.rect.y - b.rect.y;
      const rawDistance = Math.hypot(dx, dy);
      finding.dx = round2(dx);
      finding.dy = round2(dy);
      finding.distance = round2(rawDistance);

      if (!b.rendered || !a.rendered) {
        finding.status = STATUS.HIDDEN;
        finding.hiddenReason = a.rendered ? (b.hiddenReason ?? '') : (a.hiddenReason ?? '');
        finding.conflict = conflictFor(meta, id, STATUS.HIDDEN);
        return finding;
      }

      const acceptance = acceptanceFor(policy, id);
      if (rawDistance <= EPS) {
        finding.status = STATUS.STABLE;
        finding.metric = finding.distance;
      } else if (acceptance) {
        const axis = acceptance.axis;
        const metric = metricFor(dx, dy, axis);
        finding.metric = round2(metric);
        finding.tolerancePx = acceptance.tolerancePx;
        finding.axis = axis;
        if (metric <= Number(acceptance.tolerancePx) + EPS) {
          finding.status = STATUS.ACCEPTED;
        } else if (rawDistance <= threshold + EPS) {
          finding.status = STATUS.WITHIN_THRESHOLD;
          finding.metric = finding.distance;
        } else {
          finding.status = STATUS.MOVED;
          finding.metric = finding.distance;
          finding.conflict = conflictFor(meta, id, STATUS.MOVED);
        }
      } else if (rawDistance <= threshold + EPS) {
        finding.status = STATUS.WITHIN_THRESHOLD;
        finding.metric = finding.distance;
      } else {
        finding.status = STATUS.MOVED;
        finding.metric = finding.distance;
        finding.conflict = conflictFor(meta, id, STATUS.MOVED);
      }
      return finding;
    }

    if (a && !b) {
      if (a.rendered) {
        finding.status = STATUS.ADDED;
        finding.conflict = conflictFor(meta, id, STATUS.ADDED);
      } else {
        finding.status = STATUS.HIDDEN;
        finding.hiddenReason = a.hiddenReason ?? '';
        finding.conflict = conflictFor(meta, id, STATUS.HIDDEN);
      }
      return finding;
    }

    if (b && !a) {
      if (b.rendered) {
        finding.status = STATUS.REMOVED;
        finding.conflict = conflictFor(meta, id, STATUS.REMOVED);
      } else {
        finding.status = STATUS.HIDDEN;
        finding.hiddenReason = b.hiddenReason ?? '';
        finding.conflict = conflictFor(meta, id, STATUS.HIDDEN);
      }
    }
    return finding;
  });

  const summary = summarize(findings);
  let verdict = VERDICT.PASS;
  if (!assetOK) verdict = VERDICT.ASSET_CONFLICT;
  else if (summary.moved > 0 || summary.removed > 0) verdict = VERDICT.FAIL;

  return {
    ...(runId ? { runId } : {}),
    scenarioId,
    verdict,
    summary,
    findings,
    assetVersionsOK: assetOK,
    ...(warnings.length ? { warnings } : {}),
  };
}

// metricsFromSnapshots 提取每个元素的位移度量，用于重跑稳定性对比。
export function metricsFromSnapshots(before, after) {
  const beforeMap = new Map((before?.elements ?? []).map((el) => [el.id, el]));
  const out = {};
  for (const afterEl of after?.elements ?? []) {
    const b = beforeMap.get(afterEl.id);
    if (!b || !b.rendered || !afterEl.rendered) continue;
    const dx = afterEl.rect.x - b.rect.x;
    const dy = afterEl.rect.y - b.rect.y;
    out[afterEl.id] = { dx: round2(dx), dy: round2(dy), distance: round2(Math.hypot(dx, dy)) };
  }
  return out;
}

// compareAttempts 比较两次同场景采集的位移向量，判断重跑是否稳定。
// maxDrift 为同一元素同一轴位移差的最大值（px）；<= 0.5 视为复现稳定。
export function compareAttempts(previousMetrics, nextMetrics) {
  const ids = new Set([...Object.keys(previousMetrics ?? {}), ...Object.keys(nextMetrics ?? {})]);
  let maxDrift = 0;
  const perElement = {};
  for (const id of ids) {
    const p = previousMetrics?.[id];
    const n = nextMetrics?.[id];
    if (!p || !n) { perElement[id] = { drift: null }; continue; }
    const drift = Math.max(Math.abs(p.dx - n.dx), Math.abs(p.dy - n.dy));
    perElement[id] = { drift: round2(drift) };
    if (Number.isFinite(drift)) maxDrift = Math.max(maxDrift, drift);
  }
  maxDrift = round2(maxDrift);
  return { stable: maxDrift <= 0.5, maxDrift, perElement };
}

// suggestedTolerance 为“标记可接受位移”给出建议容差：
// 至少覆盖当前观测位移，并向上取整到 0.5px，保证重跑微小抖动仍被接受。
export function suggestedTolerance(finding, globalThreshold = 2) {
  const observed = finding.axis === 'x' ? Math.abs(finding.dx)
    : finding.axis === 'y' ? Math.abs(finding.dy)
      : finding.distance;
  const base = Math.max(Number(globalThreshold) || 0, observed);
  return Math.ceil(base * 2) / 2;
}
