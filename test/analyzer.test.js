import test from 'node:test';
import assert from 'node:assert/strict';
import { FrameBudgetAnalyzer, STATUS, computeStats, frameTotal } from '../static/analyzer.js';

function makeTimers() {
  const jobs = new Map();
  let nextId = 1;
  let now = 0;
  return {
    timers: {
      setTimeout: (fn, delay = 0) => {
        const id = nextId++;
        jobs.set(id, { fn, runAt: now + delay });
        return id;
      },
      clearTimeout: (id) => jobs.delete(id),
    },
    runAll: async () => {
      let guard = 0;
      while ([...jobs.values()].some((job) => job.runAt <= now) && guard < 50) {
        guard++;
        const [id, job] = [...jobs.entries()]
          .filter(([, candidate]) => candidate.runAt <= now)[0];
        if (!jobs.has(id)) break;
        jobs.delete(id);
        await job.fn();
      }
    },
    advance: async (ms) => {
      now += ms;
    },
    pending: () => jobs.size,
  };
}

function phase(name, cost) {
  return { name, cost: cost === undefined ? null : cost };
}

function makeFrame(seq, scenario, costs, budgetMs = 16.7) {
  const names = ['input', 'script', 'style', 'layout', 'paint', 'composite'];
  return {
    seq,
    at: 1000 + seq,
    scenario,
    budgetMs,
    phases: names.map((name) => phase(name, costs[name])),
  };
}

function fakeFetch(frames, { failSampleAt = Infinity, failStart = false } = {}) {
  const calls = [];
  let currentSession = null;
  return async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', aborted: options.signal?.aborted ?? false });
    if (url.includes('/api/session') && options.method === 'POST') {
      if (failStart) return new Response('{}', { status: 500 });
      const id = `sess-${calls.length}`;
      currentSession = id;
      return Response.json({ status: 'started', sessionId: id, scenario: 'drag' });
    }
    if (options.method === 'DELETE') {
      return Response.json({ status: 'ended' });
    }
    if (calls.length >= failSampleAt) {
      return new Response('{"status":"error"}', { status: 503 });
    }
    const seq = frames.delivered;
    if (seq >= frames.list.length) {
      return new Response('{"status":"error","reason":"drained"}', { status: 404 });
    }
    frames.delivered++;
    return Response.json({
      status: 'sampling',
      sessionId: currentSession,
      seq: seq + 1,
      frame: frames.list[seq],
    });
  };
}

function analyzerWith(fetchImpl, clock) {
  return new FrameBudgetAnalyzer({
    baseUrl: 'http://local',
    pollIntervalMs: 10,
    fetch: fetchImpl,
    timers: clock.timers,
  });
}

test('暂停后旧采样冻结，迟到响应不再增长', async () => {
  const clock = makeTimers();
  const frames = {
    delivered: 0,
    list: [
      makeFrame(1, 'drag', { input: 1, script: 2, style: 1, layout: 3, paint: 2, composite: 1 }),
      makeFrame(2, 'drag', { input: 1, script: 2, style: 1, layout: 3, paint: 2, composite: 1 }),
      makeFrame(3, 'drag', { input: 1, script: 2, style: 1, layout: 3, paint: 2, composite: 1 }),
    ],
  };
  const analyzer = analyzerWith(fakeFetch(frames), clock);
  await analyzer.start('drag');
  await clock.runAll();
  assert.equal(analyzer.snapshot().frameCount, 1);

  analyzer.pause();
  assert.equal(analyzer.snapshot().status, STATUS.PAUSED);
  const frozen = analyzer.snapshot().frameCount;
  await clock.runAll();
  assert.equal(analyzer.snapshot().frameCount, frozen, '暂停期间采样数必须保持不变');
  assert.equal(clock.pending(), 0, '暂停后不得残留轮询定时器');

  analyzer.resume();
  await clock.runAll();
  assert.equal(analyzer.snapshot().frameCount, frozen + 1, '恢复后才允许继续采样');
  await analyzer.destroy();
});

