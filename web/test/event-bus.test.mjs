import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus, createNestedEventTree } from '../js/core/event-bus.js';
import { EVENT_TYPES, createDefaultRegistry } from '../js/core/event-contract.js';

function createBus() {
  return new EventBus({ registry: createDefaultRegistry() });
}

test('nested scopes deliver target then ancestors with source path', () => {
  const tree = createNestedEventTree();
  const calls = [];
  tree.catalog.on(EVENT_TYPES.CATALOG_SELECTION, () => calls.push('catalog-target'));
  tree.workspace.on(EVENT_TYPES.CATALOG_SELECTION, (event) => {
    calls.push(`workspace-bubble:${event.source.componentId}`);
    assert.deepEqual(event.source.path.map((item) => item.componentId), [
      'application-root',
      'workspace-panel',
      'catalog-picker'
    ]);
  });
  tree.app.on(EVENT_TYPES.CATALOG_SELECTION, () => calls.push('app-bubble'));

  const result = tree.catalog.emit({
    type: EVENT_TYPES.CATALOG_SELECTION,
    version: 2,
    payload: { selectionId: 's1', catalogId: 'c1', items: [{ id: 'A1', label: 'Audio' }] }
  });

  assert.equal(result.status, 'delivered');
  assert.deepEqual(calls, ['catalog-target', 'workspace-bubble:catalog-picker', 'app-bubble']);
  assert.equal(result.delivery.length, 3);
});

test('cancellation records state but does not stop other listeners or propagation', () => {
  const bus = createBus();
  const root = bus.root;
  const calls = [];
  root.on(EVENT_TYPES.WORKSPACE_OPERATION, (event) => {
    calls.push('guard');
    event.cancel('missing quota');
  });
  root.on(EVENT_TYPES.WORKSPACE_OPERATION, (event) => calls.push(`action:${event.canceled}:${event.cancelReason}`));

  const result = bus.publish({
    type: EVENT_TYPES.WORKSPACE_OPERATION,
    version: 2,
    payload: { operationId: 'op1', action: 'publish', targetId: 'panel-1' }
  });

  assert.equal(result.canceled, true);
  assert.match(result.canceledReason, /missing quota/);
  assert.deepEqual(calls, ['guard', 'action:true:missing quota']);
});

test('legacy incompatible event is quarantined and does not block later legal events', () => {
  const bus = createBus();
  const legalCalls = [];
  const diagnosticCodes = [];
  bus.root.on(EVENT_TYPES.CATALOG_SELECTION, (event) => legalCalls.push(event.id));
  bus.root.on(EVENT_TYPES.CONTRACT_DIAGNOSTIC, (event) => diagnosticCodes.push(event.payload.code));

  const legacy = bus.root.emit({
    type: EVENT_TYPES.CATALOG_SELECTION,
    version: 1,
    source: { componentId: 'legacy-catalog', componentName: 'LegacyCatalog' },
    payload: { selectedIds: ['OLD-1'], catalogName: 'Old' }
  });

  assert.equal(legacy.status, 'quarantined');
  assert.equal(legacy.quarantineRecord.code, 'INCOMPATIBLE_VERSION');
  assert.equal(legacy.quarantineRecord.source.componentId, 'legacy-catalog');
  assert.match(legacy.quarantineRecord.hint, /重新绑定相关监听/);
  assert.equal(legacy.delivered, 0);
  assert.equal(bus.quarantine.records.length, 1);
  assert.ok(diagnosticCodes.includes('INCOMPATIBLE_VERSION'));

  const legal = bus.root.emit({
    type: EVENT_TYPES.CATALOG_SELECTION,
    version: 2,
    source: { componentId: 'fixed-catalog' },
    payload: { selectionId: 's2', catalogId: 'c2', items: [{ id: 'NEW-1', label: 'New' }] }
  });

  assert.equal(legal.status, 'delivered');
  assert.equal(legal.delivered, 1);
  assert.deepEqual(legalCalls, [legal.event.id]);
  assert.equal(bus.quarantine.records.length, 1);
});

test('throwing listener is isolated and remaining listeners still run', () => {
  const bus = createBus();
  const calls = [];
  bus.root.on(EVENT_TYPES.WORKSPACE_OPERATION, () => {
    calls.push('before');
    throw new Error('listener boom');
  });
  bus.root.on(EVENT_TYPES.WORKSPACE_OPERATION, () => calls.push('after'));

  const result = bus.publish({
    type: EVENT_TYPES.WORKSPACE_OPERATION,
    version: 2,
    payload: { operationId: 'op2', action: 'save', targetId: 't2' }
  });

  assert.deepEqual(calls, ['before', 'after']);
  assert.equal(result.delivered, 1);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].message, /listener boom/);
  assert.equal(bus.handlerErrors.length, 1);
});

test('stopImmediatePropagation prevents later listeners and ancestor scopes', () => {
  const tree = createNestedEventTree();
  const calls = [];
  tree.catalog.on(EVENT_TYPES.CATALOG_SELECTION, (event) => {
    calls.push('first');
    event.stopImmediatePropagation();
  });
  tree.catalog.on(EVENT_TYPES.CATALOG_SELECTION, () => calls.push('second'));
  tree.workspace.on(EVENT_TYPES.CATALOG_SELECTION, () => calls.push('workspace'));

  const result = tree.catalog.emit({
    type: EVENT_TYPES.CATALOG_SELECTION,
    version: 2,
    payload: { selectionId: 's3', catalogId: 'c3', items: [{ id: 'X', label: 'X' }] }
  });

  assert.deepEqual(calls, ['first']);
  assert.equal(result.propagationStopped, true);
});
