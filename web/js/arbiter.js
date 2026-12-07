/*
 * Media-session command arbiter (pure logic, no DOM dependency).
 *
 * Every command coming from page buttons, headset/lock-screen media keys or
 * the mini window flows through the same arbiter. The arbiter owns:
 *   - the current track version, so stale sessions lose every race;
 *   - an in-flight/played command de-dup map, so repeated "play" starts once;
 *   - the canonical arbitration log shared by display, persistence and
 *     execution (all three always describe the same records).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MediaArbiter = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ACCEPTED = 'accepted';
  const REJECTED = 'rejected';
  const PLAY_COMMANDS = new Set(['play']);

  function defaultClock() {
    return new Date().toISOString();
  }

  function defaultId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return crypto.randomUUID();
    }
    return 'cmd-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 10);
  }

  class MediaArbiter {
    constructor(options) {
      const opts = options || {};
      this._now = opts.now || defaultClock;
      this._id = opts.id || defaultId;
      this._save = opts.save || (() => {});
      this._listeners = new Map();

      this.trackVersion = 0;
      this.trackId = null;
      this.records = [];
      this._dedup = new Map();
      this._latestServerVersion = 0;
      this._submitted = new Set();
    }

    on(event, fn) {
      if (!this._listeners.has(event)) this._listeners.set(event, new Set());
      this._listeners.get(event).add(fn);
      return () => this._listeners.get(event).delete(fn);
    }

    emit(event, payload) {
      const fns = this._listeners.get(event);
      if (fns) fns.forEach((fn) => fn(payload));
    }

    /*
     * Switching to a track bumps the version. Every command tagged with an
     * older version is rejected immediately afterwards, so an old session's
     * delayed play/pause/seek can never touch the new track.
     */
    switchTrack(trackId) {
      this.trackVersion += 1;
      this.trackId = trackId;
      this._dedup.clear();
      this.emit('trackchange', {
        trackId,
        trackVersion: this.trackVersion,
      });
      return this.trackVersion;
    }

    currentVersion() {
      return this.trackVersion;
    }

    _findDedup(key) {
      return this._dedup.get(key) || null;
    }

    /*
     * Decide a command without executing it. Returns the canonical record.
     */
    decide(input) {
      const command = String(input.command || '').toLowerCase();
      const source = String(input.source || 'page');
      const version = Number.isInteger(input.trackVersion)
        ? input.trackVersion
        : this.trackVersion;
      const clientTime = this._now();

      if (version < this.trackVersion) {
        return this._record({
          command, source, version, clientTime,
          verdict: REJECTED,
          reason: 'stale-track-version',
          dedupKey: '',
        });
      }

      // Repeated play for the same track/version collapses onto the original
      // accepted record, so two play commands can never start two tracks.
      if (PLAY_COMMANDS.has(command)) {
        const key = 'v' + this.trackVersion + ':play';
        const existing = this._findDedup(key);
        if (existing) {
          this.emit('deduplicated', existing);
          return existing;
        }
        const rec = this._record({
          command, source, version: this.trackVersion, clientTime,
          verdict: ACCEPTED, reason: '', dedupKey: key,
        });
        this._dedup.set(key, rec);
        return rec;
      }

      return this._record({
        command, source, version, clientTime,
        verdict: ACCEPTED, reason: '', dedupKey: '',
      });
    }

    _record(parts) {
      const rec = {
        id: this._id(),
        trackId: this.trackId,
        trackVersion: parts.version,
        command: parts.command,
        source: parts.source,
        verdict: parts.verdict,
        reason: parts.reason,
        clientTime: parts.clientTime,
        dedupKey: parts.dedupKey,
      };
      this.records.push(rec);
      this._persist(rec);
      this.emit('record', rec);
      return rec;
    }

    _persist(rec) {
      try {
        this._save(rec, this);
      } catch (err) {
        this.emit('error', err);
      }
    }
  }

  MediaArbiter.ACCEPTED = ACCEPTED;
  MediaArbiter.REJECTED = REJECTED;
  return MediaArbiter;
});
