// DOM-free gesture primitives. Keeping these pure makes the ownership rules
// unit-testable in Node and keeps the engine thin.

export const GestureState = Object.freeze({
  IDLE: 'idle',
  PENDING: 'pending',
  LONG_PRESS: 'longpress',
  DRAGGING: 'dragging',
  SCROLLING: 'scrolling',
  SWIPING: 'swiping',
  ENDED: 'ended',
  CANCELLED: 'cancelled',
});

export const GestureKind = Object.freeze({
  NONE: 'none',
  TAP: 'tap',
  LONG_PRESS: 'longpress',
  DRAG: 'drag',
  SWIPE: 'swipe',
  SCROLL: 'scroll',
});

export const Axis = Object.freeze({
  NONE: 'none',
  HORIZONTAL: 'horizontal',
  VERTICAL: 'vertical',
});

export const GestureEvent = Object.freeze({
  DOWN: 'down',
  MOVE: 'move',
  LONGPRESS_TIMER: 'longpress-timer',
  UP: 'up',
  CANCEL: 'cancel',
  HIDE: 'hide',
});

export function dominantAxis(dx, dy, slop) {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (Math.max(absX, absY) < slop) {
    return { axis: Axis.NONE, dx, dy };
  }
  return { axis: absX > absY ? Axis.HORIZONTAL : Axis.VERTICAL, dx, dy };
}

// Pure edge calculation; the controller feeds in measured DOM values.
export function edgeFlags(scrollTop, scrollHeight, clientHeight) {
  const max = Math.max(0, scrollHeight - clientHeight);
  return {
    max,
    atTop: scrollTop <= 0,
    atBottom: scrollTop >= max - 1,
  };
}

// Nested scroll arbitration. `chain` is ordered innermost -> outermost.
// The child keeps the gesture until it reaches the edge in the movement
// direction; only then may a parent take over. When every scroller is at the
// edge the outermost one retains ownership so the gesture stays well-defined.
export function negotiateScroll(chain, dy) {
  if (!chain.length) return null;
  const goingDown = dy > 0;
  for (const node of chain) {
    const atEdge = goingDown ? node.atBottom : node.atTop;
    if (!atEdge) return node.id;
  }
  return chain[chain.length - 1].id;
}

// Explicit gesture state machine. Every cancellation routes through CANCELLED
// so callers can uniformly suppress side effects such as clicks.
export function transition(state, event, payload = {}) {
  const { axis = Axis.NONE, pointerType = 'touch' } = payload;
  switch (event) {
    case GestureEvent.DOWN:
      if (state === GestureState.IDLE || state === GestureState.ENDED || state === GestureState.CANCELLED) {
        return { state: GestureState.PENDING, kind: GestureKind.NONE };
      }
      break;
    case GestureEvent.MOVE:
      if (state === GestureState.PENDING) {
        if (pointerType === 'mouse') {
          if (axis !== Axis.NONE) return { state: GestureState.DRAGGING, kind: GestureKind.DRAG };
        } else if (axis === Axis.VERTICAL) {
          return { state: GestureState.SCROLLING, kind: GestureKind.SCROLL };
        } else if (axis === Axis.HORIZONTAL) {
          return { state: GestureState.SWIPING, kind: GestureKind.SWIPE };
        }
      }
      if (state === GestureState.LONG_PRESS && axis !== Axis.NONE) {
        return { state: GestureState.DRAGGING, kind: GestureKind.DRAG };
      }
      break;
    case GestureEvent.LONGPRESS_TIMER:
      if (state === GestureState.PENDING) {
        return { state: GestureState.LONG_PRESS, kind: GestureKind.LONG_PRESS };
      }
      break;
    case GestureEvent.UP: {
      const terminal = {
        [GestureState.PENDING]: GestureKind.TAP,
        [GestureState.LONG_PRESS]: GestureKind.LONG_PRESS,
        [GestureState.DRAGGING]: GestureKind.DRAG,
        [GestureState.SWIPING]: GestureKind.SWIPE,
        [GestureState.SCROLLING]: GestureKind.SCROLL,
      };
      const kind = terminal[state];
      if (kind) return { state: GestureState.ENDED, kind };
      break;
    }
    case GestureEvent.CANCEL:
    case GestureEvent.HIDE:
      if (state !== GestureState.IDLE && state !== GestureState.ENDED && state !== GestureState.CANCELLED) {
        return { state: GestureState.CANCELLED, kind: GestureKind.NONE };
      }
      break;
  }
  return { state, kind: GestureKind.NONE };
}

// Any non-tap terminal path must swallow the compatibility click that browsers
// fire after pointerup, including the cancelled-gesture path.
export function shouldSuppressClick(state) {
  return state === GestureState.CANCELLED
    || state === GestureState.DRAGGING
    || state === GestureState.SCROLLING
    || state === GestureState.SWIPING
    || state === GestureState.LONG_PRESS;
}

let sessionSequence = 0;

export function createSession(owner) {
  sessionSequence += 1;
  return {
    id: `s${sessionSequence}-${Date.now().toString(36)}`,
    owner,
    createdAt: Date.now(),
    active: true,
  };
}

// Late results are applied only when the session is still the active one and
// the echoed owner matches the original gesture owner.
export function verifyOwnership(session, responseOwner, activeSessionId) {
  if (!session || !session.active) return false;
  if (session.id !== activeSessionId) return false;
  return session.owner === responseOwner;
}

export function reorderList(items, fromIndex, toIndex) {
  if (fromIndex < 0 || fromIndex >= items.length || toIndex < 0 || toIndex >= items.length) {
    return items.slice();
  }
  const next = items.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

// The feed never mistakes a failure for "no rows": loading, error, empty and
// ready are four distinct rendered states.
export function feedViewStatus({ loading, error, items }) {
  if (loading) return 'loading';
  if (error) return 'error';
  if (!items || items.length === 0) return 'empty';
  return 'ready';
}
