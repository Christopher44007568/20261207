/*
 * Mini window for "small-window" control. Uses Document Picture-in-Picture
 * when available and falls back to an in-page floating panel otherwise.
 * Both surfaces dispatch through the shared Player, so they share the exact
 * same track version and arbiter state as page buttons and headset keys.
 */
(function () {
  'use strict';

  class MiniWindow {
    constructor(player, mount) {
      this.player = player;
      this.mount = mount;
      this.window = null;
      this.root = null;
      this.supported = typeof documentPictureInPicture !== 'undefined';
    }

    buildPanel() {
      const root = document.createElement('div');
      root.className = 'mini-panel';
      root.innerHTML = `
        <div class="mini-title" data-role="title">未选择音轨</div>
        <div class="mini-row">
          <button type="button" data-act="previoustrack">上一首</button>
          <button type="button" data-act="play">播放</button>
          <button type="button" data-act="pause">暂停</button>
          <button type="button" data-act="nexttrack">下一首</button>
        </div>
        <input type="range" data-role="seek" min="0" max="0" step="0.1" value="0" />
        <div class="mini-time"><span data-role="current">0:00</span> / <span data-role="duration">0:00</span></div>
      `;

      root.querySelector('[data-act="previoustrack"]')
        .addEventListener('click', () => this.player.previous('miniwindow'));
      root.querySelector('[data-act="play"]')
        .addEventListener('click', () => this.player.play('miniwindow'));
      root.querySelector('[data-act="pause"]')
        .addEventListener('click', () => this.player.pause('miniwindow'));
      root.querySelector('[data-act="nexttrack"]')
        .addEventListener('click', () => this.player.next('miniwindow'));
      root.querySelector('[data-role="seek"]')
        .addEventListener('change', (event) => {
          this.player.seek(Number(event.target.value), 'miniwindow');
        });
      return root;
    }

    async open() {
      if (this.root) return;
      this.root = this.buildPanel();
      if (this.supported) {
        try {
          this.window = await documentPictureInPicture.requestWindow({ width: 340, height: 200 });
          this._copyStyles(this.window);
          this.window.document.body.append(this.root);
          this.window.addEventListener('pagehide', () => this.close());
          return;
        } catch (_err) {
          this.window = null; // fall back to floating panel
        }
      }
      this.root.classList.add('floating');
      this.mount.append(this.root);
    }

    close() {
      if (this.window) {
        this.window.close();
        this.window = null;
      }
      if (this.root) {
        this.root.remove();
        this.root = null;
      }
    }

    toggle() {
      return this.root ? this.close() : this.open();
    }

    _copyStyles(pipWindow) {
      document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
        const copy = pipWindow.document.createElement('link');
        copy.rel = 'stylesheet';
        copy.href = link.href;
        pipWindow.document.head.append(copy);
      });
    }

    update(state) {
      if (!this.root) return;
      const title = this.root.querySelector('[data-role="title"]');
      const seek = this.root.querySelector('[data-role="seek"]');
      const current = this.root.querySelector('[data-role="current"]');
      const duration = this.root.querySelector('[data-role="duration"]');
      title.textContent = state.track
        ? state.track.title + ' · v' + state.trackVersion
        : '未选择音轨';
      seek.max = String(state.duration || 0);
      seek.value = String(state.currentTime || 0);
      current.textContent = formatTime(state.currentTime);
      duration.textContent = formatTime(state.duration);
    }
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds)) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  window.MiniWindow = MiniWindow;
})();
