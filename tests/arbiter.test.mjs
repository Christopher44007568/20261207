import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MediaArbiter = require('../web/js/arbiter.js');
require('../web/js/arbiter-sync.js');

function makeArbiter() {
  let seq = 0;
  const saved = [];
  const arbiter = new MediaArbiter({
    now: () => '2026-12-07T00:00:00.000Z',
    id: () => 'id-' + (++seq),
    save: (rec) => saved.push(rec),
  });
  return { arbiter, saved };
}

test('switchTrack bumps version and rejects stale-session commands', () => {
  const { arbiter } = makeArbiter();
  arbiter.switchTrack('track-a');
  const oldVersion = arbiter.currentVersion();
  arbiter.switchTrack('track-b');

  const stale = arbiter.decide({
    command: 'play',
    source: 'headset',
    trackVersion: oldVersion,
  });
  assert.equal(stale.verdict, MediaArbiter.REJECTED);
  assert.equal(stale.reason, 'stale-track-version');
  assert.equal(stale.trackId, 'track-b');
});

test('repeated play starts one track: second command returns original record', () => {
  const { arbiter, saved } = makeArbiter();
  arbiter.switchTrack('track-a');

  const first = arbiter.decide({ command: 'play', source: 'page' });
  const second = arbiter.decide({ command: 'play', source: 'headset' });
  const third = arbiter.decide({ command: 'play', source: 'miniwindow' });

  assert.equal(first.verdict, MediaArbiter.ACCEPTED);
  assert.equal(second.id, first.id);
  assert.equal(third.id, first.id);
  assert.equal(arbiter.records.filter((r) => r.command === 'play').length, 1);
  assert.equal(saved.filter((r) => r.command === 'play').length, 1);
});

test('pause, seek and previous are not de-duplicated', () => {
  const { arbiter } = makeArbiter();
  arbiter.switchTrack('track-a');
  const p1 = arbiter.decide({ command: 'pause', source: 'page' });
  const p2 = arbiter.decide({ command: 'pause', source: 'headset' });
  const seek = arbiter.decide({ command: 'seekto', source: 'lockscreen' });
  assert.notEqual(p1.id, p2.id);
  assert.equal(seek.verdict, MediaArbiter.ACCEPTED);
});

test('page, headset and mini window share one track version', () => {
  const { arbiter } = makeArbiter();
  arbiter.switchTrack('track-a');
  for (const source of ['page', 'headset', 'miniwindow']) {
    const rec = arbiter.decide({ command: 'pause', source });
    assert.equal(rec.trackVersion, 1);
    assert.equal(rec.trackId, 'track-a');
  }
});

test('dedup resets after switching tracks, stale play stays rejected', () => {
  const { arbiter } = makeArbiter();
  arbiter.switchTrack('track-a');
  const playA = arbiter.decide({ command: 'play', source: 'page' });
  arbiter.switchTrack('track-b');

  const stalePlay = arbiter.decide({
    command: 'play',
    source: 'headset',
    trackVersion: playA.trackVersion,
  });
  assert.equal(stalePlay.verdict, MediaArbiter.REJECTED);

  const playB = arbiter.decide({ command: 'play', source: 'page' });
  assert.equal(playB.verdict, MediaArbiter.ACCEPTED);
  assert.notEqual(playB.id, playA.id);
  assert.equal(playB.trackVersion, 2);
});

test('submit merges service version and response time into canonical record', async () => {
  const { arbiter } = makeArbiter();
  arbiter.switchTrack('track-a');
  const rec = arbiter.decide({ command: 'play', source: 'page' });

  arbiter.attachSync({
    endpoint: '/api/arbitrations',
    fetch: async (url, init) => {
      assert.equal(url, '/api/arbitrations');
      assert.equal(init.method, 'POST');
      return {
        ok: true,
        json: async () => ({
          service: 'go-local-media-service',
          responseTime: '2026-12-07T01:00:00.000Z',
          record: { ...rec, version: 1, serverTime: '2026-12-07T01:00:00.000Z' },
        }),
      };
    },
  });

  const body = await arbiter.submit(rec);
  assert.equal(body.record.version, 1);
  assert.equal(rec.version, 1);
  assert.equal(rec.responseTime, '2026-12-07T01:00:00.000Z');
  assert.equal(arbiter.latestServerVersion(), 1);
});

test('reconcile pulls by version and reports verdict mismatches', async () => {
  const { arbiter } = makeArbiter();
  arbiter.attachSync({
    endpoint: '/api/arbitrations',
    fetch: async (url) => {
      assert.equal(url, '/api/arbitrations?after=0');
      return {
        ok: true,
        json: async () => ({
          service: 'go-local-media-service',
          responseTime: '2026-12-07T02:00:00.000Z',
          latest: 2,
          records: [
            { id: 'srv-1', command: 'play', verdict: 'accepted', version: 1, dedupKey: '' },
            { id: 'srv-2', command: 'pause', verdict: 'accepted', version: 2, dedupKey: '' },
          ],
        }),
      };
    },
  });

  const report = await arbiter.reconcile();
  assert.equal(report.latest, 2);
  assert.equal(report.records.length, 2);
  assert.deepEqual(report.mismatches, []);
  assert.equal(arbiter.latestServerVersion(), 2);

  // Next reconcile uses the updated cursor.
  arbiter.attachSync({
    endpoint: '/api/arbitrations',
    fetch: async (url) => {
      assert.equal(url, '/api/arbitrations?after=2');
      return { ok: true, json: async () => ({ records: [], latest: 2, responseTime: 'x', service: 's' }) };
    },
  });
  await arbiter.reconcile();
});

test('reconcile flags a disagreement between local and stored verdict', async () => {
  const { arbiter } = makeArbiter();
  arbiter.switchTrack('track-a');
  const local = arbiter.decide({ command: 'play', source: 'page' });
  assert.equal(local.verdict, 'accepted');

  arbiter.attachSync({
    endpoint: '/api/arbitrations',
    fetch: async () => ({
      ok: true,
      json: async () => ({
        service: 's', responseTime: 't', latest: 1,
        records: [{ id: local.id, command: 'play', verdict: 'rejected', version: 1, dedupKey: '' }],
      }),
    }),
  });
  const report = await arbiter.reconcile();
  assert.equal(report.mismatches.length, 1);
  assert.equal(report.mismatches[0].id, local.id);
});
