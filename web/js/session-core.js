export const ATTEMPT_STATES = ['open', 'failed', 'reopened'];

export class AttemptGate {
  constructor(attemptId, epoch = 1) {
    if (!attemptId) throw new TypeError('attemptId is required');
    this.attemptId = attemptId;
    this.epoch = epoch;
    this.status = 'open';
    this.failedStep = '';
    this.accepted = [];
    this.late = [];
    this.history = [];
  }

  fail(attemptId, step) {
    if (this.status !== 'open' || !this.isCurrent(attemptId)) {
      return { accepted: false, reason: 'stale-attempt' };
    }
    this.status = 'failed';
    this.failedStep = step || 'unknown';
    this.history.push({
      attemptId: this.attemptId,
      epoch: this.epoch,
      status: 'failed',
      failedStep: this.failedStep,
      accepted: [...this.accepted],
    });
    return { accepted: true, reason: 'failed', failedStep: this.failedStep };
  }

  // A reopened episode always starts a clean data bucket. Rows from the old
  // attempt are closed over in history and cannot leak into this one.
  reopen(nextAttemptId) {
    if (!nextAttemptId) throw new TypeError('nextAttemptId is required');
    if (nextAttemptId === this.attemptId && this.status === 'open') {
      return this.snapshot();
    }
    this.attemptId = nextAttemptId;
    this.epoch += 1;
    this.status = 'reopened';
    this.failedStep = '';
    this.accepted = [];
    return this.snapshot();
  }

  isCurrent(attemptId) {
    return attemptId === this.attemptId && this.status !== 'failed';
  }

  ingest(attemptId, dataId, value) {
    if (this.status === 'failed' || !this.isCurrent(attemptId)) {
      const row = { attemptId, dataId, value, reason: 'late-from-previous-attempt' };
      this.late.push(row);
      return { accepted: false, reason: row.reason, row };
    }
    const row = { attemptId, dataId, value };
    this.accepted.push(row);
    return { accepted: true, reason: 'current-attempt', row };
  }

  snapshot() {
    return {
      attemptId: this.attemptId,
      epoch: this.epoch,
      status: this.status,
      failedStep: this.failedStep,
      accepted: [...this.accepted],
      late: [...this.late],
      history: this.history.map((item) => ({ ...item, accepted: [...item.accepted] })),
    };
  }
}

// RequestSequence gives filter changes a generation boundary. Responses from
// an older generation are rejected instead of racing into the current UI.
export class RequestSequence {
  constructor() {
    this.generation = 0;
    this.pending = new Set();
  }

  begin(reason = 'load') {
    this.generation += 1;
    const token = { generation: this.generation, id: `request-${this.generation}`, reason };
    this.pending.add(token);
    return token;
  }

  finish(token) {
    this.pending.delete(token);
    return token.generation === this.generation;
  }

  canApply(token) {
    return Boolean(token) && token.generation === this.generation;
  }

  invalidate(reason = 'filter-change') {
    this.generation += 1;
    const stale = [...this.pending];
    this.pending.clear();
    return { generation: this.generation, reason, stale };
  }
}

// The server returns both the current record and the rejected draft on 409.
// This helper refuses to collapse them into one "last write wins" value.
export function describeConflict(errorBody) {
  const details = errorBody?.error?.details;
  if (errorBody?.error?.code !== 'LAYOUT_REVISION_CONFLICT' || !details) {
    return null;
  }
  return {
    profileKey: details.profileKey,
    expectedRevision: details.expectedRevision,
    currentRevision: details.current?.revision,
    currentLayout: details.current?.layout,
    attemptedLayout: details.attemptedLayout,
    choice: 'unresolved',
  };
}
