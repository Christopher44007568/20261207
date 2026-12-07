import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunController, RUN_STATUS, makeRunId } from '../src/run-controller.js';

const resultEvent = (runId, scenarioId, verdict = 'fail') => ({
  type: 'scenario-result',
  runId,
  scenarioId,
  seq: 0,
  result: { runId, scenarioId, verdict, summary: { moved: 1 } },
});

test('makeRunId 唯一且带前缀', () => {
  const ids = new Set(Array.from({ length: 50 }, () => makeRunId()));
  assert.equal(ids.size, 50);
  assert.ok([...ids].every((id) => id.startsWith('lr-')));
});

test('新一代运行隔离旧代次迟到结果', () => {
  const ctrl = new RunController();
  const states = [];
  ctrl.subscribe((s) => states.push(s.status));

  const token1 = ctrl.start({ runId: 'r1', scenarioIds: ['font-replacement'] });
  const token2 = ctrl.start({ runId: 'r2', scenarioIds: ['font-replacement'] });
  assert.notEqual(token1, token2);

  // 旧轮次的迟到成功结果必须被丢弃。
  const stale = ctrl.handleEvent(token1, resultEvent('r1', 'font-replacement'));
  assert.equal(stale.stale, true);
  assert.equal(ctrl.getState().items.length, 0);

  // 新轮次结果正常进入。
  ctrl.handleEvent(token2, resultEvent('r2', 'font-replacement'));
  assert.equal(ctrl.getState().items.length, 1);
  ctrl.handleEvent(token2, { type: 'run-complete', runId: 'r2' });
  assert.equal(ctrl.getState().status, RUN_STATUS.SUCCEEDED);
  assert.ok(states.includes(RUN_STATUS.RUNNING));
  assert.ok(states.includes(RUN_STATUS.SUCCEEDED));
});

test('运行级失败清空本轮部分结果且不展示混合内容', () => {
  const ctrl = new RunController();
  const token = ctrl.start({ runId: 'rf', scenarioIds: ['font-replacement', 'image-insertion'] });
  ctrl.handleEvent(token, resultEvent('rf', 'font-replacement'));
  assert.equal(ctrl.getState().items.length, 1);

  const outcome = ctrl.fail(token, { code: 'INJECTED_RUN_FAILURE', message: '故障注入' });
  assert.equal(outcome.failed, true);
  const state = ctrl.getState();
  assert.equal(state.status, RUN_STATUS.FAILED);
  assert.equal(state.items.length, 0, '失败后不得保留部分场景结果形成混合展示');
  assert.equal(state.error.code, 'INJECTED_RUN_FAILURE');

  // 失败后旧 token 的事件仍然不能写入。
  const late = ctrl.handleEvent(token, resultEvent('rf', 'image-insertion'));
  assert.equal(late.stale, true);
  assert.equal(ctrl.getState().items.length, 0);
});

test('多场景中单个场景错误产生可辨认的部分失败', () => {
  const ctrl = new RunController();
  const token = ctrl.start({ runId: 'rb', scenarioIds: ['a', 'b', 'c'] });
  ctrl.handleEvent(token, resultEvent('rb', 'a', 'fail'));
  ctrl.handleEvent(token, { type: 'scenario-error', runId: 'rb', scenarioId: 'b', error: { code: 'E', message: 'boom' } });
  ctrl.handleEvent(token, resultEvent('rb', 'c', 'pass'));
  ctrl.handleEvent(token, { type: 'run-complete', runId: 'rb' });
  const state = ctrl.getState();
  assert.equal(state.status, RUN_STATUS.PARTIAL);
  assert.equal(state.items.length, 3);
  assert.equal(ctrl.getItem('b').kind, 'error');
  assert.equal(ctrl.getItem('a').result.verdict, 'fail');
});

test('结果不完整时收口为失败并丢弃残缺集合', () => {
  const ctrl = new RunController();
  const token = ctrl.start({ runId: 'ri', scenarioIds: ['a', 'b'] });
  ctrl.handleEvent(token, resultEvent('ri', 'a'));
  ctrl.handleEvent(token, { type: 'run-complete', runId: 'ri' });
  const state = ctrl.getState();
  assert.equal(state.status, RUN_STATUS.FAILED);
  assert.equal(state.items.length, 0);
  assert.match(state.error.message, /b/);
});

test('destroy 后专属状态与订阅全部销毁，事件不再写入', () => {
  const ctrl = new RunController();
  let calls = 0;
  ctrl.subscribe(() => { calls += 1; });
  const token = ctrl.start({ runId: 'rd', scenarioIds: ['a'] });
  assert.ok(calls >= 1);
  const callsBeforeDestroy = calls;
  ctrl.destroy();
  assert.equal(ctrl.getState().status, RUN_STATUS.DESTROYED);
  assert.throws(() => ctrl.start({ runId: 'new', scenarioIds: ['a'] }), /已销毁/);
  const handled = ctrl.handleEvent(token, resultEvent('rd', 'a'));
  assert.equal(handled.stale, true);
  assert.equal(calls, callsBeforeDestroy, '销毁后不得再通知订阅者');
});

test('cancel 使当前代次作废', () => {
  const ctrl = new RunController();
  const token = ctrl.start({ runId: 'rc', scenarioIds: ['a'] });
  ctrl.cancel();
  assert.equal(ctrl.getState().status, RUN_STATUS.CANCELLED);
  assert.equal(ctrl.handleEvent(token, resultEvent('rc', 'a')).stale, true);
});
