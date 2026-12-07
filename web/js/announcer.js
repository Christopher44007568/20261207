// Screen-reader announcer for the virtual data table.
//
// Guarantees:
//   - recycled DOM cells are never re-spoken: dedupe uses stable row/column
//     identity plus the sort/selection revision, not DOM nodes;
//   - batch navigation is coalesced so only the final position is spoken;
//   - leaving the table cancels every queued or pending announcement;
//   - failed summary fetches are announced as failures, never presented as
//     complete summaries;
//   - destroy() closes every temporary handle and listener it created.

const DEFAULT_FLUSH_DELAY_MS = 120;

export class Announcer {
  constructor(options = {}) {
	this.flushDelay = options.flushDelay ?? DEFAULT_FLUSH_DELAY_MS;
	this.documentRef = options.document ?? globalThis.document;
	this.setTimeoutFn = options.setTimeout ?? globalThis.setTimeout;
	this.clearTimeoutFn = options.clearTimeout ?? globalThis.clearTimeout;

	this.queue = [];
	this.pendingTimer = null;
	this.lastSpokenKey = null;
	this.active = false;
	this.liveRegion = null;
	this.regionObserver = null;
	this.detachWindowBlur = null;
	this._onWindowBlur = () => this.cancelPending();
  }

  // attach creates the live region and the listeners owned by this module.
  // It is safe to call once per table entry; re-entry is a no-op.
  attach(container) {
	if (this.active) {
	  return;
	}
	this.active = true;
	this.container = container;
	this.liveRegion = this._createLiveRegion();
	(container ?? this.documentRef?.body)?.appendChild(this.liveRegion);

	// The observer is a temporary handle that must be disconnected on exit.
	if (this.documentRef?.defaultView?.MutationObserver) {
	  this.regionObserver =
		new this.documentRef.defaultView.MutationObserver(() => {});
	  this.regionObserver.observe(this.liveRegion, {
		childList: true,
		subtree: true,
		characterData: true,
	  });
	}

	const win = this.documentRef?.defaultView;
	if (win?.addEventListener) {
	  win.addEventListener("blur", this._onWindowBlur);
	  this.detachWindowBlur = () =>
		win.removeEventListener("blur", this._onWindowBlur);
	}
  }

  _createLiveRegion() {
	const doc = this.documentRef;
	if (!doc) {
	  return null;
	}
	const region = doc.createElement("div");
	region.setAttribute("role", "status");
	region.setAttribute("aria-live", "polite");
	region.setAttribute("aria-atomic", "true");
	region.className = "sr-live-region";
	return region;
  }

  // schedule coalesces high-frequency updates. Repeated calls within the
  // flush window replace the queued item, so rapid row movement speaks only
  // the final position.
  schedule(summary, { force = false } = {}) {
	if (!this.active || !summary) {
	  return;
	}
	const key = this.dedupeKey(summary);
	this.queue = [{ summary, key, force }];
	if (this.pendingTimer !== null) {
	  this.clearTimeoutFn(this.pendingTimer);
	}
	this.pendingTimer = this.setTimeoutFn(() => {
	  this.pendingTimer = null;
	  this.flush();
	}, this.flushDelay);
  }

  // flush speaks everything queued immediately, suppressing duplicate keys.
  flush() {
	if (this.pendingTimer !== null) {
	  this.clearTimeoutFn(this.pendingTimer);
	  this.pendingTimer = null;
	}
	const pending = this.queue;
	this.queue = [];
	for (const item of pending) {
	  this._speak(item);
	}
  }

  _speak({ summary, key, force }) {
	if (!this.active) {
	  return;
	}
	if (!force && key === this.lastSpokenKey) {
	  // Same stable identity and state: a recycled DOM node must not trigger
	  // a second utterance.
	  return;
	}
	const text = this._renderText(summary);
	if (!text) {
	  return;
	}
	this.lastSpokenKey = key;
	this._writeLiveRegion(text);
  }

  _renderText(summary) {
	if (summary.kind === "error") {
	  return `表格摘要更新失败：${summary.message ?? "未知错误"}`;
	}
	return summary.announcement ?? "";
  }

  _writeLiveRegion(text) {
	if (!this.liveRegion) {
	  return;
	}
	// Clearing then writing forces assistive tech to treat it as new content
	// even when consecutive messages differ only slightly.
	this.liveRegion.textContent = "";
	this.liveRegion.textContent = text;
  }

  // dedupeKey identifies a spoken state by data identity. DOM recycling
  // reuses elements, but row/column/sort/selection identities remain stable.
  dedupeKey(summary) {
	if (summary.kind === "error") {
	  return `error:${summary.code ?? "unknown"}:${summary.message ?? ""}`;
	}
	const current = summary.current ?? {};
	const sortSig = JSON.stringify(summary.sort ?? []);
	const selectionSig = JSON.stringify(summary.selection ?? {});
	return [
	  "cell",
	  current.row ?? 0,
	  current.column ?? "",
	  current.value ?? "",
	  sortSig,
	  selectionSig,
	  summary.revision ?? 0,
	].join("|");
  }

  // announceFailure gives concurrent modification failures an explicit,
  // honest voice instead of replaying a stale success summary.
  announceFailure(error, { force = true } = {}) {
	if (!this.active) {
	  return;
	}
	const payload = {
	  kind: "error",
	  code: error?.code ?? "unavailable",
	  message: error?.message ?? "表格数据暂时不可用",
	};
	this.schedule(payload, { force });
	this.flush();
  }

  // cancelPending drops queued and timer-held utterances without touching
  // the lastSpokenKey, so a re-entry does not repeat the previous cell.
  cancelPending() {
	this.queue = [];
	if (this.pendingTimer !== null) {
	  this.clearTimeoutFn(this.pendingTimer);
	  this.pendingTimer = null;
	}
  }

  // leaveTable stops all follow-up speech when focus leaves the table.
  leaveTable() {
	this.active = false;
	this.cancelPending();
	if (this.liveRegion) {
	  this.liveRegion.textContent = "";
	}
  }

  // reenter restores speech after a prior leaveTable(), keeping the same
  // live region and the lastSpokenKey so the previous cell is not repeated.
  reenter() {
	this.active = true;
  }

  // destroy closes every temporary handle and listener; afterwards the
  // announcer cannot emit anything.
  destroy() {
	this.cancelPending();
	if (this.regionObserver) {
	  this.regionObserver.disconnect();
	  this.regionObserver = null;
	}
	if (this.detachWindowBlur) {
	  this.detachWindowBlur();
	  this.detachWindowBlur = null;
	}
	if (this.liveRegion?.parentNode) {
	  this.liveRegion.parentNode.removeChild(this.liveRegion);
	}
	this.liveRegion = null;
	this.container = null;
	this.queue = [];
	this.lastSpokenKey = null;
	this.active = false;
  }
}
