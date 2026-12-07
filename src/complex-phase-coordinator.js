import { EventEmitter } from './events.js';
import { PhaseCoordinator } from './phase-coordinator.js';
import { DefaultScheduler } from './scheduler.js';

/**
 * Coordination layer for scenarios where the user switches target objects or
 * changes conditions mid-animation. It adds:
 *
 *  - versioned contexts with a change log between rollback points,
 *  - late-result quarantine for responses arriving after a context switch,
 *  - conflict retention: contradictory sources are both kept, never overwritten.
 */
export class ComplexPhaseCoordinator extends EventEmitter {
  constructor(options = {}) {
    super();
    this._scheduler = options.scheduler ?? new DefaultScheduler();
    this._reducedMotion = Boolean(options.reducedMotion);
    this._coordinator = null;
    this._version = 0;
    this._context = null;
    this._changeLog = [];
    this._lateResults = [];
    this._appliedResults = new Map();
    this._conflicts = new Map();
  }

  get version() {
    return this._version;
  }

  get context() {
    return this._context ? structuredClone(this._context) : null;
  }

  get changeLog() {
    return this._changeLog.map((entry) => structuredClone(entry));
  }

  get lateResults() {
    return this._lateResults.map((entry) => structuredClone(entry));
  }

  get conflicts() {
    return [...this._conflicts.values()].map((entry) => structuredClone(entry));
  }

  /**
   * Begin coordinating a new context. If a previous context is in flight it is
   * interrupted first; the returned change log lists everything that happened
   * since the earlier context so callers can show what is being rolled back.
   */
  switchContext(context, config) {
    const previous = this._context;
    const previousVersion = this._version;
    const previousChanges = previous ? this._changesSince(previous.version) : [];

    if (this._coordinator?.isRunning) {
      this._coordinator.interrupt('context-switch');
    }

    this._version += 1;
    this._context = {
      version: this._version,
      objectId: context.objectId,
      conditions: structuredClone(context.conditions ?? {}),
      startedAt: Date.now(),
    };
    this._appliedResults = new Map();
    this._conflicts = new Map();

    this._changeLog.push({
      type: 'context-switch',
      fromVersion: previousVersion,
      toVersion: this._version,
      fromObject: previous?.objectId ?? null,
      toObject: this._context.objectId,
      rolledBackChanges: previousChanges,
    });

    this._coordinator = new PhaseCoordinator({
      scheduler: this._scheduler,
      reducedMotion: this._reducedMotion,
    });
    const run = this._coordinator.start({
      targets: config.targets,
      phases: config.phases,
      reducedMotion: this._reducedMotion,
    });
    return { run, context: this.context, rolledBackChanges: previousChanges };
  }

  /** Interrupt the active complex run and return the checkpoint converged on. */
  interrupt(reason) {
    if (!this._coordinator) return null;
    const runId = this._coordinator.interrupt(reason);
    this._changeLog.push({
      type: 'interrupt',
      version: this._version,
      reason: reason ?? 'user-action',
      at: Date.now(),
    });
    return runId;
  }

  cancel(reason) {
    if (!this._coordinator) return null;
    const runId = this._coordinator.cancel(reason);
    this._changeLog.push({
      type: 'cancel',
      version: this._version,
      reason: reason ?? 'user-cancel',
      at: Date.now(),
    });
    return runId;
  }

  _changesSince(version) {
    return this._changeLog
      .filter((entry) => {
        const entryVersion = entry.version ?? entry.toVersion;
        return entryVersion >= version;
      })
      .map((entry) => structuredClone(entry));
  }

  /**
   * Submit an asynchronous result. Each result is tagged with the context
   * version it was produced for.
   *
   *  - stale versions are quarantined as late results instead of mutating state,
   *  - different sources disagreeing on the same key are both retained as a
   *    conflict; neither source is silently overwritten.
   */
  submitResult(result) {
    if (!this._context) {
      throw new Error('submitResult requires an active context');
    }
    const envelope = {
      key: String(result.key),
      source: String(result.source),
      version: Number(result.version),
      payload: structuredClone(result.payload ?? null),
      receivedAt: Date.now(),
    };

    if (envelope.version !== this._version) {
      const late = { ...envelope, currentVersion: this._version };
      this._lateResults.push(late);
      this._changeLog.push({
        type: 'late-result',
        version: this._version,
        key: envelope.key,
        fromVersion: envelope.version,
        at: envelope.receivedAt,
      });
      return { accepted: false, reason: 'late', entry: structuredClone(late) };
    }

    const existing = this._appliedResults.get(envelope.key);
    if (existing && !this._deepEqual(existing.payload, envelope.payload)) {
      const conflict = {
        key: envelope.key,
        version: this._version,
        sources: [
          { source: existing.source, payload: existing.payload, version: existing.version },
          { source: envelope.source, payload: envelope.payload, version: envelope.version },
        ],
        detectedAt: envelope.receivedAt,
      };
      this._conflicts.set(envelope.key, conflict);
      this._changeLog.push({
        type: 'conflict',
        version: this._version,
        key: envelope.key,
        sources: conflict.sources.map((entry) => entry.source),
        at: envelope.receivedAt,
      });
      // Keep both sources: the first applied result stays in place while the
      // contradictory one remains queryable via conflicts.
      return { accepted: false, reason: 'conflict', entry: structuredClone(conflict) };
    }

    this._appliedResults.set(envelope.key, envelope);
    this._changeLog.push({
      type: 'result-applied',
      version: this._version,
      key: envelope.key,
      source: envelope.source,
      at: envelope.receivedAt,
    });
    return { accepted: true, reason: 'applied', entry: structuredClone(envelope) };
  }

  getResult(key) {
    const entry = this._appliedResults.get(String(key));
    return entry ? structuredClone(entry) : null;
  }

  getConflict(key) {
    const entry = this._conflicts.get(String(key));
    return entry ? structuredClone(entry) : null;
  }

  _deepEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
}
