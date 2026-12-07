// Tiny typed event bus. In the browser it bridges same-tab listeners with
// other panel tabs through BroadcastChannel; Node tests use MemoryBus.

export class MemoryBus {
  constructor() {
    /** @type {Map<string, Set<(msg: any) => void>>} */
    this.handlers = new Map();
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
    return () => this.off(type, fn);
  }

  off(type, fn) {
    this.handlers.get(type)?.delete(fn);
  }

  // Local dispatch only (tests / in-process).
  emit(message) {
    this.dispatch(message);
  }

  dispatch(message) {
    if (!message || typeof message.type !== 'string') return;
    const set = this.handlers.get(message.type);
    if (set) {
      for (const fn of [...set]) {
        try {
          fn(message);
        } catch (err) {
          console.error('[bus] handler failed', message.type, err);
        }
      }
    }
    const wildcard = this.handlers.get('*');
    if (wildcard) {
      for (const fn of [...wildcard]) {
        try {
          fn(message);
        } catch (err) {
          console.error('[bus] wildcard handler failed', err);
        }
      }
    }
  }
}

export class Bus extends MemoryBus {
  constructor(channel = 'ldb-arb-panel') {
    super();
    this.channelName = channel;
    this.bc = null;
    if (typeof BroadcastChannel !== 'undefined') {
      this.bc = new BroadcastChannel(channel);
      this.bc.onmessage = (event) => this.dispatch(event.data);
    }
  }

  // Emit locally AND broadcast to every other panel tab. BroadcastChannel does
  // not deliver to the posting context itself, so local dispatch is explicit.
  emit(message) {
    this.dispatch(message);
    if (this.bc) {
      try {
        this.bc.postMessage(message);
      } catch (err) {
        console.warn('[bus] postMessage failed', err);
      }
    }
  }

  close() {
    this.bc?.close();
  }
}
