import {
  Owner,
  PULL_THRESHOLD,
  State,
  resistedDistance,
  resolveOwner,
  validateEnvironment,
} from "./coordinator.js";

function cloneEnvironment(environment) {
  return {
    pageScrollTop: environment.pageScrollTop,
    nestedScrollTop: environment.nestedScrollTop,
    nestedScrollHeight: environment.nestedScrollHeight,
    nestedClientHeight: environment.nestedClientHeight,
    inputFocused: environment.inputFocused,
    composing: environment.composing,
    target: environment.target,
  };
}

function validateOperationContext(context, trigger) {
  if (!context || typeof context !== "object") {
    return { ok: false, reason: "missing-operation-context" };
  }
  if (typeof context.requestId !== "string" || !context.requestId.trim()) {
    return { ok: false, reason: "missing:requestId" };
  }
  if (typeof context.target !== "string" || !context.target.trim()) {
    return { ok: false, reason: "missing:target" };
  }
  return {
    ok: true,
    context: Object.freeze({
      requestId: context.requestId,
      target: context.target,
      filter: typeof context.filter === "string" ? context.filter : "",
      trigger: trigger ?? context.trigger ?? "",
      startedAt: context.startedAt ?? null,
    }),
  };
}

/**
 * Coordinates a pull gesture, nested scrolling, input ownership, visibility,
 * and the immutable context attached to every refresh operation.
 */
