import { VirtualAnnouncer } from "./announcer.js";
import { decideFocus } from "./relay.js";

// FocusRelay coordinates dynamic-region updates. Multiple regions updating in
// the same batch are arbitrated into exactly one final focus. Every retarget
// begins a new run identity; updates from older runs are fenced off.
export class FocusRelay {
  constructor({ announcer, focusSink, initialFocusId, clock = () => Date.now() } = {}) {
    this.announcer = announcer ?? new VirtualAnnouncer();
    this.focusSink = focusSink ?? new VirtualFocusSink();
    this.focusId = initialFocusId;
    this.clock = clock;
    this.activeRunId = null;
    this.generation = 0;
    this.pendingBatch = null;
    this.metrics = {
      applied: 0,
      staleIgnored: 0,
      failedReturned: 0,
      announcements: 0,
      focusChanges: 0,
    };
  }

  // Begins an independent execution identity when the user retargets.
  beginRun(runId) {
    this.generation += 1;
    this.activeRunId = runId ?? `run-${this.generation}-${this.clock()}`;
    this.pendingBatch = null;
    return this.activeRunId;
  }

  // Queues an update; call flushBatch() once after all regions in the same
  // turn have reported, guaranteeing a single final focus.
  queueUpdate(step) {
    const guarded = this.#guardRun(step);
    if (guarded.stale) {
      this.metrics.staleIgnored += 1;
      return decideFocus(guarded);
    }
    if (!this.pendingBatch) {
      this.pendingBatch = {
        runId: this.activeRunId,
        steps: [],
        regionsAfter: structuredClone(guarded.regionsAfter ?? []),
        regionsBefore: structuredClone(guarded.regionsBefore ?? []),
        updatedRegions: new Set(),
        ops: new Set(),
        triggerId: guarded.triggerId,
      };
    }
    const batch = this.pendingBatch;
    batch.steps.push(guarded);
    guarded.updatedRegions.forEach((id) => batch.updatedRegions.add(id));
    batch.ops.add(guarded.op);
    batch.regionsAfter = mergeRegions(batch.regionsAfter, guarded.regionsAfter);
    if (guarded.triggerId) {
      batch.triggerId = guarded.triggerId;
    }
    return { queued: true, batchSize: batch.steps.length };
  }

  flushBatch() {
    if (!this.pendingBatch) {
      return null;
    }
    const batch = this.pendingBatch;
    this.pendingBatch = null;

    // A failure anywhere in the batch returns focus to the triggering control.
    const failed = batch.steps.find((step) =>
      step.op === "save_failed" || step.op === "filter_failed");
    const merged = {
      stale: false,
      op: failed?.op ?? pickBatchOp(batch.ops),
      triggerId: failed?.triggerId ?? batch.triggerId,
      updatedRegions: [...batch.updatedRegions],
      previousFocusId: this.focusId,
      regionsBefore: batch.regionsBefore,
      regionsAfter: batch.regionsAfter,
    };
    return this.apply(merged);
  }

  // Applies a single already-complete step (the replay harness uses this).
  apply(step) {
    const guarded = this.#guardRun(step);
    const decision = decideFocus(guarded);
    if (decision.stale) {
      this.metrics.staleIgnored += 1;
      return decision;
    }
    if (decision.behavior === "return_trigger") {
      this.metrics.failedReturned += 1;
    }
    this.metrics.applied += 1;
    if (decision.announced) {
      this.announcer.announce(decision.announce, {
        politeness: decision.behavior === "return_trigger" ? "assertive" : "polite",
      });
      this.metrics.announcements += 1;
    }
    if (decision.focusId) {
      this.focusSink.setFocus(decision.focusId, decision);
      if (decision.focusId !== this.focusId) {
        this.metrics.focusChanges += 1;
      }
    }
    this.focusId = decision.focusId;
    return decision;
  }

  #guardRun(step) {
    if (step.stale || (step.runId && this.activeRunId && step.runId !== this.activeRunId)) {
      return { ...step, stale: true };
    }
    return step;
  }
}

export class VirtualFocusSink {
  constructor() {
    this.history = [];
  }

  setFocus(controlId, decision) {
    this.history.push({ controlId, decision, at: this.history.length });
  }

  get current() {
    return this.history[this.history.length - 1]?.controlId ?? null;
  }
}

function mergeRegions(current, incoming) {
  const byId = new Map(current.map((region) => [region.id, region]));
  for (const region of incoming ?? []) {
    byId.set(region.id, region);
  }
  return [...byId.values()].sort((a, b) => a.order - b.order);
}

function pickBatchOp(ops) {
  for (const preferred of ["remove_region", "remove_control", "next_page", "filter", "batch_update"]) {
    if (ops.has(preferred)) {
      return preferred;
    }
  }
  return [...ops][0] ?? "batch_update";
}
