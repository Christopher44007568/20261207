import { edgeFlags, negotiateScroll } from './logic.js';

let scrollerSequence = 0;

// NestedScroller owns pointer gestures for one scrollable region. A chain of
// nested scrollers negotiates ownership: the innermost region keeps the
// gesture until it reaches the edge in the gesture direction, then the next
// parent may take over.
export class NestedScroller {
  constructor(element, { parent = null, onOwnerChange = null } = {}) {
    scrollerSequence += 1;
    this.id = `scroller-${scrollerSequence}`;
    this.element = element;
    this.parent = parent;
    this.children = [];
    this.onOwnerChange = onOwnerChange;
    this.pointerId = null;
    this.ownerId = null;
    this.gestureRoot = null;
    this.suppressClick = false;
    this.lastY = 0;
    this.activePointerType = 'touch';

    this.handlePointerDown = this.handlePointerDown.bind(this);
    this.handlePointerMove = this.handlePointerMove.bind(this);
    this.handlePointerUp = this.handlePointerUp.bind(this);
    this.handlePointerCancel = this.handlePointerCancel.bind(this);
    this.handleClick = this.handleClick.bind(this);
    this.handleVisibility = this.handleVisibility.bind(this);
    this.handleKeydown = this.handleKeydown.bind(this);

    // pointerdown stays on the element; move/up/cancel are document-level so
    // that an ancestor scroller still receives events after a descendant
    // takes pointer capture and the gesture negotiates up to the parent.
    element.addEventListener('pointerdown', this.handlePointerDown);
    document.addEventListener('pointermove', this.handlePointerMove);
    document.addEventListener('pointerup', this.handlePointerUp);
    document.addEventListener('pointercancel', this.handlePointerCancel);
    element.addEventListener('click', this.handleClick, true);
    element.addEventListener('keydown', this.handleKeydown);
    document.addEventListener('visibilitychange', this.handleVisibility);

    if (parent) parent.children.push(this);
  }

  chain() {
    const nodes = [];
    for (let node = this; node !== null; node = node.parent) {
      nodes.push(node.snapshot());
    }
    return nodes;
  }

  snapshot() {
    const edges = edgeFlags(this.element.scrollTop, this.element.scrollHeight, this.element.clientHeight);
    return { id: this.id, ...edges };
  }

  handlePointerDown(event) {
    // Nested scrollers live in the same event path; each one only claims a
    // gesture that started on itself or its non-scroller descendants.
    if (!this.element.contains(event.target) || this.isInDescendant(event.target)) return;
    if (this.pointerId !== null || (event.pointerType === 'mouse' && event.button !== 0)) return;
    this.pointerId = event.pointerId;
    this.activePointerType = event.pointerType;
    this.lastY = event.clientY;
    this.ownerId = this.id;
    this.gestureRoot = this;
    this.suppressClick = false;
    this.element.setPointerCapture(event.pointerId);
    this.announce();
  }

  handlePointerMove(event) {
    if (event.pointerId !== this.pointerId) return;
    // Only the scroller that claimed the pointer drives the gesture; it
    // routes deltas to whichever region currently owns the scroll.
    if (this.gestureRoot !== this) return;
    const dy = this.lastY - event.clientY;
    this.lastY = event.clientY;
    if (dy === 0) return;

    const nextOwner = negotiateScroll(this.chain(), dy);
    if (nextOwner !== this.ownerId) {
      this.ownerId = nextOwner;
      this.announce();
    }
    this.suppressClick = true;
    this.activeScroller().applyDelta(dy);
  }

  applyDelta(dy) {
    this.element.scrollTop += dy;
  }

  activeScroller() {
    for (let node = this; node !== null; node = node.parent) {
      if (node.id === this.ownerId) return node;
    }
    return this;
  }

  handlePointerUp(event) {
    if (event.pointerId !== this.pointerId) return;
    if (this.gestureRoot !== this) return;
    this.release(event.pointerId);
  }

  handlePointerCancel(event) {
    if (event.pointerId !== this.pointerId) return;
    if (this.gestureRoot !== this) return;
    this.suppressClick = true;
    this.release(event.pointerId);
  }

  handleVisibility() {
    if (document.visibilityState === 'hidden' && this.pointerId !== null) {
      this.suppressClick = true;
      this.release(this.pointerId);
    }
  }

  handleClick(event) {
    if (this.suppressClick) {
      event.preventDefault();
      event.stopPropagation();
      this.suppressClick = false;
    }
  }

  // A parent ignores gestures that started inside a descendant scroller; the
  // innermost region keeps ownership until it reaches an edge and negotiates
  // handoff through the shared chain.
  isInDescendant(target) {
    return this.children.some((child) => child.element.contains(target));
  }

  release(pointerId) {
    for (let node = this; node !== null; node = node.parent) {
      if (node.element.hasPointerCapture(pointerId)) {
        node.element.releasePointerCapture(pointerId);
      }
    }
    this.pointerId = null;
    this.ownerId = null;
    this.gestureRoot = null;
    this.announce();
  }

  announce() {
    if (this.onOwnerChange) this.onOwnerChange(this.ownerId, this.chain());
  }

  // Keyboard alternative: arrow keys / PageUp / PageDown scroll the region.
  handleKeydown(event) {
    const step = this.element.clientHeight * 0.8;
    const keys = {
      ArrowUp: -40, ArrowDown: 40,
      PageUp: -step, PageDown: step,
      Home: -this.element.scrollTop,
      End: this.element.scrollHeight,
    };
    const delta = keys[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    this.element.scrollTop += delta;
  }

  destroy() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this);
    }
    const element = this.element;
    element.removeEventListener('pointerdown', this.handlePointerDown);
    document.removeEventListener('pointermove', this.handlePointerMove);
    document.removeEventListener('pointerup', this.handlePointerUp);
    document.removeEventListener('pointercancel', this.handlePointerCancel);
    element.removeEventListener('click', this.handleClick, true);
    element.removeEventListener('keydown', this.handleKeydown);
    document.removeEventListener('visibilitychange', this.handleVisibility);
  }
}
