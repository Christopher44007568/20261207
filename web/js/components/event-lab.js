import { createNestedEventTree } from '../core/event-bus.js';
import { BindingRegistry, registerRelayBinding } from '../core/bindings.js';
import { EVENT_TYPES } from '../core/event-contract.js';
import { $, showToast } from './ui-utils.js';
import { createEventLogView } from './event-log-view.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function validCatalogPayload(selectionId) {
  return {
    selectionId,
    catalogId: 'catalog-2026',
    items: [{ id: 'CAT-1001', label: '城市导览套件', category: 'exhibit', quantity: 1, selectable: true }]
  };
}

export function mountEventLab() {
  const streamBody = $('#eventStream');
  const summaryElement = $('#eventSummary');
  const quarantineList = $('#quarantineList');
  const quarantineBanner = $('#quarantineBanner');
  const metricsElement = $('#bindingMetrics');
  const catalogVersionBadge = $('#catalogVersionBadge');
  const catalogStateText = $('#catalogStateText');
  const quotaGuard = $('#quotaGuard');
  const autoDemoButton = $('#autoDemoButton');
  const clearLogsButton = $('#clearEventLogs');
  const repairButton = document.querySelector('[data-action="repair"]');
  const repairedButton = document.querySelector('[data-action="emit-repaired"]');
  const armErrorButton = document.querySelector('[data-action="arm-listener-error"]');

  const view = createEventLogView({ streamBody, summaryElement, quarantineList, quarantineBanner, metricsElement });
  const tree = createNestedEventTree();
  const { bus, app, workspace, catalog, operationBar } = tree;
  const bindings = new BindingRegistry(bus);
  const legacyCatalog = workspace.child({
    componentId: 'legacy-catalog',
    componentName: 'LegacyCatalog',
    instanceId: 'legacy-catalog-01',
    layer: 'legacy-component'
  });

  const counters = {
    forwardedCount: 0,
    actionExecutions: 0,
    canceledActions: 0,
    quarantined: 0,
    catalogAdapterCalls: 0,
    operationBindingCalls: 0
  };
  const state = { legacyRepaired: false, armNextError: false, running: false, legacyVersion: 1 };

  function refreshMetrics() {
    const stats = bindings.stats();
    stats.bindings = bindings.list();
    view.renderMetrics(stats, counters);
  }

  operationBar.on(EVENT_TYPES.WORKSPACE_OPERATION, () => {
    if (!state.armNextError) return;
    state.armNextError = false;
    armErrorButton.textContent = '下一次合法监听抛错';
    armErrorButton.classList.remove('danger');
    throw new Error('演示监听器异常：总线已隔离该监听器错误，其他监听继续执行');
  }, { owner: 'arm-error-listener' });

  app.on(EVENT_TYPES.WORKSPACE_OPERATION, (event) => {
    if (quotaGuard.checked && event.payload.action === 'publish') {
      event.cancel('配额守卫：当前工作区没有发布额度');
    }
  }, { owner: 'quota-guard' });

  app.on(EVENT_TYPES.WORKSPACE_OPERATION, (event) => {
    if (event.canceled) {
      counters.canceledActions += 1;
      showToast(`操作已取消：${event.cancelReason}`, 'warn', 2600);
    } else {
      counters.actionExecutions += 1;
      showToast(`操作已执行：${event.payload.action}（${event.payload.operationId}）`, 'success', 1800);
    }
    refreshMetrics();
  }, { owner: 'operation-executor' });

  bindings.register('catalog-version-listener', {
    sourceId: 'catalog-picker',
    kind: 'versioned-contract-listener',
    type: EVENT_TYPES.CATALOG_SELECTION
  }, () => catalog.on(EVENT_TYPES.CATALOG_SELECTION, () => {
    counters.catalogAdapterCalls += 1;
  }, { version: 2, owner: 'catalog-version-listener' }));

  registerRelayBinding(bindings, 'catalog-relay', {
    bus,
    listenScope: workspace,
    emitScope: workspace,
    fromType: EVENT_TYPES.CATALOG_SELECTION,
    toType: EVENT_TYPES.WORKSPACE_SELECTION,
    sourceId: 'catalog-picker',
    relayKey: 'catalog-picker:catalog:selection->workspace:selection',
    mapPayload: (payload) => ({
      selectionId: payload.selectionId,
      catalogId: payload.catalogId,
      items: payload.items.map((item) => ({
        id: item.id,
        label: item.label,
        category: item.category,
        quantity: item.quantity,
        selectable: item.selectable
      }))
    }),
    onForward: () => {
      counters.forwardedCount += 1;
      refreshMetrics();
    }
  });

  bindings.register('operation-bar-listener', {
    sourceId: 'operation-bar',
    kind: 'operation-listener',
    type: EVENT_TYPES.WORKSPACE_OPERATION
  }, () => operationBar.on(EVENT_TYPES.WORKSPACE_OPERATION, () => {
    counters.operationBindingCalls += 1;
  }, { owner: 'operation-bar-listener' }));

  bindings.register('legacy-version-listener', {
    sourceId: 'legacy-catalog',
    kind: 'versioned-contract-listener',
    type: EVENT_TYPES.CATALOG_SELECTION
  }, () => legacyCatalog.on(EVENT_TYPES.CATALOG_SELECTION, () => {
    counters.catalogAdapterCalls += 1;
  }, { version: state.legacyVersion, owner: 'legacy-version-listener' }));

  registerRelayBinding(bindings, 'legacy-relay', {
    bus,
    listenScope: workspace,
    emitScope: workspace,
    fromType: EVENT_TYPES.CATALOG_SELECTION,
    toType: EVENT_TYPES.WORKSPACE_SELECTION,
    sourceId: 'legacy-catalog',
    relayKey: 'legacy-catalog:catalog:selection->workspace:selection',
    targetVersion: 2,
    mapPayload: (payload) => ({
      selectionId: payload.selectionId ?? `legacy-${Date.now()}`,
      catalogId: payload.catalogId ?? 'legacy-catalog',
      items: Array.isArray(payload.items) ? payload.items : []
    }),
    onForward: () => {
      counters.forwardedCount += 1;
      refreshMetrics();
    }
  });

  app.on('*', (event, context) => view.appendEvent(event, context), { owner: 'event-stream-logger' });

  bus.quarantine.subscribe((record) => {
    counters.quarantined = bus.quarantine.records.length;
    view.appendQuarantineRow(record);
    view.renderQuarantine(record);
    refreshMetrics();
  });

  function emitValidCatalog() {
    catalog.emit({
      type: EVENT_TYPES.CATALOG_SELECTION,
      version: 2,
      payload: validCatalogPayload(`sel-ui-${Date.now()}`)
    });
    refreshMetrics();
  }

  function emitLegacyEvent() {
    legacyCatalog.emit({
      type: EVENT_TYPES.CATALOG_SELECTION,
      version: 1,
      payload: { selectedIds: ['LEGACY-001'], catalogName: '旧目录 v1' }
    });
  }

  function repairLegacy() {
    state.legacyVersion = 2;
    const result = bindings.rebindSource('legacy-catalog');
    state.legacyRepaired = true;
    repairedButton.disabled = false;
    repairButton.textContent = '再次重绑 LegacyCatalog';
    catalogVersionBadge.textContent = 'v2 / legacy fixed';
    catalogVersionBadge.classList.remove('old');
    catalogStateText.textContent = `CatalogPicker 主链路为 v2；LegacyCatalog 已修复到 v2，本次只重建 ${result.reboundKeys.length} 个 legacy-catalog 绑定。`;
    showToast(`定向重绑完成：${result.reboundKeys.join(', ')}`, 'success', 4200);
    refreshMetrics();
    return result;
  }

  function emitRepairedLegacy() {
    if (!state.legacyRepaired) {
      showToast('请先修复 LegacyCatalog 并重新绑定相关监听', 'warn');
      return;
    }
    legacyCatalog.emit({
      type: EVENT_TYPES.CATALOG_SELECTION,
      version: 2,
      payload: validCatalogPayload(`sel-legacy-fixed-${Date.now()}`)
    });
    refreshMetrics();
  }

  function emitOperation(action = 'publish', sourceScope = operationBar) {
    sourceScope.emit({
      type: EVENT_TYPES.WORKSPACE_OPERATION,
      version: 2,
      payload: {
        operationId: `op-ui-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        action,
        targetId: 'workspace-panel',
        amount: 1
      }
    });
    refreshMetrics();
  }

  document.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', () => {
      switch (button.dataset.action) {
        case 'emit-valid': emitValidCatalog(); break;
        case 'emit-legacy': emitLegacyEvent(); break;
        case 'repair': repairLegacy(); break;
        case 'emit-repaired': emitRepairedLegacy(); break;
        case 'emit-operation': emitOperation('publish'); break;
        case 'emit-other-operation': emitOperation('refresh'); break;
        case 'arm-listener-error':
          state.armNextError = true;
          armErrorButton.textContent = '已武装：下一次操作抛错';
          armErrorButton.classList.add('danger');
          showToast('已武装：下一次 OperationBar 监听器会抛错并被隔离', 'warn');
          break;
        default: break;
      }
    });
  });

  clearLogsButton.addEventListener('click', () => {
    view.clear();
    bus.quarantine.clear();
    counters.quarantined = 0;
    refreshMetrics();
  });

  async function runAutoDemo() {
    if (state.running) return;
    state.running = true;
    autoDemoButton.disabled = true;
    try {
      view.clear();
      bus.quarantine.clear();
      counters.forwardedCount = 0;
      counters.actionExecutions = 0;
      counters.canceledActions = 0;
      counters.quarantined = 0;
      refreshMetrics();
      emitValidCatalog();
      await wait(420);
      emitLegacyEvent();
      await wait(700);
      emitOperation('refresh');
      await wait(420);
      repairLegacy();
      await wait(520);
      emitRepairedLegacy();
      await wait(420);
      emitOperation('publish');
      showToast('自动演示完成：旧事件隔离、定向重绑、去重转发和取消均已验证', 'success', 5200);
    } finally {
      state.running = false;
      autoDemoButton.disabled = false;
      refreshMetrics();
    }
  }

  autoDemoButton.addEventListener('click', runAutoDemo);
  refreshMetrics();
  return { bus, bindings, tree, runAutoDemo };
}
