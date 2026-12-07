// 集成测试：分析器（Node 运行时）直连 Go 数据模拟器。
// 运行前启动服务：go run ./cmd/server -addr 127.0.0.1:19092
import test from 'node:test';
import assert from 'node:assert/strict';
import { FrameBudgetAnalyzer, STATUS } from '../static/analyzer.js';

const BASE = process.env.SIM_BASE || 'http://127.0.0.1:19092';

async function reachable() {
  try {
    const response = await fetch(`${BASE}/api/health`);
    return response.ok;
  } catch {
    return false;
  }
}

test('集成：Go 模拟器逐帧返回不重复响应且含缺失阶段', async (t) => {
  if (!(await reachable())) {
    t.skip(`模拟器未启动（${BASE}），跳过集成测试`);
    return;
  }
  const analyzer = new FrameBudgetAnalyzer({
    baseUrl: BASE,
    pollIntervalMs: 5,
    timers: { setTimeout, clearTimeout },
  });
  await analyzer.start('drag');
  await new Promise((resolve) => setTimeout(resolve, 250));
  analyzer.pause();

  const snap = analyzer.snapshot();
  assert.equal(snap.status, STATUS.PAUSED);
  assert.ok(snap.frameCount >= 3, '应已采集多帧');

  const seqs = analyzer.frames.map((frame) => frame.seq);
  assert.equal(new Set(seqs).size, seqs.length, '帧序号不得重复');
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), '帧序号必须递增');

  const hasMissing = analyzer.frames.some((frame) =>
    frame.phases.some((phase) => phase.cost === null));
  assert.ok(hasMissing, '模拟器应产出缺失阶段样本');

  const frozenCount = snap.frameCount;
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(analyzer.snapshot().frameCount, frozenCount, '暂停后旧采样停止增长');

  await analyzer.destroy();
  assert.equal(analyzer.snapshot().status, STATUS.ENDED);
});

test('集成：切换页面创建新会话且上一页会话被结束', async (t) => {
  if (!(await reachable())) {
    t.skip(`模拟器未启动（${BASE}），跳过集成测试`);
    return;
  }
  const analyzer = new FrameBudgetAnalyzer({
    baseUrl: BASE,
    pollIntervalMs: 5,
    timers: { setTimeout, clearTimeout },
  });
  await analyzer.start('scroll');
  await new Promise((resolve) => setTimeout(resolve, 120));
  const oldSession = analyzer.snapshot().sessionId;

  await analyzer.switchPage('overlay');
  await new Promise((resolve) => setTimeout(resolve, 120));
  analyzer.pause();

  assert.notEqual(analyzer.snapshot().sessionId, oldSession);
  assert.equal(analyzer.snapshot().scenario, 'overlay');

  // 旧会话已被后端删除，继续采样必须得到 404 而不是旧数据。
  const response = await fetch(`${BASE}/api/sample/${oldSession}`);
  assert.equal(response.status, 404);

  await analyzer.destroy();
});

test('集成：失败的 flush 收尾接口返回明确 error 状态', async (t) => {
  if (!(await reachable())) {
    t.skip(`模拟器未启动（${BASE}），跳过集成测试`);
    return;
  }
  const start = await (await fetch(`${BASE}/api/session?scenario=drag`, { method: 'POST' })).json();
  const response = await fetch(`${BASE}/api/flush/${start.sessionId}`);
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.status, 'error');
  assert.match(body.reason, /temporary handle/);

  await fetch(`${BASE}/api/session/${start.sessionId}`, { method: 'DELETE' });
});
