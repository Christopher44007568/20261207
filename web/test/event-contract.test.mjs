import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ContractEvent,
  ContractRegistry,
  EVENT_TYPES,
  createDefaultRegistry
} from '../js/core/event-contract.js';

test('ContractEvent carries version, source, identity and cancellation state', () => {
  const event = new ContractEvent({
    type: EVENT_TYPES.CATALOG_SELECTION,
    version: 2,
    source: { componentId: 'catalog-picker', componentName: 'CatalogPicker', instanceId: 'c1' },
    payload: { selectionId: 's1', catalogId: 'c', items: [{ id: 'i1', label: 'Item' }] }
  });

  assert.match(event.id, /^evt_/);
  assert.equal(event.version, 2);
  assert.equal(event.source.componentId, 'catalog-picker');
  assert.equal(event.cancelable, true);
  assert.equal(event.canceled, false);

  event.cancel('quota exceeded');
  assert.equal(event.canceled, true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.cancelReason, 'quota exceeded');
  assert.throws(() => new ContractEvent({ type: 'x', version: 1, cancelable: false }).cancel(), /not cancelable/);
});

test('default registry accepts current v2 contract and rejects legacy v1', () => {
  const registry = createDefaultRegistry();
  const valid = registry.validate({
    type: EVENT_TYPES.CATALOG_SELECTION,
    version: 2,
    payload: { selectionId: 's1', catalogId: 'cat-1', items: [{ id: 'A-1', label: 'Guide' }] }
  });
  assert.equal(valid.ok, true);

  const legacy = registry.validate({
    type: EVENT_TYPES.CATALOG_SELECTION,
    version: 1,
    payload: { selectedIds: ['A-1'], catalogName: 'Old Catalog' }
  });
  assert.equal(legacy.ok, false);
  assert.equal(legacy.code, 'INCOMPATIBLE_VERSION');
  assert.deepEqual([...legacy.contract.supportedVersions], [2]);
  assert.match(registry.repairHint(legacy, { source: { componentId: 'legacy-catalog' }, type: EVENT_TYPES.CATALOG_SELECTION }), /修复到 v2/);
});

test('registry reports payload and unknown contract failures with separate codes', () => {
  const registry = new ContractRegistry([
    { type: 'demo:thing', currentVersion: 3, requiredPayload: ['thingId'] }
  ]);

  const badPayload = registry.validate({ type: 'demo:thing', version: 3, payload: {} });
  assert.equal(badPayload.ok, false);
  assert.equal(badPayload.code, 'INVALID_PAYLOAD');
  assert.match(badPayload.errors[0], /thingId/);

  const unknown = registry.validate({ type: 'demo:missing', version: 1, payload: {} });
  assert.equal(unknown.code, 'UNKNOWN_EVENT_TYPE');

  const badVersion = registry.validate({ type: 'demo:thing', version: 0, payload: { thingId: 't' } });
  assert.equal(badVersion.code, 'INVALID_VERSION');
});
