import test from 'node:test';
import assert from 'node:assert/strict';
import { SelfLoopRunner, canonicalItemsChecksum, GAP_CODES } from '../js/core/self-loop.js';
import { EVENT_TYPES } from '../js/core/event-contract.js';

const items = [
  { id: 'CAT-1003', label: '语音导览器', category: 'device', quantity: 2, selectable: true },
  { id: 'CAT-1001', label: '城市导览套件', category: 'exhibit', quantity: 1, selectable: true },
  { id: 'CAT-1002', label: 'AR 讲解卡', category: 'media', quantity: 4, selectable: false }
];

function dependencies(overrides = []) {
  return [
    { id: 'catalog-sample-api', kind: 'http', endpoint: '/api/contract/self-loop/sample', status: 'available', owner: 'catalog-picker' },
    { id: 'selection-contract-v2', kind: 'event-contract', eventType: EVENT_TYPES.CATALOG_SELECTION, version: 2, status: 'registered' },
    ...overrides
  ];
}

async function standardSample(overrides = {}) {
  const checksum = await canonicalItemsChecksum(items);
  return {
    selectionId: 'selfloop-sel-001',
    catalogId: 'catalog-2026',
    itemCount: items.length,
    dataStatus: 'sample',
    placeholder: false,
    checksum,
    checksumAlgorithm: 'sha256-canonical-items-v1',
    items: structuredClone(items),
    dependencies: dependencies(),
    ...overrides
  };
}

class FakeClient {
  constructor(sample) {
    this.sample = sample;
    this.calls = [];
  }

  async getSelfLoopSample(params) {
    this.calls.push(params);
    if (this.sample instanceof Error) throw this.sample;
    return structuredClone(this.sample);
  }
}

test('self-loop accepts Go-style consumable sample and reconciles checksum', async () => {
  const client = new FakeClient(await standardSample());
  const runner = new SelfLoopRunner({ client });

  const report = await runner.run({ componentId: 'catalog-picker', version: 2, scenario: 'standard' });

  assert.equal(report.status, 'ready');
  assert.deepEqual(report.dependencyGaps, []);
  assert.equal(report.finalAnswer.itemCount, 3);
  assert.equal(report.finalAnswer.items[0].id, 'CAT-1003');
  assert.equal(report.reconciliation.checksumMatch, true);
  assert.equal(client.calls[0].scenario, 'standard');
  assert.equal(client.calls[0].version, 2);
  assert.equal(report.events.some((phase) => phase.phase === 'reconcile' && phase.status === 'ok'), true);
});

test('placeholder response is listed as a dependency gap and never becomes final answer', async () => {
  const sample = await standardSample({
    dataStatus: 'placeholder',
    placeholder: true,
    itemCount: 1,
    checksum: null,
    items: [{ id: 'PLACEHOLDER-CAT-1', label: '占位样例', category: 'placeholder', quantity: 1 }],
    dependencies: dependencies()
  });
  const runner = new SelfLoopRunner({ client: new FakeClient(sample) });

  const report = await runner.run({ scenario: 'placeholder' });

  assert.equal(report.status, 'gaps');
  assert.equal(report.finalAnswer, null);
  assert.deepEqual(report.acceptedItems, []);
  assert.equal(report.dependencyGaps.length, 1);
  assert.equal(report.dependencyGaps[0].code, GAP_CODES.PLACEHOLDER_DATA);
  assert.equal(report.dependencyGaps[0].category, 'dependency-gap');
  assert.match(report.dependencyGaps[0].message, /不能作为最终答案/);
  assert.equal(report.rawSample.placeholder, true);
});

test('missing dependency and checksum mismatch are separately listed blockers', async () => {
  const sample = await standardSample({
    checksum: 'wrong-checksum',
    dependencies: dependencies([
      { id: 'catalog-search-index', kind: 'http', endpoint: '/api/catalog/search', status: 'missing', expected: 'available', owner: 'catalog-picker' }
    ])
  });
  const runner = new SelfLoopRunner({ client: new FakeClient(sample) });
  const report = await runner.run({ scenario: 'missing-dependency' });

  assert.equal(report.status, 'gaps');
  assert.equal(report.finalAnswer, null);
  const codes = report.dependencyGaps.map((gap) => gap.code);
  assert.ok(codes.includes(GAP_CODES.DEPENDENCY_MISSING));
  assert.ok(codes.includes(GAP_CODES.CHECKSUM_MISMATCH));
  const missing = report.dependencyGaps.find((gap) => gap.code === GAP_CODES.DEPENDENCY_MISSING);
  assert.equal(missing.dependencyId, 'catalog-search-index');
  assert.equal(missing.endpoint, '/api/catalog/search');
});

test('API failure produces an isolated dependency gap instead of throwing', async () => {
  const client = new FakeClient(new Error('connection refused'));
  const runner = new SelfLoopRunner({ client });
  const report = await runner.run({ scenario: 'standard' });

  assert.equal(report.status, 'blocked');
  assert.equal(report.finalAnswer, null);
  assert.equal(report.dependencyGaps[0].code, GAP_CODES.API_UNAVAILABLE);
  assert.match(report.dependencyGaps[0].message, /connection refused/);
});
