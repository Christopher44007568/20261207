import {
  ContractEvent,
  EVENT_TYPES,
  createDefaultRegistry,
  createEventId,
  nowIso
} from './event-contract.js';

export class QuarantineLedger {
  constructor() {
    this.records = [];
    this.listeners = new Set();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  record(entry) {
    const record = {
      id: createEventId('q'),
      at: nowIso(),
      handling: 'isolated',
      ...entry
    };
    this.records.push(record);
    for (const listener of [...this.listeners]) {
      try {
        listener(record);
      } catch (error) {
        console.error('[QuarantineLedger] diagnostic listener failed', error);
      }
    }
    return record;
  }

  clear() {
    const count = this.records.length;
    this.records = [];
    return count;
  }
}

function hierarchyPath(scope) {
  const path = [];
  for (let current = scope; current; current = current.parent) {
    path.push({
      scopeId: current.id,
      componentId: current.descriptor.componentId,
      componentName: current.descriptor.componentName,
      instanceId: current.descriptor.instanceId,
      layer: current.descriptor.layer
    });
  }
  return path.reverse();
}

export class EventScope {
  constructor(bus, descriptor = {}, parent = null) {
    this.bus = bus;
    this.parent = parent;
    this.id = descriptor.scopeId ?? createEventId('scope');
    this.descriptor = Object.freeze({
      componentId: descriptor.componentId ?? 'anonymous-component',
      componentName: descriptor.componentName ?? descriptor.componentId ?? 'AnonymousComponent',
      instanceId: descriptor.instanceId ?? createEventId('instance'),
      layer: descriptor.layer ?? (parent ? 'nested-component' : 'root'),
      scopeId: this.id
    });
    this.listeners = new Map();
  }

  child(descriptor = {}) {
    return new EventScope(this.bus, descriptor, this);
  }

  on(type, handler, options = {}) {
    return this.bus.subscribe(this, type, handler, options);
  }

  once(type, handler, options = {}) {
    const unsubscribe = this.on(type, (event, context) => {
      unsubscribe();
      return handler(event, context);
    }, options);
    return unsubscribe;
  }

  emit(input = {}) {
    return this.bus.emit(this, input);
  }

  hierarchyPath() {
    return hierarchyPath(this);
  }
}

export class EventBus {
  constructor(options = {}) {
    this.registry = options.registry ?? createDefaultRegistry();
    this.quarantine = options.quarantine ?? new QuarantineLedger();
    this.root = new EventScope(this, {
      componentId: 'application-root',
      componentName: 'ApplicationRoot',
      instanceId: 'root-instance',
      layer: 'root',
      scopeId: 'root'
    }, null);
    this.handlerErrors = [];
    this.dispatchCount = 0;
  }

  subscribe(scope, type, handler, options = {}) {
    if (typeof type !== 'string' || !type) throw new TypeError('event type is required');
    if (typeof handler !== 'function') throw new TypeError('event handler must be a function');
    if (!scope.listeners.has(type)) scope.listeners.set(type, new Set());
    const subscription = {
      id: createEventId('sub'),
      scope,
      type,
      handler,
      active: true,
      owner: options.owner ?? null,
      options: {
        version: Number.isInteger(options.version) ? options.version : null,
        sourceComponentId: options.sourceComponentId ?? null,
        priority: Number.isFinite(options.priority) ? options.priority : 0,
        filter: typeof options.filter === 'function' ? options.filter : null
      }
    };
    scope.listeners.get(type).add(subscription);
    return function unsubscribe() {
      subscription.active = false;
      scope.listeners.get(type)?.delete(subscription);
    };
  }

  publish(input) {
    return this.emit(this.root, input);
  }

  #matchingSubscriptions(scope, event) {
    const result = [];
    for (const [registeredType, subscriptions] of scope.listeners) {
      const typeMatches = registeredType === '*'
        || registeredType === event.type
        || (registeredType.endsWith(':*') && event.type.startsWith(registeredType.slice(0, -1)));
      if (!typeMatches) continue;
      for (const subscription of subscriptions) {
        if (!subscription.active) continue;
        const options = subscription.options;
        if (options.version !== null && options.version !== event.version) continue;
        if (options.sourceComponentId && options.sourceComponentId !== event.source.componentId) continue;
        if (options.filter && !options.filter(event)) continue;
        result.push(subscription);
      }
    }
    return result.sort((a, b) => b.options.priority - a.options.priority);
  }

