// 运行代次控制器：保证重复触发同类回归时，只有最新一代运行的结果能进入界面；
// 失败时清空本轮部分结果，杜绝“旧轮次 + 新轮次”的无法辨认混合结果。
// 关闭/重进界面时调用 destroy() 销毁该界面的全部专属运行状态。

export const RUN_STATUS = Object.freeze({
  IDLE: 'idle',
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  PARTIAL: 'partial',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  DESTROYED: 'destroyed',
});

export function makeRunId() {
  const rand = globalThis.crypto?.randomUUID?.()?.slice(0, 8)
    ?? Math.random().toString(36).slice(2, 10);
  return `lr-${Date.now().toString(36)}-${rand}`;
}

function normalizeError(error) {
  if (!error) return { code: 'UNKNOWN', message: '未知错误' };
  if (typeof error === 'string') return { code: 'ERROR', message: error };
  if (error.error && typeof error.error === 'object') return normalizeError(error.error);
  return { code: error.code ?? 'RUN_FAILED', message: error.message ?? String(error) };
}

export class RunController {
  constructor() {
    this.generation = 0;
    this.destroyed = false;
    this.listeners = new Set();
    this.state = this.initialState();
  }

  initialState() {
    return {
      generation: 0,
      runId: null,
      status: RUN_STATUS.IDLE,
      plan: null,
      items: [],
      error: null,
      startedAt: null,
      finishedAt: null,
      completeRequested: false,
    };
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getState() {
    return { ...this.state, items: this.state.items.map((item) => ({ ...item })) };
  }

  emit() {
    const snapshot = this.getState();
    for (const listener of [...this.listeners]) {
      try { listener(snapshot); } catch { /* 监听器异常不影响状态机 */ }
    }
  }

  // 开始新一代运行；旧代次的所有迟到事件都会被丢弃。
  start(plan) {
    if (this.destroyed) throw new Error('RunController 已销毁');
    this.generation += 1;
    const token = this.generation;
    this.state = {
      ...this.initialState(),
      generation: token,
      runId: plan.runId,
      plan: { ...plan, scenarioIds: [...plan.scenarioIds] },
      status: RUN_STATUS.RUNNING,
      startedAt: new Date().toISOString(),
    };
    this.emit();
    return token;
  }

  isCurrent(token, runId) {
    if (this.destroyed) return false;
    if (token !== this.generation) return false;
    if (runId && this.state.runId && runId !== this.state.runId) return false;
    return true;
  }

  // 处理一条来自 Go 并发下发流的事件。返回 { stale } 表示被代次隔离丢弃。
  handleEvent(token, event) {
    if (!this.isCurrent(token, event?.runId)) return { stale: true };
    const state = this.state;

    if (event.type === 'run-start') {
      return { stale: false };
    }
    if (event.type === 'run-error') {
      this.fail(token, event.error ?? { code: 'RUN_ERROR', message: '并发回归失败' });
      return { stale: false, failed: true };
    }
    if (event.type === 'scenario-result' && event.result) {
      this.upsertItem({
        scenarioId: event.scenarioId,
        kind: 'result',
        result: event.result,
        seq: event.seq ?? 0,
        dispatchedAt: event.dispatchedAt ?? null,
      });
      this.emit();
      return { stale: false };
    }
    if (event.type === 'scenario-error') {
      this.upsertItem({
        scenarioId: event.scenarioId,
        kind: 'error',
        error: normalizeError(event.error),
        seq: event.seq ?? 0,
        dispatchedAt: event.dispatchedAt ?? null,
      });
      this.emit();
      return { stale: false };
    }
    if (event.type === 'run-complete') {
      state.completeRequested = true;
      this.finish(token);
      return { stale: false };
    }
    return { stale: false, ignored: true };
  }

  upsertItem(item) {
    const idx = this.state.items.findIndex((existing) => existing.scenarioId === item.scenarioId);
    if (idx >= 0) this.state.items[idx] = item;
    else this.state.items.push(item);
  }

  getItem(scenarioId) {
    return this.state.items.find((item) => item.scenarioId === scenarioId) ?? null;
  }

  // 流正常结束后收口：按各场景独立结果决定成功/部分失败/不完整。
  finish(token) {
    if (!this.isCurrent(token)) return { stale: true };
    const state = this.state;
    if (state.status === RUN_STATUS.FAILED) return { stale: false };
    const expected = state.plan?.scenarioIds ?? [];
    const byId = new Map(state.items.map((item) => [item.scenarioId, item]));
    const missing = expected.filter((id) => !byId.has(id));
    const errorItems = state.items.filter((item) => item.kind === 'error');

    state.finishedAt = new Date().toISOString();
    if (missing.length > 0) {
      this.fail(token, {
        code: 'INCOMPLETE_RESULTS',
        message: `以下场景未收到并发结果：${missing.join('、')}；为避免混合展示，本轮结果已丢弃`,
      });
      return { stale: false, failed: true };
    }
    if (errorItems.length > 0) {
      state.status = RUN_STATUS.PARTIAL;
      state.error = null;
    } else {
      state.status = RUN_STATUS.SUCCEEDED;
      state.error = null;
    }
    this.emit();
    return { stale: false };
  }

  // 运行级失败：清空本轮已到达的部分结果，界面只呈现清晰失败态。
  fail(token, error) {
    if (!this.isCurrent(token)) return { stale: true };
    const normalized = normalizeError(error);
    this.state.status = RUN_STATUS.FAILED;
    this.state.error = normalized;
    this.state.items = [];
    this.state.finishedAt = new Date().toISOString();
    // 失败即关闭本代次：之后到达的同轮迟到事件也必须被隔离，
    // 避免失败界面与残余事件拼成无法辨认的混合结果。
    this.generation += 1;
    this.state.generation = this.generation;
    this.emit();
    return { stale: false, failed: true };
  }

  // 取消当前运行（切换/关闭时），代次作废。
  cancel() {
    this.generation += 1;
    this.state = { ...this.initialState(), generation: this.generation, status: RUN_STATUS.CANCELLED };
    this.emit();
  }

  // 关闭界面：销毁专属状态与全部订阅，之后任何迟到事件都不会再写入。
  destroy() {
    this.destroyed = true;
    this.generation += 1;
    this.listeners.clear();
    this.state = { ...this.initialState(), generation: this.generation, status: RUN_STATUS.DESTROYED };
  }
}
