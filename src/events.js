/**
 * Minimal typed event emitter used by the coordinators.
 * Events: phasechange, checkpoint, interrupted, canceled, complete.
 */
export class EventEmitter {
  constructor() {
    this._listeners = new Map();
  }

  on(eventName, handler) {
    if (typeof handler !== 'function') {
      throw new TypeError('event handler must be a function');
    }
    const handlers = this._listeners.get(eventName) ?? [];
    handlers.push(handler);
    this._listeners.set(eventName, handlers);
    return () => this.off(eventName, handler);
  }

  off(eventName, handler) {
    const handlers = this._listeners.get(eventName);
    if (!handlers) return;
    this._listeners.set(
      eventName,
      handlers.filter((candidate) => candidate !== handler),
    );
  }

  emit(eventName, payload) {
    const handlers = this._listeners.get(eventName);
    if (!handlers) return;
    for (const handler of [...handlers]) {
      handler(payload);
    }
  }
}

export const EVENTS = Object.freeze({
  PHASE_CHANGE: 'phasechange',
  CHECKPOINT: 'checkpoint',
  INTERRUPTED: 'interrupted',
  CANCELED: 'canceled',
  COMPLETE: 'complete',
});
