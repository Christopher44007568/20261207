export const PROTOCOL_VERSION = 2;

export const EVENT_TYPES = Object.freeze({
  CATALOG_SELECTION: 'catalog:selection',
  WORKSPACE_SELECTION: 'workspace:selection',
  WORKSPACE_OPERATION: 'workspace:operation',
  CONTRACT_DIAGNOSTIC: 'contract:diagnostic',
  SELF_LOOP_REPORT: 'contract:self-loop-report'
});

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
let eventSequence = 0;

export function createEventId(prefix = 'evt') {
  eventSequence += 1;
  const random = Array.from({ length: 8 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');
  return `${prefix}_${Date.now().toString(36)}_${eventSequence.toString(36)}_${random}`;
}

export function nowIso() {
  return new Date().toISOString();
}

function normalizeSource(source) {
  const value = source && typeof source === 'object' ? source : {};
  return {
    componentId: value.componentId ?? 'unknown-component',
    componentName: value.componentName ?? value.componentId ?? 'UnknownComponent',
    instanceId: value.instanceId ?? 'unknown-instance',
    scopeId: value.scopeId ?? 'unknown-scope',
    layer: value.layer ?? 'component',
    path: Array.isArray(value.path) ? value.path.map((item) => ({ ...item })) : []
  };
}

export class ContractEvent {
  constructor(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new TypeError('ContractEvent input must be an object');
    }
    this.id = input.id ?? createEventId();
    this.type = input.type;
    this.version = Number.isInteger(input.version) ? input.version : Number(input.version);
    this.protocolVersion = input.protocolVersion ?? PROTOCOL_VERSION;
    this.source = normalizeSource(input.source);
    this.payload = input.payload && typeof input.payload === 'object' ? input.payload : {};
    this.cancelable = input.cancelable !== false;
    this.bubbles = input.bubbles !== false;
    this.timestamp = input.timestamp ?? nowIso();
    this.correlationId = input.correlationId ?? this.id;
    this.forwardedFrom = input.forwardedFrom ?? null;
    this.metadata = input.metadata && typeof input.metadata === 'object' ? input.metadata : {};
    this.defaultPrevented = false;
    this.canceled = false;
    this.propagationStopped = false;
    this.immediatePropagationStopped = false;
    this.cancelReason = null;
  }

  cancel(reason = 'canceled by event listener') {
    if (!this.cancelable) {
      throw new Error(`Event "${this.type}" is not cancelable`);
    }
    this.canceled = true;
    this.defaultPrevented = true;
    this.cancelReason = reason;
    return this;
  }

  preventDefault() {
    this.defaultPrevented = true;
    return this;
  }

  stopPropagation() {
    this.propagationStopped = true;
    return this;
  }

  stopImmediatePropagation() {
    this.propagationStopped = true;
    this.immediatePropagationStopped = true;
    return this;
  }

  toJSON() {
    return {
      id: this.id,
      type: this.type,
      version: this.version,
      protocolVersion: this.protocolVersion,
      source: this.source,
      payload: this.payload,
      cancelable: this.cancelable,
      bubbles: this.bubbles,
      timestamp: this.timestamp,
      correlationId: this.correlationId,
      forwardedFrom: this.forwardedFrom,
      metadata: this.metadata,
      canceled: this.canceled,
      defaultPrevented: this.defaultPrevented,
      cancelReason: this.cancelReason
    };
  }
}

function missingFields(payload, fields) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return ['payload must be an object'];
  }
  return fields
    .filter((field) => payload[field] === undefined || payload[field] === null || payload[field] === '')
    .map((field) => `missing required payload field: ${field}`);
}

function validateCatalogSelection(payload) {
  const errors = missingFields(payload, ['selectionId', 'catalogId', 'items']);
  if (payload.items !== undefined) {
    if (!Array.isArray(payload.items)) {
      errors.push('payload.items must be an array');
    } else if (payload.items.length === 0) {
      errors.push('payload.items must contain at least one consumable item');
    } else {
      payload.items.forEach((item, index) => {
        if (!item || typeof item !== 'object') {
          errors.push(`payload.items[${index}] must be an object`);
        } else {
          if (!item.id) errors.push(`payload.items[${index}].id is required`);
          if (!item.label) errors.push(`payload.items[${index}].label is required`);
        }
      });
    }
  }
  return errors;
}

function validateWorkspaceOperation(payload) {
  const errors = missingFields(payload, ['operationId', 'action', 'targetId']);
  if (payload.amount !== undefined && (!Number.isFinite(payload.amount) || payload.amount < 0)) {
    errors.push('payload.amount must be a non-negative finite number');
  }
  return errors;
}

