/**
 * Thrown by abortable waits when a user interruption or cancellation fires.
 * Coordinators catch it internally; it never reaches user code.
 */
export class AbortError extends Error {
  constructor(message = 'aborted') {
    super(message);
    this.name = 'AbortError';
  }
}

function rejectIfAborted(signal) {
  if (signal?.aborted) throw new AbortError();
}

/**
 * Production scheduler backed by setTimeout. Every wait is abortable so an
 * interruption never leaves a dangling timer; yield() is an abortable
 * microtask checkpoint for phases without a timer.
 */
export class DefaultScheduler {
  async wait(delayMs, signal) {
    rejectIfAborted(signal);
    if (delayMs <= 0) return this.yield(signal);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new AbortError());
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async yield(signal) {
    rejectIfAborted(signal);
    await Promise.resolve();
    rejectIfAborted(signal);
  }
}

/**
 * Deterministic scheduler for tests. Time advances only via tick(); queued
 * jobs belonging to an aborted signal are rejected immediately. Zero-delay
 * waits become jobs due at the current instant rather than invisible
 * microtasks, so the phase loop stays fully observable.
 */
export class VirtualScheduler {
  constructor() {
    this._now = 0;
    this._seq = 0;
    this._jobs = [];
  }

  get now() {
    return this._now;
  }

  get pending() {
    return this._jobs.length;
  }

  wait(delayMs, signal) {
    rejectIfAborted(signal);
    const dueAt = this._now + Math.max(0, delayMs);
    const job = { id: ++this._seq, dueAt, signal };
    this._jobs.push(job);
    const promise = new Promise((resolve, reject) => {
      job.resolve = resolve;
      job.reject = reject;
    });
    signal?.addEventListener('abort', () => {
      this._jobs = this._jobs.filter((candidate) => candidate !== job);
      job.reject(new AbortError());
    }, { once: true });
    return promise;
  }

  async yield(signal) {
    await this.wait(0, signal);
  }

  /**
   * Advance virtual time by ms, resolving due jobs in chronological order.
   * Microtasks run between jobs, mirroring real event-loop ordering.
   */
  async tick(ms) {
    const deadline = this._now + ms;
    while (true) {
      this._rejectAbortedJobs();
      const next = [...this._jobs]
        .sort((a, b) => a.dueAt - b.dueAt || a.id - b.id)[0];
      if (!next) break;
      if (next.dueAt > deadline) break;
      this._now = next.dueAt;
      this._jobs = this._jobs.filter((job) => job !== next);
      next.resolve();
      await Promise.resolve();
      // A resolved job may synchronously enqueue a zero-delay continuation
      // (e.g. checkpoint capture). Keep draining until the queue stabilises.
      let idle = 0;
      while (this._jobs.length === 0 && idle < 8) {
        await Promise.resolve();
        idle += 1;
      }
    }
    this._now = deadline;
    // Flush continuations so state derived from the final resolved job (for
    // example checkpoint capture) is observable immediately after tick().
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
    this._rejectAbortedJobs();
  }

  /** Advance until the queue drains; phases enqueue their waits lazily. */
  async runAll() {
    let guard = 0;
    while (guard < 10_000) {
      this._rejectAbortedJobs();
      if (this._jobs.length === 0) {
        // Give phase continuations a chance to enqueue the next wait. If the
        // queue stays empty after flushing microtasks, the run truly finished.
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
        this._rejectAbortedJobs();
        if (this._jobs.length === 0) return;
      }
      const next = [...this._jobs]
        .sort((a, b) => a.dueAt - b.dueAt || a.id - b.id)[0];
      await this.tick(Math.max(0, next.dueAt - this._now));
      guard += 1;
    }
    throw new Error('runAll exceeded job guard');
  }

  _rejectAbortedJobs() {
    const survivors = [];
    for (const job of this._jobs) {
      if (job.signal?.aborted) {
        job.reject(new AbortError());
      } else {
        survivors.push(job);
      }
    }
    this._jobs = survivors;
  }
}
