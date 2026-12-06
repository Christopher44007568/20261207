import { LifecycleDiagnostics } from "./diagnostics.js";

let instanceSeq = 0;

// <lifecycle-widget> demonstrates per-instance ownership of listeners,
// timers and observers across connected / disconnected / adopted states.
export class LifecycleWidget extends HTMLElement {
  static registry = new Map(); // instanceId -> instance (kept as tombstone after dispose)

  constructor() {
    super();
    this._instanceId = `widget-${++instanceSeq}`;
    this._generation = 0; // bumped on every (re)connect; stale callbacks compare against it
    this._initializedOnce = false; // one-time setup: reconnecting never re-runs it
    this._resources = null; // per-connection resource bag, null while disconnected
    this._cleanupScheduled = false;
    LifecycleWidget.registry.set(this._instanceId, this);
  }

  get instanceId() {
    return this._instanceId;
  }

  // A callback is stale when its connection generation has ended or the
  // element left the document. Stale callbacks must never touch the DOM.
  _isStale(generation) {
    return (
      generation !== this._generation ||
      !this.isConnected ||
      this._resources === null
    );
  }

  _writeStatus(text, generation) {
    if (this._isStale(generation)) {
      LifecycleDiagnostics.entries.push({
        id: -1,
        instanceId: this._instanceId,
        kind: "guard",
        label: `blocked stale DOM write: ${text}`,
        acquiredAt: performance.now(),
        releasedAt: performance.now(),
        releaseReason: "stale-guard",
      });
      return false;
    }
    if (!this._resources.statusEl) return true;
    this._resources.statusEl.textContent = text;
    return true;
  }

