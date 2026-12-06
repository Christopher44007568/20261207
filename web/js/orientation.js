// Orientation manager: detects device orientation, suppresses interaction
// while a rotation is settling, drives manual rotation buttons when the
// orientation lock API is missing or locked, and re-measures the operable
// area after every settled change.

export const PORTRAIT = 'portrait';
export const LANDSCAPE = 'landscape';

const SETTLE_MS = 260;

function defaultEnv() {
  return {
    media: (q) => window.matchMedia(q),
    screen: typeof screen !== 'undefined' ? screen : undefined,
    setTimeout: (...a) => setTimeout(...a),
    clearTimeout: (...a) => clearTimeout(...a),
    now: () => Date.now(),
  };
}

export class OrientationManager extends EventTarget {
  constructor(env) {
    super();
    this.env = env || defaultEnv();
    this.deviceOrientation = this._readDevice();
    this.override = null;
    this.rotating = false;
    this.lockSupported = Boolean(this.env.screen?.orientation?.lock);
    this.locked = false;
    this.metrics = null;
    this._settleTimer = null;
    this._listeners = [];
  }

  start(measure) {
    this.measure = measure || (() => null);
    const portraitMq = this.env.media('(orientation: portrait)');
    this._portraitMq = portraitMq;
    const onChange = () => this._handleDeviceChange();
    if (portraitMq.addEventListener) {
      portraitMq.addEventListener('change', onChange);
    } else if (portraitMq.addListener) {
      portraitMq.addListener(onChange);
    }
    this._listeners.push(() => {
      if (portraitMq.removeEventListener) portraitMq.removeEventListener('change', onChange);
      else if (portraitMq.removeListener) portraitMq.removeListener(onChange);
    });

    const so = this.env.screen?.orientation;
    if (so?.addEventListener) {
      const onLock = () => {
        this.locked = Boolean(so.lock && so.type);
        this.emit('lockchange', { locked: this.locked, type: so.type });
      };
      so.addEventListener('change', onLock);
      this._listeners.push(() => so.removeEventListener('change', onLock));
    }
    this.metrics = this.measure();
  }

  destroy() {
    if (this._settleTimer) this.env.clearTimeout(this._settleTimer);
    this._listeners.forEach((off) => off());
    this._listeners = [];
  }

  // Orientation currently driving the layout: manual override wins while a
  // locked/unsupported device cannot physically rotate.
  get orientation() {
    return this.override || this.deviceOrientation;
  }

  get isRotating() {
    return this.rotating;
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  _readDevice() {
    const mq = this.env.media('(orientation: portrait)');
    if (mq && typeof mq.matches === 'boolean') {
      return mq.matches ? PORTRAIT : LANDSCAPE;
    }
    return PORTRAIT;
  }

  _handleDeviceChange() {
    const next = this._readDevice();
    if (next === this.deviceOrientation && !this.rotating) return;
    this.deviceOrientation = next;
    this._beginRotation();
  }

  _beginRotation() {
    this.rotating = true;
    this.emit('rotationstart', { orientation: this.orientation });
    if (this._settleTimer) this.env.clearTimeout(this._settleTimer);
    this._settleTimer = this.env.setTimeout(() => this._settle(), SETTLE_MS);
  }

  _settle() {
    this._settleTimer = null;
    this.rotating = false;
    this.metrics = this.measure();
    this.emit('rotationend', {
      orientation: this.orientation,
      deviceOrientation: this.deviceOrientation,
      override: this.override,
      metrics: this.metrics,
      at: this.env.now(),
    });
  }

  // Called by the manual portrait/landscape buttons.
  async requestOrientation(wanted) {
    if (wanted !== PORTRAIT && wanted !== LANDSCAPE) {
      throw new Error(`unknown orientation ${wanted}`);
    }
    if (this.rotating) {
      return { ok: false, reason: 'rotation-in-progress' };
    }
    this._beginRotation();
    let native = false;
    let error = null;
    if (this.lockSupported && !this.locked) {
      try {
        await this.env.screen.orientation.lock(
          wanted === LANDSCAPE ? 'landscape' : 'portrait',
        );
        native = true;
        // The lock request commits the device orientation; mirror it now so
        // layout does not wait for a media-query event that may be delayed.
        this.deviceOrientation = wanted;
      } catch (err) {
        error = err;
      }
    }
    if (!native) {
      // Locked device or unsupported API: the button is the alternative
      // input and flips layout orientation manually.
      this.override = wanted;
      this.locked = true;
    }
    if (this._settleTimer) this.env.clearTimeout(this._settleTimer);
    this._settleTimer = this.env.setTimeout(() => this._settle(), SETTLE_MS);
    return {
      ok: true,
      native,
      fallback: !native,
      reason: error ? error.name || String(error) : null,
    };
  }

  followDevice() {
    if (this.override !== null) this.override = null;
    this.locked = false;
    // Release any native lock, then re-read the physical device once the
    // manual override is released.
    const so = this.env.screen?.orientation;
    if (so?.unlock) {
      try {
        so.unlock();
      } catch {
        // Unlock is best-effort; the next media-query event will reconcile.
      }
    }
    this.deviceOrientation = this._readDevice();
    this._beginRotation();
  }

  // True while inputs must be swallowed so a rotation cannot register as a
  // tap/click on whatever control ends up under the finger.
  shouldBlockInteraction() {
    return this.rotating;
  }
}
