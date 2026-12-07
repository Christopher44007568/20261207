import { EventEmitter, EVENTS } from './events.js';
import { AbortError, DefaultScheduler } from './scheduler.js';

export const PHASES = Object.freeze(['enter', 'wait', 'exit']);

const DEFAULT_STATES = Object.freeze({
  initial: 'hidden',
  active: 'active',
  final: 'hidden',
});

function normalizeTargets(targets) {
  const map = new Map();
  for (const target of targets) {
    if (!target || typeof target.id !== 'string' || typeof target.applyVisual !== 'function') {
      throw new TypeError('each target needs an id and applyVisual()');
    }
    if (map.has(target.id)) {
      throw new Error(`duplicate target id: ${target.id}`);
    }
    map.set(target.id, target);
  }
  if (map.size === 0) throw new Error('at least one target is required');
  return map;
}

function normalizePhases(phases = {}) {
  const read = (name, fallback) => Number(phases[name]?.delayMs ?? fallback);
  return {
    enter: { delayMs: read('enter', 240) },
    wait: { delayMs: read('wait', 1200) },
    exit: { delayMs: read('exit', 200) },
  };
}

/**
 * Coordinates enter/wait/exit phases across multiple elements.
 *
 * Every phase boundary is a checkpoint where visual state equals business
 * state. A user action may interrupt any phase; the coordinator then rolls
 * every element back to the most recent checkpoint so the two stay in sync.
 */
export class PhaseCoordinator extends EventEmitter {
  constructor(options = {}) {
    super();
    this._scheduler = options.scheduler ?? new DefaultScheduler();
    this._reducedMotion = Boolean(options.reducedMotion);
    this._running = null;
    this._checkpoints = [];
    this._records = new Map();
    this._targets = new Map();
    this._runCounter = 0;
  }

  get isRunning() {
    return this._running !== null;
  }

  get reducedMotion() {
    return this._reducedMotion;
  }

  get checkpoints() {
    return this._checkpoints.map((checkpoint) => structuredClone(checkpoint));
  }

  getBusinessState(targetId) {
    return this._records.get(targetId)?.businessState ?? null;
  }

  getVisualState(targetId) {
    return this._records.get(targetId)?.visualState ?? null;
  }

  /** Snapshot of every element; visual and business state agree at rest. */
  snapshot() {
    return [...this._records.values()].map((record) => ({ ...record }));
  }

  start(config) {
    if (this.isRunning) {
      throw new Error('a coordinated run is already in progress; interrupt or cancel it first');
    }
    this._targets = normalizeTargets(config.targets);
    this._phaseTiming = normalizePhases(config.phases);
    if (typeof config.reducedMotion === 'boolean') {
      this._reducedMotion = config.reducedMotion;
    }
    this._checkpoints = [];
    this._records = new Map();
    for (const [id, target] of this._targets) {
      const states = { ...DEFAULT_STATES, ...target.states };
      this._records.set(id, {
        targetId: id,
        visualState: states.initial,
        businessState: states.initial,
        timerHeld: false,
      });
    }
    this._captureCheckpoint(null);
    return this._launch({ mode: 'run' });
  }

  _launch(params) {
    const runId = ++this._runCounter;
    const controller = new AbortController();
    const run = {
      runId,
      signal: controller.signal,
      abort: () => controller.abort(),
      reason: null,
      capture: params.capture !== false,
      mode: params.mode,
      targetFilter: params.targetFilter ?? null,
    };
    this._running = run;
    const done = this._drive(run).then(
      (result) => {
        if (this._running?.runId === runId) this._running = null;
        return result;
      },
      (error) => {
        if (this._running?.runId === runId) this._running = null;
        throw error;
      },
    );
    done.runId = runId;
    return done;
  }

  async _drive(run) {
    try {
      for (const phase of PHASES) {
        await this._executePhase(run, phase);
      }
      if (run.mode === 'run') {
        this.emit(EVENTS.COMPLETE, { runId: run.runId, snapshot: this.snapshot() });
      }
      return { status: 'complete', runId: run.runId, snapshot: this.snapshot() };
    } catch (error) {
      if (!(error instanceof AbortError)) throw error;
      const rollback = this._rollbackToCheckpoint(run);
      const isCancel = run.reason === 'cancel';
      if (isCancel) {
        for (const target of this._targets.values()) target.release?.();
      }
      const payload = {
        runId: run.runId,
        reason: isCancel ? (run.cancelLabel ?? 'user-cancel') : run.reason,
        phase: run.phase ?? null,
        checkpointId: rollback.id,
        snapshot: this.snapshot(),
      };
      if (isCancel) {
        this.emit(EVENTS.CANCELED, payload);
        return { status: 'canceled', ...payload };
      }
      this.emit(EVENTS.INTERRUPTED, payload);
      return { status: 'interrupted', ...payload };
    }
  }

