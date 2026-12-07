'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fake = require('./fake-dom');

const sandbox = {};
fake.install(sandbox);
globalThis.MutationObserver = sandbox.MutationObserver;
globalThis.document = sandbox.document;
globalThis.requestAnimationFrame = sandbox.requestAnimationFrame;
globalThis.cancelAnimationFrame = sandbox.cancelAnimationFrame;
globalThis.performance = sandbox.performance;
globalThis.__auditHostCaptures = true;

const { DOMAuditor } = require('../web/auditor');

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeAuditor() {
  const root = document.createElement('div');
  root.__rootConnected = true;
  const auditor = new DOMAuditor(root, { notifyMs: 1 }).start();
  globalThis.__activeAuditor = auditor;
  return { root, auditor };
}

test('records added, attribute and removed changes with identity and source', async () => {
  const { root, auditor } = makeAuditor();

  let child;
  auditor.withSource('test:add', () => {
    child = document.createElement('span');
    child.setAttribute('data-kind', 'widget');
    root.appendChild(child);
  });
  auditor.withSource('test:attr', () => child.setAttribute('title', 'hello'));
  auditor.withSource('test:remove', () => root.removeChild(child));
  await tick();

  const records = auditor.getRecords();
  assert.equal(records.length, 3);
  assert.deepEqual(records.map((r) => r.type), ['added', 'attribute', 'removed']);
  assert.match(records[0].node.id, /^n\d+$/);
  assert.equal(records[0].source, 'test:add');
  assert.equal(records[0].attrs['data-kind'], 'widget');
  assert.equal(records[1].attributeName, 'title');
  assert.equal(records[1].newValue, 'hello');
  assert.equal(records[1].node.id, records[0].node.id);
  assert.equal(records[2].source, 'test:remove');
  assert.equal(records[2].node.id, records[0].node.id);

  auditor.destroy();
});

test('filter limits replay and record queries without deleting records', async () => {
  const { root, auditor } = makeAuditor();
  const node = document.createElement('p');
  auditor.withSource('f', () => {
    root.appendChild(node);
    node.setAttribute('title', 'one');
  });
  await tick();

  auditor.setFilter({ types: ['attribute'] });
  assert.equal(auditor.getRecords().length, 2);
  assert.equal(auditor.getRecords(auditor.getFilter()).length, 1);

  const manifest = auditor.replayType('added');
  assert.equal(manifest.applied.length, 0);
  assert.equal(manifest.skipped.length, 0);

  auditor.setFilter({});
  assert.equal(auditor.getRecords().length, 2);
  auditor.destroy();
});

test('pass and fail records stay separated and retry handles only pending steps', async () => {
  const { root, auditor } = makeAuditor();
  const node = document.createElement('a');
  auditor.withSource('run', () => {
    root.appendChild(node);
    node.setAttribute('href', '#x');
  });
  await tick();

  const run = auditor.createRun('first');
  assert.equal(run.steps.length, 2);

  let calls = 0;
  const failingVerify = async () => {
    calls += 1;
    return {
      ok: false,
      status: 'failed',
      code: 'audit_verify_failed',
      source: 'go-local-service'
    };
  };

  await auditor.retryRun(run.id, failingVerify);
  assert.equal(calls, 2);
  assert.ok(run.steps.every((step) => step.status === 'failed'));
  assert.ok(run.steps.every((step) => step.result.stage === 'remote'));

  await auditor.retryRun(run.id, failingVerify);
  assert.equal(calls, 2, 'failed steps are never re-executed');

  const passingRun = auditor.createRun('local-only');
  await auditor.retryRun(passingRun.id);
  const passed = passingRun.steps.filter((s) => s.status === 'passed');
  const failed = run.steps.filter((s) => s.status === 'failed');
  assert.equal(passed.length, 2);
  assert.equal(failed.length, 2);
  assert.notEqual(run.id, passingRun.id);

  auditor.destroy();
});

test('new context after filter change closes run instead of merging its results', async () => {
  const { root, auditor } = makeAuditor();
  auditor.withSource('s', () => root.appendChild(document.createElement('h1')));
  await tick();

  const first = auditor.createRun('first');
  auditor.setFilter({ types: ['added'] });
  const second = auditor.resetForNewContext('after-filter');

  assert.equal(first.closed, true);
  assert.equal(second.closed, false);
  assert.notEqual(first.id, second.id);
  assert.equal(second.steps.length, 1);
  assert.equal(auditor.getRuns().length, 2);
  auditor.destroy();
});

test('destroy disconnects observer and clears records together', async () => {
  const { root, auditor } = makeAuditor();
  auditor.withSource('s', () => root.appendChild(document.createElement('span')));
  await tick();
  assert.equal(auditor.getRecords().length, 1);

  auditor.destroy();
  assert.equal(auditor.getRecords().length, 0);
  root.appendChild(document.createElement('span'));
  await tick();
  assert.equal(auditor.getRecords().length, 0);
});

test('pause keeps buffering in final order without high-frequency refresh, resume flushes', async () => {
  const { root, auditor } = makeAuditor();
  let changeEvents = 0;
  auditor.on('change', () => { changeEvents += 1; });

  auditor.pause();
  for (let i = 0; i < 5; i++) {
    auditor.withSource('paused-burst', () => {
      const item = document.createElement('li');
      item.setAttribute('data-i', String(i));
      root.appendChild(item);
    });
  }
  await tick();

  const buffered = auditor.getRecords({ onlyPaused: true });
  assert.equal(buffered.length, 5);
  assert.deepEqual(buffered.map((r) => r.seq), [1, 2, 3, 4, 5]);
  assert.equal(changeEvents, 0, 'no change event while paused');

  auditor.resume();
  await tick();
  assert.equal(changeEvents, 1, 'single coalesced refresh after resume');
  assert.equal(auditor.getRecords().length, 5);
  assert.ok(auditor.getRecords().every((r) => r.paused === false));

  auditor.destroy();
});

test('auditor self mutations never produce records', async () => {
  const { root, auditor } = makeAuditor();
  await tick();
  assert.equal(auditor.getRecords().length, 0, 'id attribute tagging is self-mutation');

  const node = document.createElement('section');
  root.appendChild(node);
  await tick();
  const before = auditor.getRecords().length;

  const manifest = auditor.replayType('attribute');
  assert.equal(manifest.type, 'attribute');
  await tick();
  assert.equal(auditor.getRecords().length, before);

  auditor.destroy();
});

test('replay one class of changes with self guard and skip reasons', async () => {
  const { root, auditor } = makeAuditor();

  const box = document.createElement('div');
  auditor.withSource('setup', () => {
    box.setAttribute('class', 'box');
    root.appendChild(box);
  });
  auditor.withSource('setup', () => box.setAttribute('class', 'box box--active'));
  await tick();

  const attrManifest = auditor.replayType('attribute');
  assert.equal(attrManifest.applied.length, 1);
  assert.equal(box.getAttribute('class'), 'box box--active');

  const addedManifest = auditor.replayType('added');
  assert.equal(addedManifest.skipped[0].reason, 'already-present');

  const removedManifest = auditor.replayType('removed');
  assert.equal(removedManifest.applied.length, 0);
  assert.ok(removedManifest.skipped.every((item) => item.reason === 'already-removed'));

  root.removeChild(box);
  await tick();
  root.appendChild(box);
  await tick();
  const removedNow = auditor.replayType('removed');
  assert.equal(removedNow.applied.length, 1);
  assert.equal(removedNow.skipped.length, 0);

  auditor.destroy();
});