export class ContractRegistry {
  constructor(definitions = []) {
    this.contracts = new Map();
    for (const definition of definitions) this.register(definition);
  }

  register(definition) {
    if (!definition || typeof definition.type !== 'string' || !definition.type) {
      throw new TypeError('contract.type is required');
    }
    if (!Number.isInteger(definition.currentVersion) || definition.currentVersion <= 0) {
      throw new TypeError(`contract ${definition.type} requires an integer currentVersion`);
    }
    const supportedVersions = new Set(definition.supportedVersions ?? [definition.currentVersion]);
    supportedVersions.add(definition.currentVersion);
    this.contracts.set(definition.type, {
      ...definition,
      supportedVersions
    });
    return this;
  }

  get(type) {
    return this.contracts.get(type) ?? null;
  }

  validate(input) {
    if (!input || typeof input !== 'object') {
      return { ok: false, code: 'INVALID_ENVELOPE', reason: 'event envelope must be an object', contract: null, errors: [] };
    }
    if (typeof input.type !== 'string' || !input.type) {
      return { ok: false, code: 'INVALID_ENVELOPE', reason: 'event.type is required', contract: null, errors: ['event.type is required'] };
    }
    if (!Number.isInteger(input.version) || input.version <= 0) {
      return { ok: false, code: 'INVALID_VERSION', reason: `event ${input.type} has invalid version`, contract: null, errors: ['version must be a positive integer'] };
    }
    const contract = this.contracts.get(input.type);
    if (!contract) {
      return {
        ok: false,
        code: 'UNKNOWN_EVENT_TYPE',
        reason: `unregistered event type "${input.type}"`,
        contract: null,
        errors: [`register ${input.type} before dispatch`]
      };
    }
    if (!contract.supportedVersions.has(input.version)) {
      const supported = [...contract.supportedVersions].sort((a, b) => a - b).join(', ');
      return {
        ok: false,
        code: 'INCOMPATIBLE_VERSION',
        reason: `${input.type} v${input.version} is incompatible; supported versions: ${supported}`,
        contract,
        errors: [`version ${input.version} is not in [${supported}]`]
      };
    }
    const errors = contract.validatePayload
      ? contract.validatePayload(input.payload, input.version)
      : missingFields(input.payload, contract.requiredPayload ?? []);
    if (errors.length > 0) {
      return {
        ok: false,
        code: 'INVALID_PAYLOAD',
        reason: `${input.type} v${input.version} payload violates contract`,
        contract,
        errors
      };
    }
    return { ok: true, code: 'OK', reason: '', contract, errors: [] };
  }

  repairHint(result, event) {
    if (result.code === 'INCOMPATIBLE_VERSION' && result.contract) {
      return `将 ${event?.source?.componentId ?? '旧组件'} 的 ${event.type} 修复到 v${result.contract.currentVersion}，并按 v${result.contract.currentVersion} 映射 payload 后重新绑定相关监听`;
    }
    if (result.code === 'INVALID_PAYLOAD' && result.contract) {
      return `按 ${event?.type} v${event?.version} 契约补齐 payload：${result.errors.join('；')}`;
    }
    if (result.code === 'UNKNOWN_EVENT_TYPE') {
      return `先在契约注册表登记 ${event?.type}，或让来源组件改用受支持事件类型`;
    }
    return result.reason;
  }
}

export function createDefaultRegistry() {
  return new ContractRegistry([
    {
      type: EVENT_TYPES.CATALOG_SELECTION,
      currentVersion: 2,
      supportedVersions: [2],
      displayName: '目录选择事件',
      dependencies: ['catalog-sample-api'],
      validatePayload: validateCatalogSelection
    },
    {
      type: EVENT_TYPES.WORKSPACE_SELECTION,
      currentVersion: 2,
      supportedVersions: [2],
      displayName: '工作区选择转发事件',
      requiredPayload: ['selectionId', 'catalogId', 'items']
    },
    {
      type: EVENT_TYPES.WORKSPACE_OPERATION,
      currentVersion: 2,
      supportedVersions: [2],
      displayName: '工作区操作通知',
      validatePayload: validateWorkspaceOperation
    },
    {
      type: EVENT_TYPES.CONTRACT_DIAGNOSTIC,
      currentVersion: 1,
      supportedVersions: [1],
      displayName: '契约诊断事件',
      requiredPayload: ['code', 'message']
    },
    {
      type: EVENT_TYPES.SELF_LOOP_REPORT,
      currentVersion: 1,
      supportedVersions: [1],
      displayName: '组件自环节报告',
      requiredPayload: ['status']
    }
  ]);
}
