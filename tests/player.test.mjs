import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MediaArbiter = require('../web/js/arbiter.js');
require('../web/js/arbiter-sync.js');

/*
 * Minimal HTMLAudioElement stand-in: tracks play/pause/currentTime the way
 * the real element does, including the guarantee that pause() preserves
 * currentTime and that play() on an already-playing element stays a no-op.
 */
class FakeAudio {
  constructor() {
    this.paused = true;
    this.currentTime = 0;
    this.duration = 6;
    this.readyState = 1;
    this.src = '';
    this._listeners = new Map();
    this.playCalls = 0;
  }
  addEventListener(name, fn) {
    if (!this._listeners.has(name)) this._listeners.set(name, []);
    this._listeners.get(name).push(fn);
  }
  emit(name) {
    (this._listeners.get(name) || []).forEach((fn) => fn());
  }
  async play() {
    if (!this.paused) return;
    this.playCalls += 1;
    this.paused = false;
    this.emit('play');
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.emit('pause');
  }
  load() {
    this.readyState = 1;
    this.emit('loadedmetadata');
  }
}

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
}

function loadPlayer() {
  globalThis.window = globalThis;
  globalThis.localStorage = new MemoryStorage();
  globalThis.MediaArbiter = MediaArbiter;
  require('../web/js/player.js');
  const MediaPlayer = globalThis.MediaPlayer;

  const arbiter = new MediaArbiter({ now: () => '2026-12-07T00:00:00.000Z' });
  const requests = [];
  arbiter.attachSync({
    endpoint: '/api/arbitrations',
    fetch: async (url, init) => {
      const rec = JSON.parse(init.body);
      requests.push(rec);
      return {
        ok: true,
        json: async () => ({
          service: 'go-local-media-service',
          responseTime: '2026-12-07T03:00:00.000Z',
          record: { ...rec, version: requests.length },
        }),
      };
    },
  });

  const audio = new FakeAudio();
  const player = new MediaPlayer({ audio, arbiter, storage: globalThis.localStorage });
  player.setTracks([
    { id: 'track_one', title: 'one', url: '/audio/track_one.wav' },
    { id: 'track_two', title: 'two', url: '/audio/track_two.wav' },
  ]);
  return { arbiter, audio, player, requests };
}

test('repeated play from page, headset and mini window starts one track', async () => {
  const { audio, player, requests } = loadPlayer();
  await player.loadTrack(0);
  await player.play('page');
  await player.play('headset');
  await player.play('miniwindow');

  assert.equal(audio.playCalls, 1);
  assert.equal(audio.paused, false);
  const playRecs = requests.filter((r) => r.command === 'play');
  assert.equal(playRecs.length, 1);
  assert.equal(playRecs[0].source, 'page');
});

test('pause keeps progress and resume continues from the same position', async () => {
  const { audio, player } = loadPlayer();
  await player.loadTrack(0);
  await player.play('page');
  audio.currentTime = 3.5;
  await player.pause('headset');
  assert.equal(audio.paused, true);
  assert.equal(audio.currentTime, 3.5);

  await player.play('miniwindow'); // de-duped play, element simply resumes
  assert.equal(audio.paused, false);
  assert.equal(audio.currentTime, 3.5);
});

test('seek is arbitrated and persisted for resume', async () => {
  const { audio, player, requests } = loadPlayer();
  await player.loadTrack(0);
  await player.seek(4.2, 'lockscreen');
  assert.equal(audio.currentTime, 4.2);
  const seek = requests.find((r) => r.command === 'seekto');
  assert.equal(seek.source, 'lockscreen');
  assert.equal(globalThis.localStorage.getItem('mt.progress.track_one'), '4.2');
});

test('old session commands fail immediately after switching tracks', async () => {
  const { arbiter, audio, player } = loadPlayer();
  await player.loadTrack(0);
  const oldVersion = arbiter.currentVersion();
  await player.loadTrack(1, { autoplay: true, source: 'page' });

  const rec = await player.dispatch('pause', 'headset', {});
  // Override the stale version explicitly to simulate an in-flight old command.
  const stale = arbiter.decide({ command: 'pause', source: 'headset', trackVersion: oldVersion });
  assert.equal(stale.verdict, MediaArbiter.REJECTED);
  assert.equal(stale.reason, 'stale-track-version');
  assert.equal(audio.src, '/audio/track_two.wav');
  assert.equal(rec.trackVersion, 2);
});

test('previous/next move between tracks and bump the shared version', async () => {
  const { arbiter, audio, player } = loadPlayer();
  await player.loadTrack(0);
  await player.next('page');
  assert.equal(audio.src, '/audio/track_two.wav');
  assert.equal(arbiter.currentVersion(), 2);
  await player.previous('headset');
  assert.equal(audio.src, '/audio/track_one.wav');
  assert.equal(arbiter.currentVersion(), 3);
});
