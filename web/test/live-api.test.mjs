import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContractApiClient } from '../js/core/api-client.js';
import { SelfLoopRunner, canonicalItemsChecksum } from '../js/core/self-loop.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

let baseUrl;
let client;
let serverProcess;
let tempDir;
let serverLogs = '';

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eventcontract-live-'));
  const binary = path.join(tempDir, 'eventcontract-server');
  execFileSync('go', ['build', '-o', binary, './cmd/eventcontract-server'], {
    cwd: root,
    stdio: 'pipe'
  });
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(binary, [
    '-addr', `127.0.0.1:${port}`,
    '-web', path.join(root, 'web')
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  serverProcess.stdout.on('data', (chunk) => { serverLogs += chunk.toString(); });
  serverProcess.stderr.on('data', (chunk) => { serverLogs += chunk.toString(); });

  let healthy = false;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/healthz`);
      if (response.ok) {
        healthy = true;
        break;
      }
    } catch {
      await sleep(125);
    }
  }
  if (!healthy) {
    serverProcess.kill('SIGKILL');
    throw new Error(`Go server did not become healthy\n${serverLogs}`);
  }
  client = new ContractApiClient({ baseUrl });
});

after(async () => {
  serverProcess?.kill('SIGTERM');
  await sleep(250);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Go sample checksum matches the browser canonical algorithm and self-loop becomes ready', async () => {
  const sample = await client.getSelfLoopSample({ componentId: 'catalog-picker', version: 2, scenario: 'standard' });
  const localChecksum = await canonicalItemsChecksum(sample.items);
  assert.equal(sample.checksum, localChecksum);
  assert.equal(sample.itemCount, 3);
  assert.equal(sample.dataStatus, 'sample');

  const runner = new SelfLoopRunner({ client });
  const report = await runner.run({ scenario: 'standard' });
  assert.equal(report.status, 'ready');
  assert.equal(report.dependencyGaps.length, 0);
  assert.equal(report.finalAnswer.itemCount, 3);
  assert.equal(report.reconciliation.checksumMatch, true);
});

test('live placeholder and missing dependency scenarios produce separate gaps', async () => {
  const runner = new SelfLoopRunner({ client });
  const placeholder = await runner.run({ scenario: 'placeholder' });
  assert.equal(placeholder.status, 'gaps');
  assert.equal(placeholder.finalAnswer, null);
  assert.ok(placeholder.dependencyGaps.some((gap) => gap.code === 'PLACEHOLDER_DATA_NOT_FINAL'));

  const missing = await runner.run({ scenario: 'missing-dependency' });
  assert.equal(missing.status, 'gaps');
  assert.ok(missing.dependencyGaps.some((gap) => gap.code === 'DEPENDENCY_MISSING'));
});

test('live concurrent modifications and rollback preserve newer records', async () => {
  await client.modifySelfLoop({
    kind: 'record',
    source: 'live-seed',
    record: { id: 'live-preserve', value: { stage: 'checkpoint' } }
  });
  const checkpoint = await client.createCheckpoint({ label: 'live rollback check' });

  await Promise.all([
    client.modifySelfLoop({
      kind: 'contract',
      source: 'live-concurrent-contract',
      contract: { eventContractVersion: 3, bindingProfile: 'live-v3' }
    }),
    client.modifySelfLoop({
      kind: 'record',
      source: 'live-newer-edit',
      expectedRecordVersion: 1,
      record: { id: 'live-preserve', value: { stage: 'newer-than-checkpoint' } }
    }),
    ...Array.from({ length: 4 }, (_, index) => client.modifySelfLoop({
      kind: 'record',
      source: 'live-concurrent-create',
      record: { id: `live-new-${index + 1}`, value: { index: index + 1 } }
    }))
  ]);

  const rollback = await client.rollbackCheckpoint(checkpoint.checkpoint.id);
  assert.equal(rollback.ok, true);
  assert.equal(rollback.restoredContract.eventContractVersion, 2);
  assert.ok(rollback.preserved.some((item) => item.id === 'live-preserve' && item.reason === 'newer_than_checkpoint'));
  assert.equal(rollback.preserved.filter((item) => item.reason === 'created_after_checkpoint').length, 4);

  const state = await client.getSelfLoopState();
  const preserve = state.records.find((record) => record.id === 'live-preserve');
  assert.deepEqual(preserve.value, { stage: 'newer-than-checkpoint' });
  for (let index = 1; index <= 4; index += 1) {
    assert.ok(state.records.some((record) => record.id === `live-new-${index}`));
  }
  assert.equal(state.contract.eventContractVersion, 2);
});

test('Go server hosts the built static page', async () => {
  const response = await fetch(`${baseUrl}/`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /版本化组件事件契约自环台/);
  assert.match(html, /\.\/js\/main\.js/);
});
