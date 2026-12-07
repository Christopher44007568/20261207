import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { GestureEngine } from '../js/gestures/engine.js';
import { GestureKind, GestureState } from '../js/gestures/logic.js';

const require = createRequire('/tmp/uitest/node_modules/');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><body><div id="target"></div></body>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});

const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: window.navigator,
});

function pointerEvent(type, init = {}) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    pointerId: init.pointerId ?? 1,
    pointerType: init.pointerType ?? 'touch',
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  }, init);
  return event;
}

function makeEngine() {
  resetVisibility();
  const element = window.document.createElement('div');
  window.document.body.appendChild(element);
  const calls = [];
  const capture = { id: null };
  element.setPointerCapture = (id) => { capture.id = id; };
  element.hasPointerCapture = (id) => capture.id === id;
  element.releasePointerCapture = (id) => { if (capture.id === id) capture.id = null; };
  const engine = new GestureEngine(element, {
    onTap: () => calls.push(['tap']),
    onLongPress: () => calls.push(['longpress']),
    onDragStart: () => calls.push(['dragstart']),
    onDragEnd: () => calls.push(['dragend']),
    onSwipeEnd: (d) => calls.push(['swipeend', d.dx]),
    onGestureCancel: () => calls.push(['cancel']),
    onClickBlocked: () => calls.push(['clickblocked']),
  }, { longPressMs: 60 });

  return { element, engine, calls, capture };
}

function resetVisibility() {
  Object.defineProperty(window.document, 'visibilityState', { configurable: true, value: 'visible' });
}

test('tap fires and click is not suppressed', () => {
  const { element, engine, calls } = makeEngine();
  element.dispatchEvent(pointerEvent('pointerdown'));
  element.dispatchEvent(pointerEvent('pointerup'));
  assert.deepEqual(calls, [['tap']]);

  const click = new window.Event('click', { bubbles: true, cancelable: true });
  element.dispatchEvent(click);
  assert.equal(click.defaultPrevented, false);
  engine.destroy();
});

test('horizontal touch movement becomes swipe; click is blocked', () => {
  const { element, calls } = makeEngine();
  element.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
  element.dispatchEvent(pointerEvent('pointermove', { clientX: 40, clientY: 2 }));
  element.dispatchEvent(pointerEvent('pointerup', { clientX: 80, clientY: 2 }));
  assert.deepEqual(calls.find((c) => c[0] === 'swipeend'), ['swipeend', 80]);

  const click = new window.Event('click', { bubbles: true, cancelable: true });
  element.dispatchEvent(click);
  assert.equal(click.defaultPrevented, true);
  assert.ok(calls.some((c) => c[0] === 'clickblocked'));
});

test('long press timer fires then movement upgrades to drag', async () => {
  const { element, calls, engine } = makeEngine();
  element.dispatchEvent(pointerEvent('pointerdown'));
  await new Promise((resolve) => window.setTimeout(resolve, 90));
  assert.deepEqual(calls, [['longpress']]);
  assert.equal(engine.state, GestureState.LONG_PRESS);

  element.dispatchEvent(pointerEvent('pointermove', { clientX: 5, clientY: 30 }));
  assert.equal(engine.state, GestureState.DRAGGING);
  element.dispatchEvent(pointerEvent('pointerup', { clientX: 5, clientY: 40 }));
  assert.ok(calls.some((c) => c[0] === 'dragend'));
  engine.destroy();
});

test('pointercancel ends the gesture, releases capture and suppresses click', () => {
  const { element, engine, calls, capture } = makeEngine();
  element.dispatchEvent(pointerEvent('pointerdown'));
  assert.equal(capture.id, 1);
  element.dispatchEvent(pointerEvent('pointercancel'));
  assert.equal(engine.state, GestureState.IDLE);
  assert.equal(capture.id, null);
  assert.ok(calls.some((c) => c[0] === 'cancel'));

  const click = new window.Event('click', { bubbles: true, cancelable: true });
  element.dispatchEvent(click);
  assert.equal(click.defaultPrevented, true);
});

test('page hide cancels an active gesture and releases capture', () => {
  const { element, engine, capture } = makeEngine();
  element.dispatchEvent(pointerEvent('pointerdown'));
  assert.equal(capture.id, 1);

  resetVisibility();
  Object.defineProperty(window.document, 'visibilityState', { configurable: true, value: 'hidden' });
  window.document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(engine.state, GestureState.IDLE);
  assert.equal(capture.id, null);
  engine.destroy();
  resetVisibility();
});

test('mouse drag is recognized directly without a long press timer', () => {
  const { element, calls, engine } = makeEngine();
  element.dispatchEvent(pointerEvent('pointerdown', { pointerType: 'mouse' }));
  element.dispatchEvent(pointerEvent('pointermove', { pointerType: 'mouse', clientX: 30 }));
  assert.equal(engine.state, GestureState.DRAGGING);
  element.dispatchEvent(pointerEvent('pointerup', { pointerType: 'mouse', clientX: 30 }));
  assert.ok(calls.some((c) => c[0] === 'dragend'));
  assert.equal(calls.some((c) => c[0] === 'longpress'), false);
  engine.destroy();
});

test('keyboard trigger reaches the same long press delegate', () => {
  const { engine, calls } = makeEngine();
  engine.triggerLongPress();
  assert.deepEqual(calls, [['longpress']]);
  assert.equal(engine.kind, GestureKind.NONE);
  engine.destroy();
});
