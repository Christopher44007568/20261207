// ReadingBudgeter drives an IntersectionObserver, turns the raw intersection
// entries into a *stable* visible set and evaluates the reading budget from
// current overlap ratios. Every async boundary (observer callback, settle
// timer, visibility change, font load) is tagged with an epoch so a stale
// visible set can never participate in a new budget.

const clamp01 = (value) => Math.min(1, Math.max(0, value));

export class ReadingBudgeter {
  constructor({
    paragraphs = [],
    budget = 3,
    warningThreshold = 0.8,
    settleDelayMs = 150,
    observerFactory,
    documentRef,
    onUpdate = () => {},
    onEpochsInvalidated = () => {},
    clock = { setTimeout, clearTimeout, now: () => Date.now() },
  }) {
    if (typeof observerFactory !== 'function') {
      throw new Error('ReadingBudgeter requires an observerFactory');
    }
    this.paragraphs = [...paragraphs];
    this.budget = budget;
    this.warningThreshold = warningThreshold;
    this.settleDelayMs = settleDelayMs;
    this.observerFactory = observerFactory;
    this.documentRef = documentRef;
    this.onUpdate = onUpdate;
    this.onEpochsInvalidated = onEpochsInvalidated;
    this.clock = clock;

    this.epoch = 0;
    this.pending = new Map();
    this.stable = new Map();
    this.observer = null;
    this.settleTimer = null;
    this.paused = false;
    this.disposed = false;
  }

  start() {
    this.#resetEpochAndObserve('start');
  }

  // Observe (or re-observe) a new set of paragraph elements. This always
  // invalidates old epochs so stale entries cannot pollute the new budget.
  observeParagraphs(paragraphs, reason = 'paragraphs-changed') {
    this.paragraphs = [...paragraphs];
    this.#resetEpochAndObserve(reason);
  }

  // Called when document.visibilityState becomes "hidden": counting pauses
  // and every queued callback is invalidated.
  pause() {
    if (this.disposed || this.paused) return;
    this.paused = true;
    this.#invalidate('hidden');
  }

  // Resuming re-creates the observer under a fresh epoch; nothing from the
  // pre-hidden visible set is carried over.
  resume() {
    if (this.disposed || !this.paused) return;
    this.paused = false;
    this.#resetEpochAndObserve('visible');
  }

  // Font swaps change paragraph geometry. Re-observe every paragraph with a
  // fresh epoch; the previous visible set is discarded entirely.
  relayout(reason = 'font-swap') {
    if (this.disposed) return;
    this.#resetEpochAndObserve(reason);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.#clearSettleTimer();
    this.#disconnectObserver();
  }

  // Snapshot used by tests and the UI. Always reflects the latest stable set.
  getSnapshot() {
    return this.#buildSnapshot(this.stable, this.epoch);
  }

  // ---- internals -------------------------------------------------------

  #resetEpochAndObserve(reason) {
    this.epoch += 1;
    const observedEpoch = this.epoch;
    this.#clearSettleTimer();
    this.#disconnectObserver();

    // Both the pending and the committed sets are rebuilt: old visible
    // paragraphs must never be counted against the new budget.
    this.pending = new Map();
    this.stable = new Map();

    this.observer = this.observerFactory((entries) => {
      this.#handleEntries(entries, observedEpoch);
    });
    for (const paragraph of this.paragraphs) {
      this.observer.observe(paragraph.el);
    }
    this.onEpochsInvalidated({ epoch: observedEpoch, reason });
    this.#emit(observedEpoch, reason);
  }

  #handleEntries(entries, observedEpoch) {
    if (this.disposed || this.paused) return;
    // Entries from a torn-down observer (fast scroll across a font swap, a
    // queued callback delivered after the tab was hidden, ...) are dropped.
    if (observedEpoch !== this.epoch) return;

    for (const entry of entries) {
      const id = entry.target.__paragraphId;
      if (!id) continue;
      if (entry.isIntersecting) {
        this.pending.set(id, clamp01(entry.intersectionRatio));
      } else {
        this.pending.delete(id);
      }
    }

    this.#clearSettleTimer();
    // Fast scrolling produces many entry batches. Only the batch that stays
    // unchanged for settleDelayMs is promoted to the stable set.
    this.settleTimer = this.clock.setTimeout(() => {
      this.#commitStable(observedEpoch);
    }, this.settleDelayMs);
  }

  #commitStable(observedEpoch) {
    this.settleTimer = null;
    if (this.disposed || this.paused || observedEpoch !== this.epoch) return;
    this.stable = new Map(this.pending);
    this.#emit(observedEpoch, 'stable');
  }

  #invalidate(reason) {
    this.#clearSettleTimer();
    this.#disconnectObserver();
    this.pending = new Map();
    this.stable = new Map();
    this.epoch += 1;
    this.onEpochsInvalidated({ epoch: this.epoch, reason });
    this.#emit(this.epoch, reason);
  }

  #emit(epoch, reason) {
    this.onUpdate({ ...this.#buildSnapshot(this.stable, epoch), reason });
  }

  #buildSnapshot(setMap, epoch) {
    const paragraphs = [...setMap.entries()].map(([paragraphId, ratio]) => ({
      paragraphId,
      ratio,
    }));
    const used = paragraphs.reduce((sum, p) => sum + p.ratio, 0);
    let status = 'ok';
    if (used > this.budget) {
      status = 'over';
    } else if (this.warningThreshold > 0 && used >= this.budget * this.warningThreshold) {
      status = 'warning';
    }
    return {
      epoch,
      paused: this.paused,
      budget: this.budget,
      used: Number(used.toFixed(4)),
      remaining: Number(Math.max(0, this.budget - used).toFixed(4)),
      overBy: Number(Math.max(0, used - this.budget).toFixed(4)),
      status,
      paragraphs,
    };
  }

  #clearSettleTimer() {
    if (this.settleTimer !== null) {
      this.clock.clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
  }

  #disconnectObserver() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
  }
}

// Bind visibility and font-loading events to an engine instance. Kept out of
// the class so the core stays testable under Node with injected dependencies.
export function bindEnvironmentEvents(engine, { documentRef, fontSetRef }) {
  const onVisibility = () => {
    if (documentRef.visibilityState === 'hidden') {
      engine.pause();
    } else {
      engine.resume();
    }
  };
  documentRef.addEventListener('visibilitychange', onVisibility);

  const onFontsLoaded = () => engine.relayout('font-swap');
  if (fontSetRef && typeof fontSetRef.addEventListener === 'function') {
    // Fires after every font load, including late swaps that change geometry.
    fontSetRef.addEventListener('loadingdone', onFontsLoaded);
  }

  return () => {
    documentRef.removeEventListener('visibilitychange', onVisibility);
    fontSetRef?.removeEventListener?.('loadingdone', onFontsLoaded);
    engine.dispose();
  };
}