  connectedCallback() {
    if (this._resources !== null) return; // re-entrant connect (move): keep resources
    this._cleanupScheduled = false;
    this._generation += 1;
    const generation = this._generation;
    const id = this._instanceId;
    performance.mark(`lc:connected:${id}`);

    if (!this._initializedOnce) {
      // One-time initialization: runs exactly once no matter how often the
      // element is reconnected, moved or adopted.
      this._initializedOnce = true;
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = `
        <style>
          :host { display: block; border: 1px solid #7aa2f7; border-radius: 8px;
                  padding: 12px; font: 13px/1.5 system-ui; background: #0f1420; color: #dbe4ff; }
          .row { margin: 2px 0; }
          b { color: #9ece6a; }
        </style>
        <div class="row">实例 <b data-id></b>（第 <b data-gen></b> 次连接）</div>
        <div class="row">计时器计数：<b data-ticks>0</b></div>
        <div class="row">观察器记录：<b data-observed>0</b> 次变更</div>
        <div class="row">窗口尺寸：<b data-size>-</b></div>
        <div class="row">宿主状态行：<span data-host-status></span></div>`;
      this._els = {
        id: root.querySelector("[data-id]"),
        gen: root.querySelector("[data-gen]"),
        ticks: root.querySelector("[data-ticks]"),
        observed: root.querySelector("[data-observed]"),
        size: root.querySelector("[data-size]"),
        hostStatus: root.querySelector("[data-host-status]"),
      };
      this._els.id.textContent = id;
    }
    this._els.gen.textContent = String(generation);

    const doc = this.ownerDocument;
    const view = doc.defaultView;
    const abort = new AbortController();
    const timers = new Set();
    const observers = [];
    const tokens = [];
    const acquire = (kind, label) => {
      const token = LifecycleDiagnostics.acquire(id, kind, label);
      tokens.push(token);
      return token;
    };

    // --- listeners, all owned by this connection's AbortController ---
    acquire("listener", "window:resize");
    view.addEventListener(
      "resize",
      () => {
        if (this._isStale(generation)) return;
        this._els.size.textContent = `${view.innerWidth}x${view.innerHeight}`;
      },
      { signal: abort.signal }
    );
    acquire("listener", "document:click");
    doc.addEventListener(
      "click",
      () => this._writeStatus(`点击于 ${new Date().toLocaleTimeString()}`, generation),
      { signal: abort.signal }
    );

    // --- timers, tracked so cleanup can clear every one of them ---
    const interval = view.setInterval(() => {
      if (this._isStale(generation)) return;
      this._els.ticks.textContent = String(Number(this._els.ticks.textContent) + 1);
    }, 250);
    timers.add(interval);
    acquire("timer", `interval#${interval}`);

    const timeout = view.setTimeout(() => {
      this._writeStatus("本地超时回调已执行", generation);
    }, 2000);
    timers.add(timeout);
    acquire("timer", `timeout#${timeout}`);

    // Arm a server-side timeout descriptor so the Go service can replay it
    // once during the lifecycle-cleaner test. Purely diagnostic: the server
    // never learns or changes the page selection.
    this._armedTimeoutId = `timeout-${id}-gen${generation}`;
    fetch("/api/timeouts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: this._armedTimeoutId,
        instanceId: id,
        pageId: this.closest("[data-page]")?.dataset.page ?? "unknown",
        delayMs: 2000,
      }),
    }).catch(() => {});

    // --- observers, disconnected on cleanup ---
    const mutation = new MutationObserver(() => {
      if (this._isStale(generation)) return;
      this._els.observed.textContent = String(Number(this._els.observed.textContent) + 1);
    });
    mutation.observe(this, { attributes: true, childList: true, subtree: true });
    observers.push(mutation);
    acquire("observer", "MutationObserver(self)");

    const resize = new ResizeObserver((entries) => {
      if (this._isStale(generation)) return;
      const box = entries[0]?.contentRect;
      if (box) this._els.size.textContent = `${Math.round(box.width)}px 宽`;
    });
    resize.observe(this);
    observers.push(resize);
    acquire("observer", "ResizeObserver(self)");

    // Host-page status line: captured by reference so a stale instance can
    // never resolve and mutate the *current* page's DOM.
    const statusEl = this.closest("[data-page]")?.querySelector("[data-page-status]") ?? null;

    this._resources = { abort, timers, observers, tokens, doc, statusEl, ticks: 0 };
    this._writeStatus(`已连接（归属文档 #${doc === document ? "主文档" : "收养文档"}）`, generation);
  }

  disconnectedCallback() {
    if (this._resources === null || this._cleanupScheduled) return;
    this._cleanupScheduled = true;
    // Defer to a microtask: a move/adopt reconnects synchronously, in which
    // case connectedCallback cancels this cleanup and ownership survives.
    queueMicrotask(() => {
      this._cleanupScheduled = false;
      if (this.isConnected || this._resources === null) return;
      this._releaseAll("disconnect");
    });
  }

  adoptedCallback(oldDocument, newDocument) {
    // Cross-document adopt: listeners bound to the old document/window must
    // be released; the next connectedCallback re-acquires them against the
    // new ownerDocument.
    this._releaseAll(`adopt:${oldDocument === document ? "main" : "iframe"}->${newDocument === document ? "main" : "iframe"}`);
  }

  _releaseAll(reason) {
    const res = this._resources;
    if (!res) return;
    this._resources = null;
    performance.mark(`lc:cleanup:${this._instanceId}`);
    res.abort.abort(); // drops every listener at once
    for (const t of res.timers) res.doc.defaultView.clearTimeout(t);
    for (const o of res.observers) o.disconnect();
    for (const token of res.tokens) LifecycleDiagnostics.release(token, reason);
    performance.measure(`lc:mounted:${this._instanceId}`, {
      start: `lc:connected:${this._instanceId}`,
      end: `lc:cleanup:${this._instanceId}`,
    });
  }

  // Entry point for a timeout replayed by the Go service. Ownership check:
  // only the exact armed timeout of a live generation may run; anything else
  // is recorded as a dropped stale replay and the DOM stays untouched.
  handleReplayedTimeout(event) {
    const owned =
      event.id === this._armedTimeoutId &&
      event.instanceId === this._instanceId &&
      !this._isStale(this._generation);
    if (!owned) {
      LifecycleDiagnostics.entries.push({
        id: -1,
        instanceId: this._instanceId,
        kind: "replay",
        label: `dropped stale replay ${event.id}`,
        acquiredAt: performance.now(),
        releasedAt: performance.now(),
        releaseReason: "stale-guard",
      });
      return false;
    }
    this._writeStatus(`服务端重放超时 ${event.id} 已执行`, this._generation);
    return true;
  }
}

customElements.define("lifecycle-widget", LifecycleWidget);
