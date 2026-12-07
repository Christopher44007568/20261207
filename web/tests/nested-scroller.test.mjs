import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire('/tmp/uitest/node_modules/');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><body><div id="outer"><div id="inner"></div></div></body>', {
  url: 'http://localhost/',
});
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: window.navigator });

const { NestedScroller } = await import('../js/gestures/nested-scroller.js');

function pointerEvent(type, init = {}) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    pointerId: init.pointerId ?? 7,
    pointerType: init.pointerType ?? 'touch',
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  }, init);
  return event;
}

function mount() {
  const outerEl = window.document.createElement('div');
  const innerEl = window.document.createElement('div');
  outerEl.appendChild(innerEl);
  window.document.body.appendChild(outerEl);
  const geometry = (el, top, height, client) => {
    el.scrollTop = top;
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: height });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: client });
  };
  geometry(innerEl, 0, 1000, 400);
  geometry(outerEl, 0, 1200, 500);

  for (const el of [innerEl, outerEl]) {
    const held = new Set();
    el.setPointerCapture = (id) => held.add(id);
    el.hasPointerCapture = (id) => held.has(id);
    el.releasePointerCapture = (id) => held.delete(id);
  }

  const inner = new NestedScroller(innerEl);
  const outer = new NestedScroller(outerEl);
  inner.parent = outer;
  outer.parent = null;
  outer.children = [inner];
  const chain = () => [inner.snapshot(), outer.snapshot()];
  inner.chain = chain;
  outer.chain = chain;
  return { inner, outer, innerEl, outerEl };
}

test('child owns vertical movement until it reaches the bottom edge', () => {
  const { inner, outer, innerEl, outerEl } = mount();
  const owners = [];
  inner.onOwnerChange = (id) => owners.push(id);
  outer.onOwnerChange = (id) => owners.push(id);

  innerEl.dispatchEvent(pointerEvent('pointerdown'));
  innerEl.dispatchEvent(pointerEvent('pointermove', { clientY: -50 }));
  assert.equal(inner.ownerId, inner.id);
  assert.equal(innerEl.scrollTop, 50);
  assert.ok(outerEl.scrollTop === 0 || Number.isNaN(outerEl.scrollTop));

  // Drive the child to its bottom edge.
  innerEl.scrollTop = 600;
  innerEl.dispatchEvent(pointerEvent('pointermove', { clientY: -120 }));
  assert.equal(inner.ownerId, outer.id);
  assert.ok(outerEl.scrollTop > 0);
  assert.ok(owners.includes(outer.id));
});

test('after handoff the parent keeps receiving captured pointer moves', () => {
  const { inner, outer, innerEl, outerEl } = mount();
  innerEl.dispatchEvent(pointerEvent('pointerdown'));
  assert.equal(inner.pointerId, 7);

  // Reach the child's bottom edge, then keep moving. Because move/up are
  // document-level listeners, the parent takeover survives pointer capture.
  innerEl.scrollTop = 600;
  innerEl.dispatchEvent(pointerEvent('pointermove', { clientY: -100 }));
  assert.equal(inner.ownerId, outer.id);
  const outerAfterFirstHandoff = outerEl.scrollTop;

  innerEl.dispatchEvent(pointerEvent('pointermove', { clientY: -220 }));
  assert.equal(inner.ownerId, outer.id);
  assert.ok(outerEl.scrollTop > outerAfterFirstHandoff);
  assert.equal(innerEl.scrollTop, 600);

  innerEl.dispatchEvent(pointerEvent('pointerup'));
  assert.equal(inner.pointerId, null);
  assert.equal(innerEl.hasPointerCapture(7), false);
});

test('cancelled scroll suppresses the click and releases capture', () => {
  const { inner, innerEl } = mount();
  innerEl.dispatchEvent(pointerEvent('pointerdown'));
  innerEl.dispatchEvent(pointerEvent('pointermove', { clientY: -30 }));
  innerEl.dispatchEvent(pointerEvent('pointercancel'));
  assert.equal(inner.pointerId, null);
  assert.equal(innerEl.hasPointerCapture(7), false);

  const click = new window.Event('click', { bubbles: true, cancelable: true });
  innerEl.dispatchEvent(click);
  assert.equal(click.defaultPrevented, true);
});

test('page hide releases an active scroll capture', () => {
  const { inner, innerEl } = mount();
  innerEl.dispatchEvent(pointerEvent('pointerdown'));
  assert.equal(innerEl.hasPointerCapture(7), true);

  Object.defineProperty(window.document, 'visibilityState', { configurable: true, value: 'hidden' });
  window.document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(inner.pointerId, null);
  assert.equal(innerEl.hasPointerCapture(7), false);

  Object.defineProperty(window.document, 'visibilityState', { configurable: true, value: 'visible' });
});

test('keyboard keydown scrolls the focused region', () => {
  const { inner, innerEl } = mount();
  innerEl.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true }));
  assert.equal(innerEl.scrollTop, innerEl.clientHeight * 0.8);
  inner.destroy();
});
