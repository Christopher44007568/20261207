import test from 'node:test';
import assert from 'node:assert/strict';
import { createNestedEventTree } from '../js/core/event-bus.js';
import { BindingRegistry, ForwardDedupe, createEventRelay, registerRelayBinding } from '../js/core/bindings.js';
import { EVENT_TYPES } from '../js/core/event-contract.js';

function catalogSelection(overrides = {}) {
  return {
    type: EVENT_TYPES.CATALOG_SELECTION,
    version: 2,
    payload: {
      selectionId: `sel-${Math.random().toString(36).slice(2, 8)}`,
      catalogId: 'catalog-2026',
      items: [{ id: 'CAT-1001', label: '城市导览套件', category: 'exhibit', quantity: 1 }]
    },
    ...overrides
  };
}

test('legacy event is isolated before relay and repair rebinds only catalog bindings', () => {
  const tree = createNestedEventTree();
  const { app, workspace, catalog, operationBar } = tree;
  const bindings = new BindingRegistry(tree.bus);
  const forwardedSelections = [];
  const operationCalls = [];
  const catalogDisposals = [];
  const operationDisposals = [];
  let catalogContractVersion = 1;

  app.on(EVENT_TYPES.WORKSPACE_SELECTION, (event) => {
    forwardedSelections.push(event);
  });
  app.on(EVENT_TYPES.WORKSPACE_OPERATION, () => operationCalls.push('operation'));

  bindings.register('catalog-version-listener', {
    sourceId: 'catalog-picker',
    kind: 'versioned-contract-listener',
    type: EVENT_TYPES.CATALOG_SELECTION
  }, () => {
    const unsubscribe = catalog.on(EVENT_TYPES.CATALOG_SELECTION, () => {
      assert.equal(catalogContractVersion, 2);
    }, { version: catalogContractVersion, owner: 'catalog-version-listener' });
    return () => {
      catalogDisposals.push('catalog-version-listener');
      unsubscribe();
    };
  });

  registerRelayBinding(bindings, 'catalog-relay', {
    bus: tree.bus,
    listenScope: workspace,
    emitScope: workspace,
    fromType: EVENT_TYPES.CATALOG_SELECTION,
    toType: EVENT_TYPES.WORKSPACE_SELECTION,
    sourceId: 'catalog-picker',
    relayKey: 'catalog-picker:catalog:selection->workspace:selection',
    mapPayload: (payload) => ({
      selectionId: payload.selectionId,
      catalogId: payload.catalogId,
      items: payload.items.map((item) => ({ id: item.id, label: item.label }))
    })
  });

  bindings.register('operation-bar-listener', {
    sourceId: 'operation-bar',
    kind: 'operation-listener',
    type: EVENT_TYPES.WORKSPACE_OPERATION
  }, () => {
    const unsubscribe = operationBar.on(EVENT_TYPES.WORKSPACE_OPERATION, () => {
      operationCalls.push('operation-bar');
    }, { owner: 'operation-bar-listener' });
    return () => {
      operationDisposals.push('operation-bar-listener');
      unsubscribe();
    };
  });

  const legacy = catalog.emit({
    type: EVENT_TYPES.CATALOG_SELECTION,
    version: 1,
    source: { componentId: 'legacy-catalog', componentName: 'LegacyCatalog' },
    payload: { selectedIds: ['OLD-1'], catalogName: '旧目录' }
  });
  assert.equal(legacy.status, 'quarantined');
  assert.equal(forwardedSelections.length, 0);
  assert.equal(bindings.dedupe.forwardedCount, 0);

  const otherOperation = operationBar.emit({
    type: EVENT_TYPES.WORKSPACE_OPERATION,
    version: 2,
    payload: { operationId: 'op-before-repair', action: 'refresh', targetId: 'workspace' }
  });
  assert.equal(otherOperation.status, 'delivered');
  assert.deepEqual(operationCalls, ['operation-bar', 'operation']);

  catalogContractVersion = 2;
  const rebind = bindings.rebindSource('catalog-picker');
  assert.deepEqual(rebind.reboundKeys.sort(), ['catalog-relay', 'catalog-version-listener']);
  assert.deepEqual(catalogDisposals, ['catalog-version-listener']);
  assert.deepEqual(operationDisposals, []);
  assert.equal(bindings.getStatus('catalog-version-listener').generation, 2);
  assert.equal(bindings.getStatus('catalog-relay').generation, 2);
  assert.equal(bindings.getStatus('operation-bar-listener').generation, 1);
  assert.equal(bindings.stats().sourceRebindCounts['catalog-picker'], 1);

  const first = catalog.emit(catalogSelection());
  assert.equal(first.status, 'delivered');
  assert.equal(forwardedSelections.length, 1);
  assert.equal(forwardedSelections[0].type, EVENT_TYPES.WORKSPACE_SELECTION);
  assert.equal(forwardedSelections[0].source.componentId, 'catalog-picker');
  assert.equal(forwardedSelections[0].forwardedFrom.relayKey, 'catalog-picker:catalog:selection->workspace:selection');
  assert.equal(forwardedSelections[0].id, first.event.id);

  const duplicateReplay = catalog.emit(first.event);
  assert.equal(duplicateReplay.status, 'delivered');
  assert.equal(forwardedSelections.length, 1);
  assert.equal(bindings.dedupe.duplicateCount, 1);

  bindings.rebindSource('catalog-picker');
  const second = catalog.emit(catalogSelection());
  assert.equal(second.status, 'delivered');
  assert.equal(forwardedSelections.length, 2);
  assert.notEqual(forwardedSelections[1].id, forwardedSelections[0].id);
  assert.equal(bindings.getStatus('catalog-relay').generation, 3);
  assert.equal(bindings.getStatus('operation-bar-listener').generation, 1);

  const operationAfterRepair = operationBar.emit({
    type: EVENT_TYPES.WORKSPACE_OPERATION,
    version: 2,
    payload: { operationId: 'op-after-repair', action: 'publish', targetId: 'panel-2' }
  });
  assert.equal(operationAfterRepair.status, 'delivered');
  assert.equal(operationCalls.length, 4);
  assert.deepEqual(operationCalls, ['operation-bar', 'operation', 'operation-bar', 'operation']);
  assert.deepEqual(operationDisposals, []);
});

test('relay dedupe protects against direct repeated forwarding calls', async () => {
  const tree = createNestedEventTree();
  const calls = [];
  const dedupe = new ForwardDedupe();
  const relay = createEventRelay({
    bus: tree.bus,
    listenScope: tree.workspace,
    emitScope: tree.app,
    fromType: EVENT_TYPES.CATALOG_SELECTION,
    toType: EVENT_TYPES.WORKSPACE_SELECTION,
    sourceId: 'standalone-catalog',
    dedupe
  });
  tree.app.on(EVENT_TYPES.WORKSPACE_SELECTION, () => calls.push('forwarded'));

  const { ContractEvent } = await import('../js/core/event-contract.js');
  const event = new ContractEvent(catalogSelection({
    source: { componentId: 'standalone-catalog', componentName: 'StandaloneCatalog' }
  }));
  relay.handleEvent(event);
  relay.handleEvent(event);

  assert.deepEqual(calls, ['forwarded']);
  assert.equal(dedupe.forwardedCount, 1);
  assert.equal(dedupe.duplicateCount, 1);
  relay.dispose();
});
