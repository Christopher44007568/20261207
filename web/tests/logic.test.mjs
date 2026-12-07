import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Axis,
  GestureEvent,
  GestureKind,
  GestureState,
  createSession,
  dominantAxis,
  edgeFlags,
  feedViewStatus,
  negotiateScroll,
  reorderList,
  shouldSuppressClick,
  transition,
  verifyOwnership,
} from '../js/gestures/logic.js';

test('dominant axis respects slop', () => {
  assert.equal(dominantAxis(2, 1, 8).axis, Axis.NONE);
  assert.equal(dominantAxis(20, 5, 8).axis, Axis.HORIZONTAL);
  assert.equal(dominantAxis(5, 20, 8).axis, Axis.VERTICAL);
});

test('edge flags compute top and bottom', () => {
  assert.deepEqual(edgeFlags(0, 1000, 400), { max: 600, atTop: true, atBottom: false });
  assert.deepEqual(edgeFlags(600, 1000, 400), { max: 600, atTop: false, atBottom: true });
});

test('nested scroll stays with child until its edge is reached', () => {
  const chain = [
    { id: 'child', atTop: false, atBottom: false },
    { id: 'parent', atTop: false, atBottom: false },
  ];
  assert.equal(negotiateScroll(chain, 10), 'child');

  chain[0].atBottom = true;
  assert.equal(negotiateScroll(chain, 10), 'parent');

  chain[1].atBottom = true;
  assert.equal(negotiateScroll(chain, 10), 'parent');

  chain[0].atBottom = false;
  assert.equal(negotiateScroll(chain, -10), 'child');
});

test('child keeps overscroll going upward while parent has room', () => {
  const chain = [
    { id: 'child', atTop: true, atBottom: false },
    { id: 'parent', atTop: false, atBottom: false },
  ];
  assert.equal(negotiateScroll(chain, -5), 'parent');
});

test('touch gesture state machine recognizes tap, long press, swipe and drag', () => {
  let r = transition(GestureState.IDLE, GestureEvent.DOWN);
  assert.equal(r.state, GestureState.PENDING);

  r = transition(r.state, GestureEvent.UP);
  assert.deepEqual(r, { state: GestureState.ENDED, kind: GestureKind.TAP });

  r = transition(GestureState.IDLE, GestureEvent.DOWN);
  r = transition(r.state, GestureEvent.LONGPRESS_TIMER);
  assert.equal(r.state, GestureState.LONG_PRESS);
  r = transition(r.state, GestureEvent.UP);
  assert.equal(r.kind, GestureKind.LONG_PRESS);

  r = transition(GestureState.IDLE, GestureEvent.DOWN);
  r = transition(r.state, GestureEvent.MOVE, { axis: Axis.HORIZONTAL });
  assert.equal(r.state, GestureState.SWIPING);

  r = transition(GestureState.IDLE, GestureEvent.DOWN);
  r = transition(r.state, GestureEvent.LONGPRESS_TIMER);
  r = transition(r.state, GestureEvent.MOVE, { axis: Axis.VERTICAL });
  assert.deepEqual(r, { state: GestureState.DRAGGING, kind: GestureKind.DRAG });
});

test('mouse movement becomes drag directly from pending', () => {
  let r = transition(GestureState.IDLE, GestureEvent.DOWN);
  r = transition(r.state, GestureEvent.MOVE, { axis: Axis.HORIZONTAL, pointerType: 'mouse' });
  assert.equal(r.state, GestureState.DRAGGING);
});

test('cancel and page hide end the gesture without a kind', () => {
  for (const event of [GestureEvent.CANCEL, GestureEvent.HIDE]) {
    let r = transition(GestureState.IDLE, GestureEvent.DOWN);
    r = transition(r.state, event);
    assert.equal(r.state, GestureState.CANCELLED);
    assert.equal(r.kind, GestureKind.NONE);
  }
});

test('cancelled and active gestures suppress the compatibility click', () => {
  assert.equal(shouldSuppressClick(GestureState.CANCELLED), true);
  assert.equal(shouldSuppressClick(GestureState.DRAGGING), true);
  assert.equal(shouldSuppressClick(GestureState.LONG_PRESS), true);
  assert.equal(shouldSuppressClick(GestureState.ENDED), false);
  assert.equal(shouldSuppressClick(GestureState.IDLE), false);
});

test('late result applies only for the active session and matching owner', () => {
  const session = createSession('child');
  assert.equal(verifyOwnership(session, 'child', session.id), true);
  assert.equal(verifyOwnership(session, 'parent', session.id), false);

  const newer = createSession('child');
  assert.equal(verifyOwnership(session, 'child', newer.id), false);

  session.active = false;
  assert.equal(verifyOwnership(session, 'child', session.id), false);
});

test('reorder moves an item and leaves input untouched', () => {
  const items = [1, 2, 3, 4];
  assert.deepEqual(reorderList(items, 0, 2), [2, 3, 1, 4]);
  assert.deepEqual(items, [1, 2, 3, 4]);
  assert.deepEqual(reorderList(items, 3, 1), [1, 4, 2, 3]);
});

test('feed status distinguishes error from empty list', () => {
  assert.equal(feedViewStatus({ loading: true, error: null, items: [] }), 'loading');
  assert.equal(feedViewStatus({ loading: false, error: new Error('x'), items: [] }), 'error');
  assert.equal(feedViewStatus({ loading: false, error: null, items: [] }), 'empty');
  assert.equal(feedViewStatus({ loading: false, error: null, items: [1] }), 'ready');
});
