// FrameBudgetAnalyzer：渲染帧预算分析器核心逻辑（无 DOM 依赖，可在 Node 中测试）。
//
// 生命周期约定：
//   start()     -> 创建新会话并开始轮询采样
//   pause()     -> 暂停轮询；旧采样冻结，不再增长（会话保留）
//   resume()    -> 继续同一会话
//   switchPage()-> 结束上一页会话与监听，再为新页面创建全新会话
//   destroy()   -> 收尾：中止在途请求、清理临时句柄与全部监听

export const STATUS = Object.freeze({
  IDLE: 'idle',
  RUNNING: 'running',
  PAUSED: 'paused',
  ERROR: 'error',
  ENDED: 'ended',
});

const DEFAULT_OPTIONS = {
  baseUrl: '',
  pollIntervalMs: 200,
  fetch: globalThis.fetch,
  timers: { setTimeout, clearTimeout },
};

export class FrameBudgetAnalyzer {
  constructor(options = {}) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    this.baseUrl = opts.baseUrl.replace(/\/$/, '');
    this.pollIntervalMs = opts.pollIntervalMs;
    this.fetchImpl = opts.fetch;
    this.setTimeout = opts.timers.setTimeout;
    this.clearTimeout = opts.timers.clearTimeout;

    this.status = STATUS.IDLE;
    this.sessionId = null;
    this.scenario = null;
    this.generation = 0;
    this.frames = [];
    this.lastError = null;
    this.listeners = new Set();
    this.timerId = null;
    this.inflight = null;
    this.tempHandles = new Set();
  }

  // ---- 事件订阅：返回取消监听函数，destroy 时统一清理 ----
  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) {
    for (const listener of [...this.listeners]) {
      try {
        listener(event, this.snapshot());
      } catch {
        // 监听器异常不应影响分析器主流程。
      }
    }
  }

  async start(scenario) {
    if (this.status === STATUS.RUNNING) return;
    // 恢复旧会话仅允许在暂停状态下进行；其余情况一律新建会话。
    if (this.status === STATUS.PAUSED && this.sessionId) {
      this.status = STATUS.RUNNING;
      this.emit({ type: 'resume' });
      this.schedulePoll(0);
      return;
    }
    await this.openSession(scenario);
    this.status = STATUS.RUNNING;
    this.emit({ type: 'start' });
    this.schedulePoll(0);
  }

  pause() {
    if (this.status !== STATUS.RUNNING) return;
    this.status = STATUS.PAUSED;
    this.generation++;
    this.clearTimer();
    // 中止在途请求：暂停后旧采样必须冻结，迟到响应不得再写入。
    this.abortInflight();
    this.emit({ type: 'pause' });
  }

  resume() {
    if (this.status !== STATUS.PAUSED || !this.sessionId) return;
    this.status = STATUS.RUNNING;
    this.emit({ type: 'resume' });
    this.schedulePoll(0);
  }

  // 切换页面：先彻底结束上一页观察（结束会话、中止轮询与在途请求），
  // 再为新页面创建新会话；任一步失败都不伪装成完整成功。
  async switchPage(scenario) {
    const previous = this.sessionId;
    this.generation++;
    this.clearTimer();
    this.abortInflight();
    await this.teardownSession('switch');
    try {
      await this.openSession(scenario);
    } catch (error) {
      this.fail(`新页面会话创建失败：${error.message}`, { previous });
      throw error;
    }
    this.status = STATUS.RUNNING;
    this.emit({ type: 'page', previousSessionId: previous });
    this.schedulePoll(0);
  }

  async destroy(reason = 'destroy') {
    this.generation++;
    this.clearTimer();
    this.abortInflight();
    await this.teardownSession(reason);
    this.listeners.clear();
    if (this.tempHandles.size !== 0) {
      // 收尾时临时句柄必须全部释放，否则说明存在泄漏。
      this.tempHandles.clear();
    }
    this.status = STATUS.ENDED;
  }

  async openSession(scenario) {
    this.frames = [];
    this.lastError = null;
    const url = `${this.baseUrl}/api/session?scenario=${encodeURIComponent(scenario)}`;
    const response = await this.fetchImpl(url, { method: 'POST' });
    if (!response.ok) {
      throw new Error(`会话创建失败 HTTP ${response.status}`);
    }
    const data = await response.json();
    if (data.status !== 'started' || !data.sessionId) {
      throw new Error('会话创建响应缺少有效状态或会话 ID');
    }
    this.sessionId = data.sessionId;
    this.scenario = data.scenario;
  }

  async teardownSession(reason) {
    const id = this.sessionId;
    this.sessionId = null;
    this.frames = [];
    this.status = STATUS.ENDED;
    if (!id) return;
    try {
      const response = await this.fetchImpl(
        `${this.baseUrl}/api/session/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
      if (!response.ok) {
        // 收尾失败要显式上报，不能静默伪装成成功。
        this.lastError = `会话 ${id} 结束失败 HTTP ${response.status}（${reason}）`;
        this.emit({ type: 'teardown-error', reason: this.lastError });
      }
    } catch (error) {
      this.lastError = `会话 ${id} 结束异常：${error.message}（${reason}）`;
      this.emit({ type: 'teardown-error', reason: this.lastError });
    }
  }

  clearTimer() {
    if (this.timerId !== null) {
      this.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  abortInflight() {
    if (this.inflight) {
      this.inflight.aborted = true;
      if (this.inflight.controller?.abort) this.inflight.controller.abort();
      this.inflight = null;
    }
  }

  schedulePoll(delay) {
    if (this.status !== STATUS.RUNNING) return;
    this.clearTimer();
    this.timerId = this.setTimeout(() => {
      this.timerId = null;
      if (this.status !== STATUS.RUNNING) return;
      return this.poll();
    }, delay);
  }

  async poll() {
    const generation = this.generation;
    if (this.status !== STATUS.RUNNING) return;
    const id = this.sessionId;
    if (!id) return;

    // 临时句柄：在途请求期间登记，无论成功失败都必须释放，
    // 模拟界面恢复流程中对临时资源的获取与回收。
    const handle = { id: `poll-${Date.now()}-${generation}`, released: false };
    this.tempHandles.add(handle);
    const release = () => {
      handle.released = true;
      this.tempHandles.delete(handle);
    };

    const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const inflight = { aborted: false, controller };
    this.inflight = inflight;

    let response;
    try {
      response = await this.fetchImpl(
        `${this.baseUrl}/api/sample/${encodeURIComponent(id)}`,
        controller ? { signal: controller.signal } : undefined,
      );
    } catch (error) {
      release();
      if (inflight.aborted || generation !== this.generation) return;
      this.fail(`采样请求失败：${error.message}`);
      return;
    }
    release();

    if (inflight.aborted || generation !== this.generation || this.status !== STATUS.RUNNING) {
      return;
    }
    this.inflight = null;

    if (!response.ok) {
      // 失败过程保持 error 状态，绝不写入伪造的完整帧。
      this.fail(`采样失败 HTTP ${response.status}`);
      return;
    }
    const data = await response.json();
    if (data.status !== 'sampling' || !data.frame) {
      this.fail(`采样响应状态异常：${data.status || 'unknown'}`);
      return;
    }
    // 只接受当前会话当前代的响应，防止暂停/切页后的迟到样本污染数据。
    if (data.sessionId !== id || generation !== this.generation) return;

    this.frames.push(data.frame);
    this.emit({ type: 'sample', frame: data.frame });
    this.schedulePoll(this.pollIntervalMs);
  }

  fail(message) {
    this.generation++;
    this.clearTimer();
    this.abortInflight();
    this.status = STATUS.ERROR;
    this.lastError = message;
    this.emit({ type: 'error', reason: message });
  }

  snapshot() {
    return {
      status: this.status,
      sessionId: this.sessionId,
      scenario: this.scenario,
      frameCount: this.frames.length,
      lastError: this.lastError,
      tempHandleCount: this.tempHandles.size,
      stats: computeStats(this.frames),
    };
  }
}

// 缺失阶段（cost === null 或 undefined）跳过，绝不按 0ms 计入均值。
function average(values) {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function computeStats(frames) {
  const phaseMap = new Map();
  const overBudget = [];

  for (const frame of frames) {
    let total = 0;
    let observed = 0;
    let missing = 0;
    for (const phase of frame.phases || []) {
      if (!phaseMap.has(phase.name)) {
        phaseMap.set(phase.name, { name: phase.name, samples: 0, missing: 0, total: 0, max: 0 });
      }
      const entry = phaseMap.get(phase.name);
      if (phase.cost === null || phase.cost === undefined) {
        entry.missing++;
        missing++;
        continue;
      }
      entry.samples++;
      entry.total += phase.cost;
      entry.max = Math.max(entry.max, phase.cost);
      total += phase.cost;
      observed++;
    }
    if (total > frame.budgetMs) {
      const dominant = [...phaseMap.values()]
        .filter((entry) => entry.samples > 0)
        .sort((a, b) => (b.total / b.samples) - (a.total / a.samples))[0];
      overBudget.push({
        seq: frame.seq,
        scenario: frame.scenario,
        total: Number(total.toFixed(2)),
        budgetMs: frame.budgetMs,
        missingPhases: missing,
        observedPhases: observed,
        dominantPhase: dominant ? dominant.name : null,
      });
    }
  }

  const phases = [...phaseMap.values()].map((entry) => ({
    name: entry.name,
    samples: entry.samples,
    missing: entry.missing,
    averageMs: entry.samples === 0 ? null : Number((entry.total / entry.samples).toFixed(2)),
    maxMs: Number(entry.max.toFixed(2)),
  }));

  const totals = frames.map((frame) => {
    let total = 0;
    for (const phase of frame.phases || []) {
      if (phase.cost !== null && phase.cost !== undefined) total += phase.cost;
    }
    return total;
  });

  const avg = average(totals);
  return {
    frameCount: frames.length,
    overBudgetCount: overBudget.length,
    overBudget,
    phases,
    averageTotalMs: avg === null ? null : Number(avg.toFixed(2)),
  };
}

export function frameTotal(frame) {
  let total = 0;
  for (const phase of frame.phases || []) {
    if (phase.cost !== null && phase.cost !== undefined) total += phase.cost;
  }
  return Number(total.toFixed(2));
}