export class RefreshCoordinator {
  constructor({
    threshold = PULL_THRESHOLD,
    detectingSlop = 6,
  } = {}) {
    this.threshold = threshold;
    this.detectingSlop = detectingSlop;
    this.environment = null;
    this.state = State.NEEDS_RESYNC;
    this.gesture = null;
    this.lastReason = "missing-snapshot";
    this.pullDistance = 0;
    this.operations = new Map();
    this.listeners = new Set();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(type, detail = {}) {
    const event = { type, state: this.state, ...detail };
    for (const listener of this.listeners) listener(event);
    return event;
  }

  setEnvironment(snapshot) {
    if (this.state === State.SUSPENDED) {
      return { ok: false, state: this.state, reason: "page-hidden" };
    }
    const check = validateEnvironment(snapshot);
    if (!check.ok) {
      return this.markNeedsResync(check.reason);
    }
    this.environment = cloneEnvironment(snapshot);
    this.lastReason = "";
    if (!this.gesture && this.operations.size === 0 && this.state !== State.SUSPENDED) {
      this.state = State.IDLE;
    }
    return { ok: true, state: this.state, reason: "" };
  }

  markNeedsResync(reason = "missing-prerequisite") {
    this.environment = null;
    this.gesture = null;
    this.pullDistance = 0;
    this.state = State.NEEDS_RESYNC;
    this.lastReason = reason;
    return this.emit("needs-resync", { ok: false, reason });
  }

  beginGesture({ startY, context, now = null } = {}) {
    if (this.operations.size > 0 || this.state === State.REFRESHING) {
      return { ok: false, owner: Owner.UNDECIDED, reason: "refresh-in-flight" };
    }
    if (this.state === State.SUSPENDED || this.state === State.NEEDS_RESYNC) {
      return { ok: false, owner: Owner.UNDECIDED, reason: `state:${this.state}` };
    }
    if (!this.environment) {
      return { ok: false, owner: Owner.UNDECIDED, reason: "missing-snapshot" };
    }
    const checked = validateOperationContext(context, "gesture");
    if (!checked.ok) {
      return { ok: false, owner: Owner.UNDECIDED, reason: checked.reason };
    }
    this.gesture = {
      startY,
      lastY: startY,
      startedAt: now,
      baseline: cloneEnvironment(this.environment),
      context: checked.context,
      owner: Owner.UNDECIDED,
      rawDistance: 0,
    };
    this.pullDistance = 0;
    this.state = State.TRACKING;
    this.lastReason = "";
    return this.emit("tracking", {
      ok: true,
      owner: this.gesture.owner,
      baseline: this.gesture.baseline,
    });
  }

  moveGesture(y) {
    if (!this.gesture) return { ok: false, reason: "no-gesture" };
    const delta = y - this.gesture.startY;
    this.gesture.lastY = y;
    this.gesture.rawDistance = Math.max(0, delta);

    if (this.gesture.owner === Owner.UNDECIDED) {
      if (Math.abs(delta) < this.detectingSlop) {
        return { ok: true, owner: Owner.UNDECIDED, pullDistance: 0 };
      }
      const route = resolveOwner(this.gesture.baseline, delta, this.state);
      this.gesture.owner = route.owner;
      this.lastReason = route.reason;
      if (route.owner !== Owner.REFRESH) {
        this.state = State.TRACKING;
        return this.emit("owner", {
          ok: true,
          owner: route.owner,
          reason: route.reason,
        });
      }
    }

    if (this.gesture.owner === Owner.REFRESH) {
      this.state = State.PULLING;
      this.pullDistance = resistedDistance(this.gesture.rawDistance);
      return this.emit("pull", {
        ok: true,
        owner: Owner.REFRESH,
        pullDistance: this.pullDistance,
        threshold: this.threshold,
        progress: Math.min(1, this.pullDistance / this.threshold),
      });
    }
    return {
      ok: true,
      owner: this.gesture.owner,
      pullDistance: 0,
      reason: this.lastReason,
    };
  }

  endGesture({ canceled = false } = {}) {
    if (!this.gesture) return { ok: false, action: "none", reason: "no-gesture" };
    const gesture = this.gesture;
    const pullDistance = this.pullDistance;
    this.gesture = null;
    this.pullDistance = 0;

    if (!canceled && gesture.owner === Owner.REFRESH && pullDistance >= this.threshold) {
      const operation = this.createOperation(gesture.context, "gesture");
      this.state = State.REFRESHING;
      const event = this.emit("refresh", {
        ok: true,
        action: "refresh",
        operation,
        context: operation.context,
        baseline: gesture.baseline,
      });
      return event;
    }

    this.state = this.operations.size > 0 ? State.REFRESHING : State.IDLE;
    if (gesture.owner !== Owner.REFRESH) {
      return this.emit("finish", {
        ok: true,
        action: "none",
        canceled,
        reason: this.lastReason || "gesture-ended",
        owner: gesture.owner,
      });
    }
    return this.emit("restore", {
      ok: true,
      action: "restore",
      canceled,
      reason: canceled ? "gesture-canceled" : "below-threshold",
      baseline: gesture.baseline,
      owner: gesture.owner,
    });
  }

  cancelGesture() {
    return this.endGesture({ canceled: true });
  }

  beginKeyboardRefresh(context, now = null) {
    if (this.state === State.SUSPENDED) {
      return { ok: false, reason: "page-hidden" };
    }
    const checked = validateOperationContext(context, "keyboard");
    if (!checked.ok) return { ok: false, reason: checked.reason };
    const operation = this.createOperation(checked.context, "keyboard");
    this.state = State.REFRESHING;
    return this.emit("refresh", {
      ok: true,
      action: "refresh",
      operation,
      context: operation.context,
      baseline: null,
      startedAt: now,
    });
  }

  createOperation(context, trigger) {
    const id = context.requestId;
    const operation = Object.freeze({
      id,
      context,
      trigger,
      status: "inflight",
      startedAt: context.startedAt,
    });
    this.operations.set(id, operation);
    return operation;
  }

  completeOperation(operationId, detail = {}) {
    const operation = this.operations.get(operationId);
    if (!operation) {
      return { ok: false, reason: "unknown-or-aborted-operation", requestId: operationId };
    }
    this.operations.delete(operationId);
    if (this.operations.size === 0 && this.state === State.REFRESHING) {
      this.state = State.IDLE;
    }
    return this.emit("complete", {
      ok: true,
      operation,
      context: operation.context,
      restore: operation.trigger === "gesture",
      ...detail,
    });
  }

  failOperation(operationId, reason = "refresh-failed") {
    const operation = this.operations.get(operationId);
    if (!operation) {
      return { ok: false, reason: "unknown-or-aborted-operation", requestId: operationId };
    }
    this.operations.delete(operationId);
    if (this.operations.size === 0 && this.state === State.REFRESHING) {
      this.state = State.IDLE;
    }
    return this.emit("error", {
      ok: false,
      operation,
      context: operation.context,
      reason,
      restore: operation.trigger === "gesture",
    });
  }

  abortOperation(operationId, reason = "aborted") {
    const operation = this.operations.get(operationId);
    if (!operation) return { ok: false, reason: "unknown-operation" };
    this.operations.delete(operationId);
    if (this.operations.size === 0 && this.state === State.REFRESHING) {
      this.state = State.IDLE;
    }
    return this.emit("abort", { ok: true, operation, context: operation.context, reason });
  }

  suspend(reason = "page-hidden") {
    const abortedOperationIds = [...this.operations.keys()];
    this.operations.clear();
    const baseline = this.gesture?.baseline ?? null;
    this.gesture = null;
    this.pullDistance = 0;
    this.environment = null;
    this.state = State.SUSPENDED;
    this.lastReason = reason;
    return this.emit("suspend", {
      ok: true,
      reason,
      abortedOperationIds,
      baseline,
    });
  }

  resume(snapshot) {
    if (this.state !== State.SUSPENDED) {
      return this.setEnvironment(snapshot);
    }
    const check = validateEnvironment(snapshot);
    if (!check.ok) {
      return this.markNeedsResync(check.reason);
    }
    this.environment = cloneEnvironment(snapshot);
    this.state = State.IDLE;
    this.lastReason = "";
    return this.emit("resume", { ok: true, state: this.state });
  }

  getSnapshot() {
    return {
      state: this.state,
      owner: this.gesture?.owner ?? Owner.UNDECIDED,
      pullDistance: this.pullDistance,
      threshold: this.threshold,
      progress: Math.min(1, this.pullDistance / this.threshold),
      reason: this.lastReason,
      environment: this.environment ? cloneEnvironment(this.environment) : null,
      activeOperations: [...this.operations.values()],
      gesture: this.gesture
        ? {
            owner: this.gesture.owner,
            baseline: cloneEnvironment(this.gesture.baseline),
            context: this.gesture.context,
          }
        : null,
    };
  }
}
