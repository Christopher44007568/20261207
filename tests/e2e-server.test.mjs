import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MediaArbiter = require('../web/js/arbiter.js');
require('../web/js/arbiter-sync.js');

const base = process.env.MEDIA_BASE_URL || 'http://127.0.0.1:18080';

const e2eTest = process.env.RUN_E2E ? test : test.skip;

e2eTest('end-to-end arbitration against Go service', async (t) => {
  const arbiter = new MediaArbiter();
  arbiter.attachSync({ endpoint: base + '/api/arbitrations', fetch });
  const runId = 'e2e-' + Date.now() + '-';
  let seq = 0;
  arbiter._id = () => runId + (++seq);

  await t.test('health and track listing carry service name and response time', async () => {
    const health = await (await fetch(base + '/api/health')).json();
    assert.equal(health.service, 'go-local-media-service');
    assert.ok(health.responseTime);
    const tracks = await (await fetch(base + '/api/tracks')).json();
    assert.ok(tracks.tracks.length >= 3);
    assert.ok(tracks.responseTime);
  });

  await t.test('play submitted once, duplicate play collapses server-side', async () => {
    arbiter.switchTrack('track_one');
    const first = arbiter.decide({ command: 'play', source: 'page' });
    first.dedupKey = 'e2e-v1:play:' + runId;
    const resp1 = await arbiter.submit(first);
    assert.equal(resp1.record.version >= 1, true);
    assert.ok(resp1.responseTime);

    const dup = arbiter.decide({ command: 'play', source: 'headset' });
    assert.equal(dup.id, first.id);
    dup.dedupKey = first.dedupKey;
    const resp2 = await arbiter.submit(dup);
    assert.equal(resp2.record.id, first.id);
    assert.equal(resp2.record.version, resp1.record.version);
  });

  await t.test('stale command after track switch is rejected and still recorded', async () => {
    const oldVersion = arbiter.currentVersion();
    arbiter.switchTrack('track_two');
    const stale = arbiter.decide({
      command: 'pause',
      source: 'headset',
      trackVersion: oldVersion,
    });
    assert.equal(stale.verdict, 'rejected');
    const resp = await arbiter.submit(stale);
    assert.equal(resp.record.verdict, 'rejected');
    assert.equal(resp.record.reason, 'stale-track-version');
  });

  await t.test('reconcile after re-showing the panel returns no mismatch', async () => {
    const report = await arbiter.reconcile();
    const runMismatches = report.mismatches.filter((m) => m.id.startsWith(runId));
    assert.deepEqual(runMismatches, []);
    assert.ok(report.responseTime);
    assert.equal(report.service, 'go-local-media-service');
  });
});
