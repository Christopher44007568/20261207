/*
 * Adapter between the browser Media Session API (headset buttons, lock
 * screen, hardware media keys) and the shared Player/arbiter.
 *
 * When the browser lacks Media Session support, supported() is false and no
 * handler is installed; the page buttons keep driving the same player, so
 * behavior stays identical apart from OS-level integration.
 */
(function () {
  'use strict';

  const ACTIONS = [
    'play',
    'pause',
    'toggleplaypause',
    'previoustrack',
    'nexttrack',
    'seekto',
  ];

  class MediaSessionAdapter {
    constructor(player) {
      this.player = player;
      this.session = (typeof navigator !== 'undefined' && navigator.mediaSession) || null;
      this.supported = Boolean(this.session && 'setActionHandler' in this.session);
      this._installed = false;
    }

    install() {
      if (!this.supported || this._installed) return;
      const player = this.player;

      ACTIONS.forEach((action) => {
        try {
          this.session.setActionHandler(action, (details) => {
            if (action === 'toggleplaypause') {
              return player.audio.paused
                ? player.play('headset')
                : player.pause('headset');
            }
            if (action === 'seekto') {
              return player.seek(details.seekTime, 'headset');
            }
            return player.dispatch(action, 'headset', details);
          });
        } catch (_err) {
          // Some engines throw for unsupported actions; ignore safely.
        }
      });
      this._installed = true;
    }

    setMetadata(track) {
      if (!this.supported || !track) return;
      if (typeof MediaMetadata === 'undefined') return;
      this.session.metadata = new MediaMetadata({
        title: track.title,
        artist: 'Local Track Collection',
        album: 'Media Session Demo',
      });
    }

    setState(paused) {
      if (!this.supported) return;
      this.session.playbackState = paused ? 'paused' : 'playing';
    }

    /*
     * Position state feeds lock-screen seek/scrub; guarded because older
     * engines do not implement setPositionState.
     */
    setPositionState(state) {
      if (!this.supported || typeof this.session.setPositionState !== 'function') return;
      if (!state.duration) return;
      try {
        this.session.setPositionState({
          duration: state.duration,
          playbackRate: 1,
          position: Math.min(state.currentTime, state.duration),
        });
      } catch (_err) {
        // Ignore invalid position states during track loading.
      }
    }
  }

  window.MediaSessionAdapter = MediaSessionAdapter;
})();