test('切换页面结束上一页监听并创建全新会话', async () => {
  const clock = makeTimers();
  const frames = {
    delivered: 0,
    list: [makeFrame(1, 'drag', { input: 1, script: 2 }), makeFrame(1, 'scroll', { input: 1 })],
  };
  const fetchImpl = fakeFetch(frames);
  const analyzer = analyzerWith(fetchImpl, clock);
  await analyzer.start('drag');
  await clock.runAll();
  const firstSession = analyzer.snapshot().sessionId;
  assert.ok(firstSession);

  await analyzer.switchPage('scroll');
  await clock.runAll();
  const second = analyzer.snapshot();
  assert.notEqual(second.sessionId, firstSession, '必须创建新会话');
  assert.equal(second.frameCount, 1, '上一页采样不得带入新会话');
  assert.equal(second.scenario, 'drag', 'fake fetch 固定返回 drag，仅验证会话隔离');

  const events = [];
  const off = analyzer.on((event) => events.push(event.type));
  analyzer.pause();
  assert.deepEqual(events, ['pause'], '上一页/当前页监听生命周期可独立取消');
  off();
  analyzer.resume();
  assert.equal(events.length, 1, '取消监听后不再收到事件');
  await analyzer.destroy();
});

test('缺少采样不按零耗时处理', () => {
  const frame = makeFrame(1, 'scroll', { input: 2, script: 4, layout: 6 });
  const stats = computeStats([frame]);
  const style = stats.phases.find((entry) => entry.name === 'style');
  assert.equal(style.samples, 0);
  assert.equal(style.missing, 1);
  assert.equal(style.averageMs, null, '缺失阶段均值必须为 null 而不是 0');
  assert.equal(frameTotal(frame), 12, '总耗时只统计真实采样：2+4+6');
});

test('超预算帧被标记并指出主导阶段', () => {
  const frame = makeFrame(1, 'overlay', {
    input: 1, script: 3, style: 2, layout: 4, paint: 3, composite: 9,
  });
  const stats = computeStats([frame]);
  assert.equal(stats.overBudgetCount, 1);
  assert.equal(stats.overBudget[0].dominantPhase, 'composite');
  assert.equal(stats.overBudget[0].missingPhases, 0);
});

test('采样失败保持 error 状态，不伪装成完整结果', async () => {
  const clock = makeTimers();
  const frames = { delivered: 0, list: [] };
  const analyzer = analyzerWith(fakeFetch(frames, { failSampleAt: 1 }), clock);
  await analyzer.start('drag');
  await clock.runAll();
  const snap = analyzer.snapshot();
  assert.equal(snap.status, STATUS.ERROR);
  assert.match(snap.lastError, /HTTP 503/);
  assert.equal(snap.frameCount, 0, '失败帧不得写入采样列表');
  assert.equal(clock.pending(), 0, '失败后不得继续轮询');
});

test('收尾释放临时句柄并清理监听与定时器', async () => {
  const clock = makeTimers();
  const frames = {
    delivered: 0,
    list: [makeFrame(1, 'drag', { input: 1, script: 2 })],
  };
  const analyzer = analyzerWith(fakeFetch(frames), clock);
  let events = 0;
  analyzer.on(() => { events++; });
  await analyzer.start('drag');
  await clock.runAll();
  assert.equal(analyzer.snapshot().tempHandleCount, 0, '请求结束后临时句柄应立即释放');

  await analyzer.destroy();
  assert.equal(clock.pending(), 0);
  assert.equal(analyzer.snapshot().status, STATUS.ENDED);
  const before = events;
  analyzer.emit({ type: 'after-destroy' });
  assert.equal(events, before, 'destroy 后监听器必须全部清理');
});

test('会话创建失败时不进入运行状态', async () => {
  const clock = makeTimers();
  const analyzer = analyzerWith(fakeFetch(null, { failStart: true }), clock);
  await assert.rejects(() => analyzer.start('drag'), /HTTP 500/);
  assert.equal(analyzer.snapshot().status, STATUS.IDLE);
  assert.equal(clock.pending(), 0);
});
