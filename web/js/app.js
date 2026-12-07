/*
 * Bootstrap: wires tracks, player, media session, mini window, arbitration
 * panel and the Go local service together.
 */
(function () {
  'use strict';

  const arbiter = new MediaArbiter({
    save: (rec) => ArbitrationPanel.save(rec),
  });
  arbiter.attachSync({
    endpoint: '/api/arbitrations',
    fetch: window.fetch.bind(window),
  });

  const saved = ArbitrationPanel.loadSaved();
  arbiter.hydrate(saved);

  const audio = document.getElementById('audio');
  const player = new MediaPlayer({ audio, arbiter });
  const mediaSession = new MediaSessionAdapter(player);
  mediaSession.install();

  const panel = new ArbitrationPanel(arbiter, {
    body: document.getElementById('arbitration-body'),
    status: document.getElementById('arbitration-status'),
  });
  panel.render();

  const mini = new MiniWindow(player, document.getElementById('mini-mount'));

  const els = {
    tracks: document.getElementById('tracks'),
    play: document.getElementById('btn-play'),
    pause: document.getElementById('btn-pause'),
    prev: document.getElementById('btn-prev'),
    next: document.getElementById('btn-next'),
    mini: document.getElementById('btn-mini'),
    seek: document.getElementById('seek'),
    current: document.getElementById('current-time'),
    duration: document.getElementById('duration-time'),
    nowPlaying: document.getElementById('now-playing'),
    capability: document.getElementById('capability'),
  };

  function fmt(seconds) {
    if (!Number.isFinite(seconds)) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  function renderState(state) {
    els.nowPlaying.textContent = state.track
      ? state.track.title + '（版本 v' + state.trackVersion + '）'
      : '未选择音轨';
    els.current.textContent = fmt(state.currentTime);
    els.duration.textContent = fmt(state.duration);
    if (state.duration) {
      els.seek.max = String(state.duration);
      els.seek.value = String(state.currentTime);
    }
    mediaSession.setState(state.paused);
    mediaSession.setPositionState(state);
    mini.update(state);
  }

  player.onState(renderState);

  arbiter.on('trackchange', ({ trackId }) => {
    const track = player.tracks.find((item) => item.id === trackId);
    mediaSession.setMetadata(track);
  });

  els.play.addEventListener('click', () => player.play('page'));
  els.pause.addEventListener('click', () => player.pause('page'));
  els.prev.addEventListener('click', () => player.previous('page'));
  els.next.addEventListener('click', () => player.next('page'));
  els.mini.addEventListener('click', () => mini.toggle());
  els.seek.addEventListener('change', (event) => {
    player.seek(Number(event.target.value), 'page');
  });

  els.tracks.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-index]');
    if (!button) return;
    player.loadTrack(Number(button.dataset.index), { autoplay: true, source: 'page' });
  });

  // Reconcile whenever the page becomes visible again (lock screen / tab
  // switch return), plus when the arbitration section is expanded.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') panel.reconcileWhenVisible();
  });
  window.addEventListener('focus', () => panel.reconcileWhenVisible());
  const section = document.getElementById('arbitration-section');
  section.addEventListener('toggle', () => {
    if (section.open) panel.reconcileWhenVisible();
  });

  els.capability.textContent = mediaSession.supported
    ? 'Media Session 可用：耳机按键 / 锁屏控制已接入'
    : 'Media Session 不可用：页面按钮与小窗保持相同状态继续工作';

  async function boot() {
    const res = await fetch('/api/tracks');
    const body = await res.json();
    player.setTracks(body.tracks);
    els.tracks.innerHTML = body.tracks.map((track, index) => `
      <li><button type="button" data-index="${index}">${track.title}</button></li>
    `).join('');
    panel.reconcileWhenVisible();
  }

  boot().catch((err) => {
    els.capability.textContent = '初始化失败：' + err.message;
  });
})();