  async _executePhase(run, phase) {
    run.phase = phase;
    this.emit(EVENTS.PHASE_CHANGE, { phase, runId: run.runId, reducedMotion: this._reducedMotion });

    if (phase === 'wait') {
      await this._executeWait(run);
      return;
    }

    const recordKey = phase === 'enter' ? 'active' : 'final';
    const delayMs = this._reducedMotion ? 0 : this._phaseTiming[phase].delayMs;

    for (const [id, target] of this._targets) {
      if (run.targetFilter && !run.targetFilter.has(id)) continue;
      const states = { ...DEFAULT_STATES, ...target.states };
      const record = this._records.get(id);
      record.visualState = states[recordKey];
      if (run.capture) record.businessState = states[recordKey];
      target.applyVisual({
        phase,
        visualState: states[recordKey],
        reducedMotion: this._reducedMotion,
        delayMs,
      });
    }
    await this._scheduler.wait(delayMs, run.signal);

    if (run.capture) await this._checkpoint(run, phase);
  }

  async _executeWait(run) {
    // Reduced motion skips the hold entirely so the user lands in the final
    // operable state without any timer ownership.
    if (this._reducedMotion) {
      await this._scheduler.yield(run.signal);
      return;
    }

    for (const [id] of this._targets) {
      if (run.targetFilter && !run.targetFilter.has(id)) continue;
      this._records.get(id).timerHeld = true;
    }
    try {
      await this._scheduler.wait(this._phaseTiming.wait.delayMs, run.signal);
      if (run.capture) await this._checkpoint(run, 'wait');
    } finally {
      for (const [id] of this._targets) {
        const record = this._records.get(id);
        if (record) record.timerHeld = false;
      }
    }
  }

  _captureCheckpoint(afterPhase) {
    const checkpoint = {
      id: `cp-${this._checkpoints.length}`,
      afterPhase,
      sequence: this._checkpoints.length,
      elements: this.snapshot(),
    };
    this._checkpoints.push(checkpoint);
    this.emit(EVENTS.CHECKPOINT, structuredClone(checkpoint));
    return checkpoint;
  }

  async _checkpoint(run, afterPhase) {
    this._captureCheckpoint(afterPhase);
    await this._scheduler.yield(run.signal);
  }

  _rollbackToCheckpoint(run) {
    const checkpoint = this._checkpoints[this._checkpoints.length - 1];
    for (const frozen of checkpoint.elements) {
      const target = this._targets.get(frozen.targetId);
      const record = this._records.get(frozen.targetId);
      if (!target || !record) continue;
      record.visualState = frozen.businessState;
      record.businessState = frozen.businessState;
      record.timerHeld = false;
      target.applyVisual({
        phase: 'rollback',
        visualState: frozen.businessState,
        reducedMotion: this._reducedMotion,
        delayMs: 0,
      });
      target.release?.();
    }
    return checkpoint;
  }

  /**
   * Interrupt the active phase with a user action. Every element rolls back to
   * the latest checkpoint, so visual and business states converge again.
   */
  interrupt(reason = 'user-action') {
    const run = this._running;
    if (!run) return null;
    run.reason = reason;
    run.abort();
    return run.runId;
  }

  /**
   * Cancel the animation: roll back, then release timers and remove inline
   * style ownership via the targets' release() hook.
   */
  cancel(reason = 'user-cancel') {
    const run = this._running;
    if (!run) return null;
    run.reason = 'cancel';
    run.cancelLabel = reason;
    run.abort();
    return run.runId;
  }

  /**
   * Replay only the given target ids. Other elements keep their current
   * visual state and are never touched. An in-flight run is interrupted first.
   */
  async replay(targetIds, overrides = {}) {
    if (!Array.isArray(targetIds) || targetIds.length === 0) {
      throw new Error('replay requires at least one target id');
    }
    const targetFilter = new Set(targetIds);
    for (const id of targetFilter) {
      if (!this._targets.has(id)) throw new Error(`unknown target id: ${id}`);
    }
    if (this.isRunning) {
      this.interrupt('replay-supersede');
      await Promise.resolve();
    }
    if (this._checkpoints.length === 0) {
      throw new Error('cannot replay before start() has established a checkpoint');
    }

    const latest = this._checkpoints[this._checkpoints.length - 1];
    for (const id of targetFilter) {
      const frozen = latest.elements.find((el) => el.targetId === id);
      const target = this._targets.get(id);
      const record = this._records.get(id);
      record.visualState = frozen.businessState;
      record.businessState = frozen.businessState;
      target.applyVisual({
        phase: 'replay-restore',
        visualState: frozen.businessState,
        reducedMotion: this._reducedMotion,
        delayMs: 0,
      });
    }

    if (typeof overrides.reducedMotion === 'boolean') {
      this._reducedMotion = overrides.reducedMotion;
    }
    const result = await this._launch({ mode: 'replay', targetFilter, capture: false });
    return { ...result, replayed: [...targetFilter] };
  }

  get latestCheckpoint() {
    const checkpoint = this._checkpoints[this._checkpoints.length - 1];
    return checkpoint ? structuredClone(checkpoint) : null;
  }
}
