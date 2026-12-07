import { nowIso } from './event-contract.js';

export class ForwardDedupe {
  constructor({ maxEntries = 2000 } = {}) {
    this.maxEntries = maxEntries;
    this.seen = new Map();
    this.forwardedCount = 0;
    this.duplicateCount = 0;
  }

  static key(relayKey, eventId) {
    return `${relayKey}\u0000${eventId}`;
  }

  shouldForward(relayKey, event) {
    const key = ForwardDedupe.key(relayKey, event?.id ?? event);
    if (this.seen.has(key)) {
      this.duplicateCount += 1;
      return false;
    }
    this.seen.set(key, { at: nowIso(), eventId: event?.id ?? event });
    this.forwardedCount += 1;
    if (this.seen.size > this.maxEntries) {
      const oldestKey = this.seen.keys().next().value;
      this.seen.delete(oldestKey);
    }
    return true;
  }

  hasForwarded(relayKey, eventId) {
    return this.seen.has(ForwardDedupe.key(relayKey, eventId));
  }

  stats() {
    return {
      tracked: this.seen.size,
      forwardedCount: this.forwardedCount,
      duplicateCount: this.duplicateCount
    };
  }
}

export class BindingRegistry {
  constructor(bus, { dedupe = new ForwardDedupe() } = {}) {
    this.bus = bus;
    this.dedupe = dedupe;
    this.bindings = new Map();
    this.sourceRebindCounts = new Map();
    this.totalRebinds = 0;
  }

  register(key, descriptor, factory) {
    if (this.bindings.has(key)) {
      throw new Error(`Binding "${key}" already exists; rebind or dispose it first`);
    }
    const entry = {
      key,
      descriptor: {
        sourceId: descriptor.sourceId ?? 'unknown-source',
        kind: descriptor.kind ?? 'binding',
        type: descriptor.type ?? null,
        ...descriptor
      },
      factory,
      handle: null,
      active: false,
      generation: 0,
      attachedAt: null,
      lastReboundAt: null
    };
    this.bindings.set(key, entry);
    this.#attach(entry);
    return this.getStatus(key);
  }

  #attach(entry) {
    const handle = entry.factory({
      bus: this.bus,
      registry: this,
      dedupe: this.dedupe,
      key: entry.key,
      descriptor: entry.descriptor
    });
    const dispose = typeof handle === 'function' ? handle : handle?.dispose;
    if (typeof dispose !== 'function') {
      throw new Error(`Binding factory "${entry.key}" must return an unsubscribe function or disposable`);
    }
    entry.handle = { dispose };
    entry.active = true;
    entry.generation += 1;
    entry.attachedAt = entry.attachedAt ?? nowIso();
    entry.lastReboundAt = nowIso();
    return entry;
  }

  #dispose(entry) {
    if (!entry.active) return;
    entry.handle.dispose();
    entry.active = false;
    entry.handle = null;
  }

  rebind(key) {
    const entry = this.bindings.get(key);
    if (!entry) throw new Error(`Binding "${key}" is not registered`);
    this.#dispose(entry);
    this.#attach(entry);
    this.totalRebinds += 1;
    return this.getStatus(key);
  }

  rebindSource(sourceId, predicate = () => true) {
    const rebound = [];
    for (const entry of this.bindings.values()) {
      if (entry.descriptor.sourceId !== sourceId) continue;
      if (!predicate(entry.descriptor)) continue;
      rebound.push(this.rebind(entry.key));
    }
    this.sourceRebindCounts.set(sourceId, (this.sourceRebindCounts.get(sourceId) ?? 0) + 1);
    return {
      sourceId,
      reboundKeys: rebound.map((item) => item.key),
      count: rebound.length,
      sourceRebindCount: this.sourceRebindCounts.get(sourceId) ?? 0
    };
  }

  dispose(key) {
    const entry = this.bindings.get(key);
    if (!entry) return false;
    this.#dispose(entry);
    this.bindings.delete(key);
    return true;
  }

  disposeSource(sourceId) {
    const keys = [...this.bindings.values()]
      .filter((entry) => entry.descriptor.sourceId === sourceId)
      .map((entry) => entry.key);
    for (const key of keys) this.dispose(key);
    return keys;
  }

  getStatus(key) {
    const entry = this.bindings.get(key);
    if (!entry) return null;
    return {
      key: entry.key,
      ...entry.descriptor,
      active: entry.active,
      generation: entry.generation,
      attachedAt: entry.attachedAt,
      lastReboundAt: entry.lastReboundAt
    };
  }

  list() {
    return [...this.bindings.values()].map((entry) => this.getStatus(entry.key));
  }

  stats() {
    return {
      bindingCount: this.bindings.size,
      activeCount: [...this.bindings.values()].filter((entry) => entry.active).length,
      totalRebinds: this.totalRebinds,
      sourceRebindCounts: Object.fromEntries(this.sourceRebindCounts),
      dedupe: this.dedupe.stats()
    };
  }
}

export function createEventRelay(options) {
  const {
    bus,
    listenScope,
    emitScope = listenScope,
    fromType,
    toType,
    sourceId = null,
    relayKey = `${sourceId}:${fromType}->${toType}`,
    targetVersion = null,
    mapPayload = (payload) => ({ ...payload }),
    mapSource = (source) => ({ ...source }),
    onForward = null,
    onDuplicate = null,
    owner = relayKey,
    dedupe = null
  } = options;

  if (!listenScope || typeof listenScope.on !== 'function') throw new TypeError('listenScope is required');
  if (!fromType || !toType) throw new TypeError('fromType and toType are required');
  const forwardDedupe = dedupe ?? new ForwardDedupe();
  const sourceComponentId = options.sourceComponentId ?? sourceId;

  const handleEvent = (event, context) => {
    if (sourceComponentId && event.source?.componentId !== sourceComponentId) return;
    if (!forwardDedupe.shouldForward(relayKey, event)) {
      onDuplicate?.({ relayKey, event, context });
      return;
    }
    const payload = mapPayload(event.payload, event);
    const result = emitScope.emit({
      id: event.id,
      type: toType,
      version: targetVersion ?? event.version,
      payload,
      correlationId: event.correlationId,
      source: mapSource(event.source),
      forwardedFrom: {
        eventId: event.id,
        type: event.type,
        version: event.version,
        sourceComponentId: event.source.componentId,
        relayKey
      },
      metadata: {
        ...event.metadata,
        relayed: true,
        relayKey,
        originalEventId: event.id
      }
    });
    onForward?.({ relayKey, event, result });
  };

  const unsubscribe = listenScope.on(fromType, handleEvent, { owner, sourceComponentId: sourceComponentId ?? null });
  return {
    relayKey,
    fromType,
    toType,
    handleEvent,
    dispose: unsubscribe
  };
}

export function registerRelayBinding(registry, key, options) {
  return registry.register(key, {
    sourceId: options.sourceId ?? 'relay',
    kind: 'event-relay',
    type: `${options.fromType}->${options.toType}`,
    relayKey: options.relayKey ?? key
  }, ({ dedupe }) => createEventRelay({ ...options, dedupe }));
}
