export class StableAnnouncer {
  constructor(options = {}) {
    this.delay = Number(options.delay ?? 420);
    this.emit = options.emit ?? (() => {});
    this.getVisible = options.getVisible ?? (() => true);
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
    this.visible = true;
    this.target = options.target ?? "list";
    this.pending = null;
    this.token = 0;
    this.timer = null;
    this.lastDrop = null;
    this.emittedCount = 0;
  }

  schedule(view, options = {}) {
    if (!view) {
      return { scheduled: false, token: this.token, reason: "empty-view" };
    }
    const token = ++this.token;
    this.#clearPendingTimer();
    this.visible = Boolean(this.getVisible());
    if (!this.visible) {
      this.pending = null;
      this.lastDrop = { reason: "page-hidden", target: this.target, revision: view.revision };
      return { scheduled: false, token, reason: "page-hidden" };
    }

    const delay = Math.max(0, Number(options.delay ?? this.delay));
    this.pending = {
      token,
      view,
      reason: options.reason ?? view.reason ?? "stable",
      target: this.target,
    };
    this.timer = this.setTimer(() => {
      this.flush(token, { boundary: "stable" });
    }, delay);
    return { scheduled: true, token, reason: this.pending.reason };
  }

  flush(token = this.pending?.token, options = {}) {
    this.visible = Boolean(this.getVisible());
    if (!this.pending || token !== this.pending.token || token !== this.token) {
      return false;
    }
    if (!this.visible) {
      this.cancel("page-hidden");
      return false;
    }
    const pending = this.pending;
    this.pending = null;
    this.#clearPendingTimer();
    this.emittedCount += 1;
    this.emit({
      ...pending.view,
      announcementTarget: pending.target,
      boundary: options.boundary ?? "stable",
      announcementReason: options.reason ?? pending.reason,
    });
    return true;
  }

  updatePending(view) {
    if (!this.pending || !view) {
      return false;
    }
    this.pending.view = view;
    return true;
  }

  cancel(reason = "cancelled") {
    const dropped = this.pending;
    this.token += 1;
    this.pending = null;
    this.#clearPendingTimer();
    if (dropped) {
      this.lastDrop = {
        reason,
        target: dropped.target,
        revision: dropped.view.revision,
      };
    }
    return dropped;
  }

  switchTarget(target) {
    const next = String(target);
    if (next === this.target) {
      return { switched: false, carried: false };
    }
    let carried = false;
    if (this.pending) {
      carried = this.flush(this.pending.token, { boundary: "target-switch" });
      if (!carried) {
        this.cancel("target-switch-hidden");
      }
    }
    this.target = next;
    return { switched: true, carried };
  }

  setVisible(visible) {
    const wasVisible = this.visible;
    this.visible = Boolean(visible);
    if (!this.visible) {
      this.cancel("page-hidden");
      return { paused: wasVisible, replayed: false };
    }
    return { paused: false, replayed: false };
  }

  dispose() {
    this.cancel("disposed");
  }

  #clearPendingTimer() {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }
}
