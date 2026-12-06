import test from 'node:test';
import assert from 'node:assert/strict';

import { PhaseController } from '../../web/js/phase.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function fakeApi(store) {
  return {
    async fetchSample({ filter, phase, token }) {
      const version = filter === 'beta' ? '2.0.0' : '1.4.0';
      const dataSource = `fixture://${filter}/${phase}/v${version}`;
      store.calls.push({ filter, phase, token });
      // Allow tests to delay individual responses.
      if (store.delay) await store.delay;
      return {
        data: { version, channel: filter, phase, steps: [] },
        dataSource,
        version,
        token,
      };
    },
    async fetchVersionEvent({ filter, phase, token }) {
      const version = filter === 'beta' ? '2.0.0' : '1.4.0';
      return {
        data: { type: 'new-version', version },
        dataSource: `fixture://background-push/${filter}/${phase}`,
        version,
        token,
      };
    },
  };
}

test('late request is stale and cannot replace the newer result', async () => {
  const store = { calls: [] };
  const controller = new PhaseController({
    api: fakeApi(store),
    storage: memoryStorage(),
  });
  const outcome = await controller.simulateLateRequest(async (token) =>
    fakeApi(store).fetchSample({
      filter: controller.filter,
      phase: controller.phase,
      token,
    }));
  assert.equal(outcome.stale, true);
  assert.equal(outcome.kept.token.id, 2);
  assert.equal(outcome.dropped.token.id, 1);
  const audit = controller.audit.list();
  assert.ok(audit.some((e) => e.kind === 'stale-response' && e.status === 'discarded'));
});

test('filter switch archives old run; subsequent old-token responses are dropped', async () => {
  const store = { calls: [] };
  const controller = new PhaseController({
    api: fakeApi(store),
    storage: memoryStorage(),
  });
  await controller.loadSample();
  assert.equal(controller.lastResult.version, '1.4.0');

  controller.setFilter('beta');
  const staleToken = store.calls[0].token;
  assert.equal(controller.guard.isStale(staleToken), true);
  assert.equal(controller.guard.archives[0].nextFilter, 'beta');

  await controller.loadSample();
  assert.equal(controller.lastResult.version, '2.0.0');
  assert.equal(controller.lastResult.dataSource, 'fixture://beta/portrait/v2.0.0');
});

test('background version event is processed once with source recorded', async () => {
  const controller = new PhaseController({
    api: fakeApi({ calls: [] }),
    storage: memoryStorage(),
  });
  const first = await controller.handleBackgroundVersion();
  const second = await controller.handleBackgroundVersion();
  assert.ok(first);
  assert.equal(second, null);
  assert.equal(first.dataSource, 'fixture://background-push/stable/portrait');
  const entries = controller.audit.list().filter((e) => e.kind === 'background-version');
  assert.equal(entries.length, 1);
});

test('injected failure records the failing step and data source', async () => {
  const controller = new PhaseController({
    api: fakeApi({ calls: [] }),
    storage: memoryStorage(),
  });
  const result = await controller.loadSample({ injectedError: 'apply-layout' });
  assert.equal(result, null);
  const entry = controller.audit.list().at(-1);
  assert.equal(entry.status, 'failed');
  assert.equal(entry.atStep, 'apply-layout');
  assert.match(entry.dataSource, /injected:\/\//);
});

test('confirmed result blocks later applications for the same filter/phase', async () => {
  const store = { calls: [] };
  const controller = new PhaseController({
    api: fakeApi(store),
    storage: memoryStorage(),
  });
  await controller.loadSample();
  controller.confirmResult('portrait', '已核对完毕');
  const token = controller.guard.begin('portrait');
  assert.equal(controller.guard.canApply(token, true), false);
  assert.ok(controller.confirmedResults.get('stable/portrait'));
});