  #emitContractDiagnostic(payload) {
    return this.emit(this.root, {
      type: EVENT_TYPES.CONTRACT_DIAGNOSTIC,
      version: 1,
      source: {
        componentId: 'contract-event-bus',
        componentName: 'ContractEventBus',
        instanceId: 'bus-instance',
        layer: 'runtime'
      },
      payload
    });
  }

  emit(targetScope, input) {
    this.dispatchCount += 1;
    let event;
    try {
      event = input instanceof ContractEvent
        ? input
        : new ContractEvent({
            ...input,
            source: {
              ...(input.source ?? {}),
              componentId: input.source?.componentId ?? targetScope.descriptor.componentId,
              componentName: input.source?.componentName ?? targetScope.descriptor.componentName,
              instanceId: input.source?.instanceId ?? targetScope.descriptor.instanceId,
              scopeId: targetScope.id,
              path: targetScope.hierarchyPath()
            }
          });
    } catch (error) {
      const record = this.quarantine.record({
        event: input ?? null,
        code: 'INVALID_ENVELOPE',
        reason: error.message,
        hint: '事件信封无法构造，已隔离且未进入任何组件监听'
      });
      return { ok: false, status: 'quarantined', event: null, validation: { ok: false, code: 'INVALID_ENVELOPE' }, quarantineRecord: record, delivered: 0, delivery: [], errors: [] };
    }

    const validation = this.registry.validate(event);
    if (!validation.ok) {
      const hint = this.registry.repairHint(validation, event);
      const record = this.quarantine.record({
        event: event.toJSON(),
        eventId: event.id,
        eventType: event.type,
        eventVersion: event.version,
        source: event.source,
        code: validation.code,
        reason: validation.reason,
        errors: validation.errors,
        hint,
        compatibleVersions: validation.contract ? [...validation.contract.supportedVersions] : []
      });
      this.#emitContractDiagnostic({
        code: validation.code,
        message: validation.reason,
        eventId: event.id,
        eventType: event.type,
        eventVersion: event.version,
        sourceComponentId: event.source.componentId,
        quarantineId: record.id,
        hint
      });
      return {
        ok: false,
        status: 'quarantined',
        event,
        validation,
        quarantineRecord: record,
        delivered: 0,
        delivery: [],
        errors: []
      };
    }

    const chain = [];
    for (let scope = targetScope; scope; scope = scope.parent) chain.push(scope);
    const delivery = [];
    const errors = [];
    let delivered = 0;

    for (const scope of chain) {
      if (event.propagationStopped) break;
      const subscriptions = this.#matchingSubscriptions(scope, event);
      for (const subscription of subscriptions) {
        if (event.immediatePropagationStopped) break;
        try {
          subscription.handler(event, {
            scope,
            phase: scope === targetScope ? 'target' : 'bubble',
            bus: this
          });
          delivered += 1;
          delivery.push({
            subscriptionId: subscription.id,
            scopeId: scope.id,
            componentId: scope.descriptor.componentId,
            phase: scope === targetScope ? 'target' : 'bubble'
          });
        } catch (error) {
          const handlerError = {
            at: nowIso(),
            eventId: event.id,
            eventType: event.type,
            subscriptionId: subscription.id,
            scopeId: scope.id,
            componentId: scope.descriptor.componentId,
            message: error?.message ?? String(error),
            stack: error?.stack ?? null
          };
          this.handlerErrors.push(handlerError);
          errors.push(handlerError);
          this.#emitContractDiagnostic({
            code: 'LISTENER_ERROR',
            message: `监听器异常已隔离：${handlerError.message}`,
            eventId: event.id,
            eventType: event.type,
            subscriptionId: subscription.id,
            sourceComponentId: scope.descriptor.componentId
          });
        }
      }
    }

    return {
      ok: true,
      status: 'delivered',
      event,
      validation,
      delivered,
      delivery,
      errors,
      canceled: event.canceled,
      canceledReason: event.cancelReason,
      propagationStopped: event.propagationStopped
    };
  }
}

export function createNestedEventTree(options = {}) {
  const bus = new EventBus(options);
  const app = bus.root;
  const workspace = app.child({
    componentId: 'workspace-panel',
    componentName: 'WorkspacePanel',
    instanceId: 'workspace-01',
    layer: 'container'
  });
  const catalog = workspace.child({
    componentId: 'catalog-picker',
    componentName: 'CatalogPicker',
    instanceId: 'catalog-01',
    layer: 'leaf-component'
  });
  const operationBar = workspace.child({
    componentId: 'operation-bar',
    componentName: 'OperationBar',
    instanceId: 'operation-01',
    layer: 'leaf-component'
  });
  return { bus, app, workspace, catalog, operationBar };
}
