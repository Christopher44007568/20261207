/*
 * Single-audio player. All actions from every surface (page, headset/lock
 * screen via Media Session, mini window) pass through arbiter.decide(), so
 * one track version and one de-dup decision govern everything.
 */
(function () {
  'use strict';

  const PROGRESS_PREFIX = 'mt.progress.';

  class Player {
    constructor({ audio, arbiter, storage }) {
      this.audio = audio;
      this.arbiter = arbiter;
      this.storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
      this.tracks = [];
      this.currentIndex = -1;
      this.pendingSeek = null;
      this._onState = () => {};
      this._bindAudioEvents();
    }

    onState(fn) {
      this._onState = fn;
    }

    setTracks(tracks) {
      this.tracks = tracks.slice();
    }

    _saveProgress() {
      if (!this.storage || this.currentIndex < 0) return;
      const track = this.tracks[this.currentIndex];
      this.storage.setItem(PROGRESS_PREFIX + track.id, String(this.audio.currentTime));
    }

    _restoreProgress(trackId) {
      if (!this.storage) return 0;
      const raw = this.storage.getItem(PROGRESS_PREFIX + trackId);
      const seconds = Number.parseFloat(raw);
      return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    }

    _bindAudioEvents() {
      const audio = this.audio;
      audio.addEventListener('pause', () => {
        this._saveProgress();
        this._onState(this.snapshot());
      });
      audio.addEventListener('play', () => this._onState(this.snapshot()));
      audio.addEventListener('timeupdate', () => this._onState(this.snapshot()));
      audio.addEventListener('loadedmetadata', () => {
        if (this.pendingSeek !== null) {
          audio.currentTime = this.pendingSeek;
          this.pendingSeek = null;
        }
        this._onState(this.snapshot());
      });
      audio.addEventListener('ended', () => this.next('page'));
    }

    /*
     * Load a track by index. Bumps the arbiter version first, so every
     * command issued by the previous session becomes stale immediately.
     */
    async loadTrack(index, { autoplay = false, source = 'page' } = {}) {
      if (index < 0 || index >= this.tracks.length) return;
      this._saveProgress();
      this.currentIndex = index;
      const track = this.tracks[index];
      this.arbiter.switchTrack(track.id);

      this.pendingSeek = this._restoreProgress(track.id);
      this.audio.src = track.url;
      this.audio.load();
      this._onState(this.snapshot());
      if (autoplay) await this.dispatch('play', source);
    }

    async dispatch(command, source, detail) {
      const rec = this.arbiter.decide({ command, source });
      this.arbiter.submit(rec).catch((err) => this.arbiter.emit('error', err));
      if (rec.verdict === MediaArbiter.REJECTED) {
        this._onState(this.snapshot());
        return rec;
      }
      this._lastSource = source;
      await this._execute(command, detail || {});
      this._onState(this.snapshot());
      return rec;
    }

    async _execute(command, detail) {
      const audio = this.audio;
      switch (command) {
        case 'play':
          // Single audio element + arbiter de-dup: even overlapping calls
          // resolve onto the same element and cannot start a second track.
          if (audio.paused) await audio.play();
          break;
        case 'pause':
          audio.pause(); // currentTime is untouched, so resume keeps progress
          break;
        case 'previoustrack':
          await this._step(-1, this._lastSource);
          break;
        case 'nexttrack':
          await this._step(1, this._lastSource);
          break;
        case 'seekto': {
          const seconds = Number(detail.seekTime);
          if (Number.isFinite(seconds)) {
            const target = Math.max(0, Math.min(seconds, audio.duration || seconds));
            if (audio.readyState >= 1) audio.currentTime = target;
            else this.pendingSeek = target;
            this._saveProgress();
          }
          break;
        }
        default:
          break;
      }
    }

    async _step(delta, source) {
      if (!this.tracks.length) return;
      const next = (this.currentIndex + delta + this.tracks.length) % this.tracks.length;
      await this.loadTrack(next, { autoplay: true, source: source || 'page' });
    }

    play(source) {
      return this.dispatch('play', source || 'page');
    }

    pause(source) {
      return this.dispatch('pause', source || 'page');
    }

    previous(source) {
      return this.dispatch('previoustrack', source || 'page');
    }

    next(source) {
      return this.dispatch('nexttrack', source || 'page');
    }

    seek(seconds, source) {
      return this.dispatch('seekto', source || 'page', { seekTime: seconds });
    }

    snapshot() {
      const track = this.tracks[this.currentIndex] || null;
      return {
        track,
        trackVersion: this.arbiter.currentVersion(),
        paused: this.audio.paused,
        currentTime: this.audio.currentTime || 0,
        duration: Number.isFinite(this.audio.duration) ? this.audio.duration : 0,
      };
    }
  }

  window.MediaPlayer = Player;
})();
