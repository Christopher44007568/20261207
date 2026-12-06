// PhaseController orchestrates one orientation-phase run: stamped requests,
// stale-response protection, one-shot background version handling and the
// audit trail with data source and failing step for every failure.

import { RequestGuard, AuditLog } from './requestguard.js';
import { ApiClient } from './api.js';

export class PhaseController extends EventTarget {
  constructor({ api, storage } = {}) {
    super();
    this.api = api || new ApiClient();
    this.guard = new RequestGuard();
    this.audit = new AuditLog(storage);
    this.filter = 'stable';
    this.phase = 'portrait';
    this.lastResult = null;
    this.confirmedResults = new Map();
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  setFilter(filter) {
    if (filter === this.filter) return;
    this.guard.setFilter(filter);
    this.filter = filter;
    this.emit('filterchanged', {
      filter,
      archives: this.guard.archives,
    });
  }

  setPhase(phase) {
    if (phase === this.phase) return;
    this.phase = phase;
    this.emit('phasechanged', { phase });
  }

  // Main sample load for the current filter/phase. A late response from an
  // older request is dropped and never replaces a confirmed result.
  async loadSample({ injectedError } = {}) {
    const token = this.guard.begin(this.phase, { kind: 'sample' });
    this.emit('requeststart', { token });
    try {
      if (injectedError) {
        const err = new Error(`injected failure at ${injectedError}`);
        err.atStep = injectedError;
        err.dataSource = `injected://${this.filter}/${this.phase}`;
        throw err;
      }
      const result = await this.api.fetchSample({
        filter: this.filter,
        phase: this.phase,
        token,
      });
      if (this.guard.isStale(token)) {
        this.audit.record({
          kind: 'stale-response',
          filter: token.filter,
          phase: token.phase,
          version: result.version,
          dataSource: result.dataSource,
          atStep: 'freshness-check',
          status: 'discarded',
        });
        this.emit('staledropped', { token, result });
        return null;
      }
      const confirmed = this.confirmedResults.has(this._resultKey(token));
      if (!this.guard.canApply(token, confirmed)) {
        this.emit('confirmedprotected', { token });
        return null;
      }
      this.lastResult = result;
      this.audit.record({
        kind: 'sample-applied',
        filter: token.filter,
        phase: token.phase,
        version: result.version,
        dataSource: result.dataSource,
        atStep: null,
        status: 'applied',
      });
      this.emit('sampleapplied', { result, token });
      return result;
    } catch (err) {
      const entry = this.audit.record({
        kind: 'sample-error',
        filter: token.filter,
        phase: token.phase,
        version: null,
        dataSource: err.dataSource || 'unknown',
        atStep: err.atStep || 'unknown',
        status: 'failed',
        error: err.message,
      });
      this.emit('phaseerror', { error: err, entry, token });
      return null;
    }
  }

  // Background new-version push while the orientation phase is open. The
  // (filter, phase, version) triple is processed exactly once.
  async handleBackgroundVersion({ injectedError } = {}) {
    const token = this.guard.begin(this.phase, { kind: 'version-event' });
    try {
      let event;
      if (injectedError) {
        event = {
          filter: this.filter,
          phase: this.phase,
          version: this.lastResult?.version || 'unknown',
          dataSource: `injected://version/${this.filter}/${this.phase}`,
          atStep: injectedError,
          status: 'failed',
          error: `injected failure at ${injectedError}`,
        };
      } else {
        const resp = await this.api.fetchVersionEvent({
          filter: this.filter,
          phase: this.phase,
          token,
        });
        if (this.guard.isStale(token)) {
          this.audit.record({
            kind: 'stale-version',
            filter: token.filter,
            phase: token.phase,
            version: resp.version,
            dataSource: resp.dataSource,
            atStep: 'freshness-check',
            status: 'discarded',
          });
          return null;
        }
        event = {
          filter: this.filter,
          phase: this.phase,
          version: resp.version,
          dataSource: resp.dataSource,
          status: 'processed',
        };
      }
      const entry = this.audit.recordVersionOnce(event);
      if (!entry) {
        this.emit('versionduplicate', { event });
        return null;
      }
      this.emit('versionprocessed', { entry });
      return entry;
    } catch (err) {
      const entry = this.audit.recordVersionOnce({
        filter: this.filter,
        phase: this.phase,
        version: this.lastResult?.version || 'unknown',
        dataSource: err.dataSource || 'unknown',
        atStep: err.atStep || 'unknown',
        status: 'failed',
        error: err.message,
      });
      this.emit('phaseerror', { error: err, entry, token });
      return entry;
    }
  }

  confirmResult(phase, note) {
    const key = `${this.filter}/${phase}`;
    this.confirmedResults.set(key, {
      note,
      at: new Date().toISOString(),
      version: this.lastResult?.version || null,
    });
    this.audit.record({
      kind: 'confirm',
      filter: this.filter,
      phase,
      version: this.lastResult?.version || null,
      dataSource: this.lastResult?.dataSource || 'local-session',
      atStep: 'confirm-result',
      status: 'confirmed',
    });
  }

  // Demo helper: fire a stale request that resolves after the newest one.
  async simulateLateRequest(delayedFetch) {
    const oldToken = this.guard.begin(this.phase, { kind: 'late-demo' });
    const newer = this.guard.begin(this.phase, { kind: 'sample' });
    const [late, current] = await Promise.all([
      delayedFetch(oldToken),
      this.api.fetchSample({
        filter: this.filter,
        phase: this.phase,
        token: newer,
      }),
    ]);
    this.guard.accept(newer);
    this.lastResult = current;
    const stale = this.guard.isStale(oldToken);
    if (stale) {
      this.audit.record({
        kind: 'stale-response',
        filter: oldToken.filter,
        phase: oldToken.phase,
        version: late.version,
        dataSource: late.dataSource,
        atStep: 'freshness-check',
        status: 'discarded',
      });
    }
    this.emit('latedemo', { stale, kept: current, dropped: late });
    return { stale, kept: current, dropped: late };
  }

  _resultKey(token) {
    return `${token.filter}/${token.phase}`;
  }
}
