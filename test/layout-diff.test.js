import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  compareSnapshots,
  compareAttempts,
  metricsFromSnapshots,
  suggestedTolerance,
  STATUS,
} from '../src/layout-diff.js';

const here = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(readFileSync(join(here, '..', 'testdata', 'diff-cases.json'), 'utf8'));

for (const vectorCase of vectors.cases) {
  test(`向量一致: ${vectorCase.name}`, () => {
    const result = compareSnapshots(
      vectorCase.before,
      vectorCase.after,
      vectorCase.policy,
      vectorCase.meta?.causeCode ? vectorCase.meta : null,
      'vector-run',
    );
    const expected = vectorCase.expected;
    assert.equal(result.verdict, expected.verdict, `verdict; warnings=${result.warnings ?? []}`);
    assert.equal(result.assetVersionsOK, expected.assetVersionsOK);
    assert.deepEqual(result.summary, expected.summary, 'summary 必须与 Go 端一致');
    const byId = Object.fromEntries(result.findings.map((f) => [f.elementId, f]));
    for (const [id, status] of Object.entries(expected.statuses)) {
      assert.ok(byId[id], `缺少元素 ${id}`);
      assert.equal(byId[id].status, status, `元素 ${id} 状态`);
    }
    for (const [id, code] of Object.entries(expected.conflictCodes ?? {})) {
      assert.ok(byId[id].conflict, `元素 ${id} 缺少冲突`);
      assert.equal(byId[id].conflict.code, code, `元素 ${id} 冲突码`);
      assert.ok(byId[id].conflict.source || code === 'HIDDEN_EXCLUDED', `元素 ${id} 冲突缺少来源`);
    }
  });
}

test('隐藏元素的巨大归零变化不计入失败', () => {
  const before = { elements: [
    { id: 'real', rect: { x: 0, y: 0, width: 10, height: 10 }, rendered: true },
    { id: 'gone', rect: { x: 0, y: 200, width: 10, height: 10 }, rendered: true },
  ] };
  const after = { elements: [
    { id: 'real', rect: { x: 0, y: 0, width: 10, height: 10 }, rendered: true },
    { id: 'gone', rect: { x: 0, y: 0, width: 0, height: 0 }, rendered: false, hiddenReason: 'display-none' },
  ] };
  const result = compareSnapshots(before, after, { thresholdPx: 2 });
  assert.equal(result.verdict, 'pass');
  assert.equal(result.summary.hidden, 1);
  assert.equal(result.summary.moved, 0);
  assert.equal(result.findings[1].status, STATUS.HIDDEN);
});

test('用户标记可接受位移后重跑同一场景得到稳定通过', () => {
  const snap = () => ({
    before: { elements: [{ id: 'el', rect: { x: 1, y: 2, width: 40, height: 20 }, rendered: true }] },
    after: { elements: [{ id: 'el', rect: { x: 1, y: 14, width: 40, height: 20 }, rendered: true }] },
  });
  const policy = { thresholdPx: 2, acceptances: [{ elementId: 'el', tolerancePx: 12, axis: 'both' }] };
  const outcomes = [];
  for (let i = 0; i < 2; i += 1) {
    const { before, after } = snap();
    const result = compareSnapshots(before, after, policy);
    outcomes.push(result);
    assert.equal(result.verdict, 'pass');
    assert.equal(result.findings[0].status, STATUS.ACCEPTED);
  }
  const stability = compareAttempts(
    metricsFromSnapshots(snap().before, snap().after),
    metricsFromSnapshots(snap().before, snap().after),
  );
  assert.equal(stability.stable, true);
  assert.equal(stability.maxDrift, 0);
  assert.equal(outcomes[0].findings[0].distance, outcomes[1].findings[0].distance);
});

test('建议容差覆盖观测位移并取整到 0.5px', () => {
  const finding = { distance: 6.3, dx: 0, dy: 6.3, axis: 'both' };
  assert.equal(suggestedTolerance(finding, 2), 6.5);
  const tiny = { distance: 0.4, dx: 0.4, dy: 0, axis: 'both' };
  assert.equal(suggestedTolerance(tiny, 2), 2);
});

test('重跑出现真实偏差时稳定性检查能发现', () => {
  const prev = { el: { dx: 0, dy: 10, distance: 10 } };
  const next = { el: { dx: 0, dy: 14, distance: 14 } };
  const report = compareAttempts(prev, next);
  assert.equal(report.stable, false);
  assert.equal(report.maxDrift, 4);
});
