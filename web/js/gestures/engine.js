import {
  Axis,
  GestureEvent,
  GestureKind,
  GestureState,
  dominantAxis,
  shouldSuppressClick,
  transition,
} from './logic.js';

export const DEFAULT_SLOP_PX = 10;
export const DEFAULT_LONGPRESS_MS = 500;

// GestureEngine maps raw pointer input to semantic gestures (tap, long press,
// drag, swipe) on top of the explicit state machine in logic.js. It owns
// pointer capture and guarantees that cancellation never leaks into a click.
export class GestureEngine {
  constructor(element, delegate = {}, options = {}) {
    this.element = element;
    this.delegate = delegate;
    this.slopPx = options.slopPx ?? DEFAULT_SLOP_PX;
    this.longPressMs = options.longPressMs ?? DEFAULT_LONGPRESS_MS;

    this.state = GestureState.IDLE;
    this.kind = GestureKind.NONE;
    this.pointerId = null;
    this.pointerType = 'touch';
    this.startX = 0;
    this.startY = 0;
    this.lastX = 0;
    this.lastY = 0;
    this.longPressTimer = 0;
    this.suppressNextClick = false;

    this.onPointerDown = this.onPointerDown.bind(this);
    this.onPointerMove = this.onPointerMove.bind(this);
    this.onPointerUp = this.onPointerUp.bind(this);
    this.onPointerCancel = this.onPointerCancel.bind(this);
    this.onClick = this.onClick.bind(this);
    this.onContextMenu = this.onContextMenu.bind(this);
    this.onVisibility = this.onVisibility.bind(this);

    element.addEventListener('pointerdown', this.onPointerDown);
    element.addEventListener('pointermove', this.onPointerMove);
    element.addEventListener('pointerup', this.onPointerUp);
    element.addEventListener('pointercancel', this.onPointerCancel);
    element.addEventListener('click', this.onClick, true);
    element.addEventListener('contextmenu', this.onContextMenu);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  emit(name, detail) {
    if (typeof this.delegate[name] === 'function') {
      this.delegate[name]({ ...detail, engine: this, kind: this.kind });
    }
  }

  advance(event, payload = {}) {
    const result = transition(this.state, event, payload);
    if (result.state !== this.state || result.kind !== this.kind) {
      this.state = result.state;
      this.kind = result.kind;
      this.emit('onStateChange', { state: this.state });
    }
    return result;
  }

  onPointerDown(event) {
    if (this.pointerId !== null) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    this.pointerId = event.pointerId;
    this.pointerType = event.pointerType;
    this.startX = this.lastX = event.clientX;
    this.startY = this.lastY = event.clientY;
    this.advance(GestureEvent.DOWN);

    this.element.setPointerCapture(event.pointerId);
    this.emit('onGestureStart', { x: this.startX, y: this.startY, pointerType: this.pointerType });

    if (event.pointerType === 'touch' || event.pointerType === 'pen') {
      this.longPressTimer = setTimeout(() => {
        if (this.pointerId === null) return;
        this.advance(GestureEvent.LONGPRESS_TIMER);
        if (this.state === GestureState.LONG_PRESS) {
          if (navigator.vibrate) navigator.vibrate(15);
          this.emit('onLongPress', { x: this.lastX, y: this.lastY });
        }
      }, this.longPressMs);
    }
  }

  onPointerMove(event) {
    if (event.pointerId !== this.pointerId) return;
    const { axis, dx, dy } = dominantAxis(
      event.clientX - this.startX,
      event.clientY - this.startY,
      this.slopPx,
    );
    if (axis === Axis.NONE) return;

    const moveX = event.clientX - this.lastX;
    const moveY = event.clientY - this.lastY;
    this.lastX = event.clientX;
    this.lastY = event.clientY;

    const before = this.state;
    this.advance(GestureEvent.MOVE, { axis, pointerType: this.pointerType });
    if (before === GestureState.PENDING || before === GestureState.LONG_PRESS) {
      this.clearLongPressTimer();
      if (this.state === GestureState.DRAGGING) {
        this.emit('onDragStart', { x: this.lastX, y: this.lastY, dx, dy });
      } else if (this.state === GestureState.SWIPING) {
        this.emit('onSwipeStart', { dx, dy });
      } else if (this.state === GestureState.SCROLLING) {
        this.emit('onScrollGesture', { dx, dy });
      }
    }

    if (this.state === GestureState.DRAGGING) {
      this.emit('onDragMove', { x: this.lastX, y: this.lastY, dx: moveX, dy: moveY });
    } else if (this.state === GestureState.SWIPING) {
      this.emit('onSwipeMove', { dx: moveX, dy: moveY });
    }
  }

  onPointerUp(event) {
    if (event.pointerId !== this.pointerId) return;
    this.clearLongPressTimer();
    const stateBeforeUp = this.state;
    const result = this.advance(GestureEvent.UP);
    this.suppressNextClick = shouldSuppressClick(stateBeforeUp);

    if (result.kind === GestureKind.TAP) {
      this.emit('onTap', { x: event.clientX, y: event.clientY });
    } else if (result.kind === GestureKind.LONG_PRESS) {
      this.emit('onLongPressEnd', { x: event.clientX, y: event.clientY });
    } else if (result.kind === GestureKind.DRAG) {
      this.emit('onDragEnd', { x: event.clientX, y: event.clientY });
    } else if (result.kind === GestureKind.SWIPE) {
      this.emit('onSwipeEnd', {
        dx: event.clientX - this.startX,
        dy: event.clientY - this.startY,
      });
    } else if (result.kind === GestureKind.SCROLL) {
      this.emit('onScrollGestureEnd', {});
    }
    this.finish(event.pointerId);
  }

  onPointerCancel(event) {
    if (event.pointerId !== this.pointerId) return;
    this.cancel();
  }

  onVisibility() {
    if (document.visibilityState === 'hidden' && this.pointerId !== null) {
      this.cancel();
    }
  }

  cancel() {
    this.clearLongPressTimer();
    const wasActive = this.pointerId !== null;
    this.advance(GestureEvent.CANCEL);
    if (wasActive) {
      this.suppressNextClick = true;
      this.emit('onGestureCancel', { state: this.state });
      this.finish(this.pointerId);
    }
  }

  finish(pointerId) {
    if (pointerId !== null && this.element.hasPointerCapture(pointerId)) {
      this.element.releasePointerCapture(pointerId);
    }
    this.pointerId = null;
    this.state = GestureState.IDLE;
    this.kind = GestureKind.NONE;
  }

  onClick(event) {
    if (this.suppressNextClick) {
      event.preventDefault();
      event.stopPropagation();
      this.emit('onClickBlocked', {});
      this.suppressNextClick = false;
    }
  }

  onContextMenu(event) {
    // Touch long press already provides the context action; suppress the
    // emulated context menu so it does not double-fire. Mouse keeps it.
    if (this.pointerType === 'touch' && this.pointerId !== null) {
      event.preventDefault();
    }
  }

  clearLongPressTimer() {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = 0;
    }
  }

  // Keyboard alternative entry points. The UI binds keys to these so keyboard
  // users reach every touch action without pointer input.
  triggerTap() {
    this.emit('onTap', { x: 0, y: 0, keyboard: true });
  }

  triggerLongPress() {
    this.emit('onLongPress', { x: 0, y: 0, keyboard: true });
  }

  destroy() {
    this.clearLongPressTimer();
    const element = this.element;
    element.removeEventListener('pointerdown', this.onPointerDown);
    element.removeEventListener('pointermove', this.onPointerMove);
    element.removeEventListener('pointerup', this.onPointerUp);
    element.removeEventListener('pointercancel', this.onPointerCancel);
    element.removeEventListener('click', this.onClick, true);
    element.removeEventListener('contextmenu', this.onContextMenu);
    document.removeEventListener('visibilitychange', this.onVisibility);
  }
}
