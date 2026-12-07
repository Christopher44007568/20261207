import { EVENT_TYPES, createDefaultRegistry, nowIso } from './event-contract.js';

export const GAP_CODES = Object.freeze({
  CONTRACT_MISSING: 'CONTRACT_MISSING',
  API_UNAVAILABLE: 'API_UNAVAILABLE',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
  DEPENDENCY_MISSING: 'DEPENDENCY_MISSING',
  DEPENDENCY_UNAVAILABLE: 'DEPENDENCY_UNAVAILABLE',
  PLACEHOLDER_DATA: 'PLACEHOLDER_DATA_NOT_FINAL',
  PAYLOAD_INVALID: 'CONTRACT_PAYLOAD_INVALID',
  CHECKSUM_MISMATCH: 'CHECKSUM_MISMATCH',
  COUNT_MISMATCH: 'COUNT_MISMATCH'
});

export function canonicalItemLine(item) {
  const selectable = item.selectable === false ? '0' : '1';
  const quantity = Number.isFinite(Number(item.quantity)) ? Number(item.quantity) : 1;
  return [
    String(item.id ?? ''),
    String(item.label ?? ''),
    String(item.category ?? ''),
    String(quantity),
    selectable
  ].join('|');
}

export async function canonicalItemsChecksum(items) {
  const canonical = [...items]
    .map(canonicalItemLine)
    .sort()
    .join('\n');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function makeGap(code, message, details = {}) {
  return {
    id: `gap_${Math.random().toString(36).slice(2, 10)}`,
    at: nowIso(),
    code,
    severity: details.severity ?? 'blocker',
    category: 'dependency-gap',
    message,
    ...details
  };
}

function isPlaceholderSample(sample, items) {
  if (!sample || typeof sample !== 'object') return false;
  if (sample.placeholder === true || sample.isPlaceholder === true) return true;
  if (['placeholder', 'mock-placeholder', 'stub-placeholder'].includes(sample.dataStatus)) return true;
  if (sample.provenance === 'placeholder') return true;
  return items.some((item) => item?.placeholder === true || /^PLACEHOLDER[-_]/i.test(String(item?.id ?? '')));
}

export class SelfLoopRunner {
  constructor(options = {}) {
    this.client = options.client;
    this.registry = options.registry ?? createDefaultRegistry();
    this.bus = options.bus ?? null;
    this.checksum = options.checksum ?? canonicalItemsChecksum;
  }

  async run(options = {}) {
    const componentId = options.componentId ?? 'catalog-picker';
    const contractType = options.contractType ?? EVENT_TYPES.CATALOG_SELECTION;
    const version = Number.isInteger(options.version) ? options.version : 2;
    const scenario = options.scenario ?? 'standard';
    const startedAt = nowIso();
    const gaps = [];
    const phaseEvents = [];
    const addPhase = (phase, status, details = {}) => {
      phaseEvents.push({ at: nowIso(), phase, status, ...details });
    };

    addPhase('contract-resolve', 'started', { componentId, contractType, version });
    const contract = this.registry.get(contractType);
    if (!contract) {
      gaps.push(makeGap(GAP_CODES.CONTRACT_MISSING, `组件 ${componentId} 依赖的事件契约 ${contractType} 未注册`, {
        componentId,
        contractType
      }));
      return this.#report({ status: 'blocked', startedAt, gaps, phaseEvents, componentId, contractType, version });
    }
    addPhase('contract-resolve', 'ok', { currentVersion: contract.currentVersion, supportedVersions: [...contract.supportedVersions] });

    let sample = null;
    try {
      addPhase('api-fetch', 'started', { scenario });
      sample = await this.client.getSelfLoopSample({ componentId, contractType, version, scenario });
      addPhase('api-fetch', 'ok', { dataStatus: sample?.dataStatus ?? 'unknown' });
    } catch (error) {
      gaps.push(makeGap(GAP_CODES.API_UNAVAILABLE, `Go 接口模拟器不可用：${error?.message ?? String(error)}`, {
        componentId,
        endpoint: '/api/contract/self-loop/sample',
        errorName: error?.name ?? 'Error'
      }));
      addPhase('api-fetch', 'failed', { message: error?.message ?? String(error) });
      return this.#report({ status: 'blocked', startedAt, gaps, phaseEvents, componentId, contractType, version });
    }

    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) {
      gaps.push(makeGap(GAP_CODES.INVALID_RESPONSE, '接口返回不是 JSON 对象，无法进入组件自环节', { componentId }));
      return this.#report({ status: 'gaps', startedAt, gaps, phaseEvents, componentId, contractType, version, rawSample: sample });
    }

    const items = Array.isArray(sample.items) ? sample.items : [];
    const dependencies = Array.isArray(sample.dependencies) ? sample.dependencies : [];

    for (const dependency of dependencies) {
      const status = String(dependency.status ?? 'unknown').toLowerCase();
      if (status === 'available' || status === 'ok' || status === 'registered') continue;
      const code = status === 'missing' ? GAP_CODES.DEPENDENCY_MISSING : GAP_CODES.DEPENDENCY_UNAVAILABLE;
      gaps.push(makeGap(
        code,
        `依赖 ${dependency.id ?? dependency.kind ?? 'unknown'} 状态为 ${status}，组件自环节不能闭环`,
        {
          componentId,
          dependencyId: dependency.id ?? null,
          kind: dependency.kind ?? null,
          endpoint: dependency.endpoint ?? null,
          eventType: dependency.eventType ?? null,
          expected: dependency.expected ?? 'available',
          actual: status,
          owner: dependency.owner ?? componentId
        }
      ));
    }

    const placeholder = isPlaceholderSample(sample, items);
    if (placeholder) {
      gaps.push(makeGap(
        GAP_CODES.PLACEHOLDER_DATA,
        '返回数据被标记为占位或包含 PLACEHOLDER 标识；占位数据只能用于界面联调，不能作为最终答案',
        { componentId, dataStatus: sample.dataStatus ?? null, provenance: sample.provenance ?? null, itemCount: items.length }
      ));
    }

    if (!Array.isArray(sample.items)) {
      gaps.push(makeGap(GAP_CODES.PAYLOAD_INVALID, '样例缺少可消费的 items 数组', { componentId, contractType }));
    } else {
      const validation = this.registry.validate({
        type: contractType,
        version,
        payload: {
          selectionId: sample.selectionId ?? `selfloop-${componentId}`,
          catalogId: sample.catalogId ?? sample.sourceId ?? componentId,
          items
        }
      });
      if (!validation.ok) {
        for (const message of validation.errors) {
          gaps.push(makeGap(GAP_CODES.PAYLOAD_INVALID, message, { componentId, contractType, version }));
        }
      }
    }

    if (Number.isInteger(sample.itemCount) && sample.itemCount !== items.length) {
      gaps.push(makeGap(GAP_CODES.COUNT_MISMATCH, `itemCount=${sample.itemCount} 与实际 items=${items.length} 不一致`, {
        expected: sample.itemCount,
        actual: items.length
      }));
    }

    let localChecksum = null;
    let checksumMatch = false;
    if (items.length > 0 && !placeholder) {
      try {
        localChecksum = await this.checksum(items);
        checksumMatch = Boolean(sample.checksum) && sample.checksum === localChecksum;
        if (sample.checksum && !checksumMatch) {
          gaps.push(makeGap(GAP_CODES.CHECKSUM_MISMATCH, '前后端样例哈希不一致，需要按同一规范化规则对账', {
            serverChecksum: sample.checksum,
            localChecksum
          }));
        }
      } catch (error) {
        gaps.push(makeGap(GAP_CODES.CHECKSUM_MISMATCH, `本地对账哈希计算失败：${error.message}`, { message: error.message }));
      }
    }

    const blockerCount = gaps.filter((gap) => gap.severity === 'blocker').length;
    const status = blockerCount > 0 ? 'gaps' : 'ready';
    const acceptedItems = status === 'ready' ? items.map((item) => ({ ...item })) : [];
    const finalAnswer = status === 'ready'
      ? {
          componentId,
          contractType,
          version,
          selectionId: sample.selectionId ?? `selfloop-${componentId}`,
          catalogId: sample.catalogId ?? sample.sourceId ?? componentId,
          itemCount: acceptedItems.length,
          items: acceptedItems,
          checksum: sample.checksum ?? localChecksum,
          checksumAlgorithm: sample.checksumAlgorithm ?? 'sha256-canonical-items-v1',
          reconciledAt: nowIso()
        }
      : null;

    addPhase('reconcile', status === 'ready' ? 'ok' : 'gap', {
      itemCount: items.length,
      checksumMatch,
      gapCount: gaps.length
    });

    const report = this.#report({
      status,
      startedAt,
      gaps,
      phaseEvents,
      componentId,
      contractType,
      version,
      rawSample: sample,
      acceptedItems,
      finalAnswer,
      reconciliation: {
        itemCount: items.length,
        serverChecksum: sample.checksum ?? null,
        localChecksum,
        checksumMatch,
        checksumAlgorithm: sample.checksumAlgorithm ?? 'sha256-canonical-items-v1'
      }
    });

    if (this.bus) {
      this.bus.publish({
        type: EVENT_TYPES.SELF_LOOP_REPORT,
        version: 1,
        source: {
          componentId: `${componentId}-self-loop`,
          componentName: 'ComponentSelfLoop',
          instanceId: 'self-loop-runner',
          layer: 'self-loop'
        },
        payload: {
          status: report.status,
          componentId,
          contractType,
          version,
          gapCount: report.dependencyGaps.length,
          acceptedItemCount: report.acceptedItems.length,
          checksumMatch: report.reconciliation.checksumMatch
        }
      });
    }
    return report;
  }

  #report(fields) {
    const finishedAt = nowIso();
    return {
      id: `loop_${Math.random().toString(36).slice(2, 12)}`,
      finishedAt,
      durationMs: Date.parse(fields.finishedAt ?? finishedAt) ? Math.max(0, Date.parse(finishedAt) - Date.parse(fields.startedAt)) : 0,
      dependencyGaps: fields.gaps,
      events: fields.phaseEvents,
      status: fields.status,
      componentId: fields.componentId,
      contractType: fields.contractType,
      version: fields.version,
      rawSample: fields.rawSample ?? null,
      acceptedItems: fields.acceptedItems ?? [],
      finalAnswer: fields.finalAnswer ?? null,
      reconciliation: fields.reconciliation ?? null
    };
  }
}
