/**
 * Adapter between the DOM-agnostic PhaseCoordinator and real elements.
 * It owns inline styles while a run is active and removes them on release,
 * so cancellation never leaves residual style or timer ownership behind.
 */
export class DomTarget {
  constructor(element, options = {}) {
    if (!element || typeof element.style !== 'object') {
      throw new TypeError('DomTarget requires a DOM element with a style map');
    }
    this.id = options.id ?? element.id;
    if (!this.id) throw new Error('DomTarget needs an id');
    this._element = element;
    this._styles = options.styles ?? {
      hidden: { opacity: '0', transform: 'translateY(12px)' },
      active: { opacity: '1', transform: 'none' },
    };
    this._ownedKeys = new Set();
    this._timers = new Set();
  }

  get states() {
    return { initial: 'hidden', active: 'active', final: 'hidden' };
  }

  applyVisual(descriptor) {
    const styleMap = this._styles[descriptor.visualState];
    if (!styleMap) return;
    const duration = descriptor.reducedMotion || descriptor.delayMs === 0
      ? 0
      : descriptor.delayMs;
    for (const [key, value] of Object.entries(styleMap)) {
      this._element.style[key] = value;
      this._ownedKeys.add(key);
    }
    if (duration > 0) {
      this._element.style.transitionDuration = `${duration}ms`;
      this._ownedKeys.add('transitionDuration');
      const timer = setTimeout(() => {
        this._timers.delete(timer);
      }, duration);
      this._timers.add(timer);
    } else {
      this._element.style.transitionDuration = '0ms';
      this._ownedKeys.add('transitionDuration');
    }
  }

  /** Clear every pending timer and every inline style this adapter set. */
  release() {
    for (const timer of this._timers) clearTimeout(timer);
    this._timers.clear();
    for (const key of this._ownedKeys) {
      this._element.style[key] = '';
    }
    this._ownedKeys.clear();
  }

  get ownedStyleCount() {
    return this._ownedKeys.size;
  }

  get activeTimerCount() {
    return this._timers.size;
  }
}

/** Minimal stand-in for a DOM element's inline style map, usable in tests. */
export function createFakeElement(id) {
  return { id, style: {} };
}
