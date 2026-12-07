import { test } from 'node:test';
import assert from 'node:assert/strict';

import { captureFocus, restoreFocus, runPreserving } from '../web/js/focus.js';
import { createFakeAdapter, createFakeDocument } from './fake-dom.js';

test('capture and restore focus with selection range', () => {
  const doc = createFakeDocument();
  const adapter = createFakeAdapter(doc);
  const host = doc.createElement('slot-host');
  const node = doc.createElement('div');
  node.setAttribute('data-focus-id', 'focus-content-1');
  node.textContent = '可编辑内容';
  node.selectionStart = 1;
  node.selectionEnd = 3;
  host.appendChild(node);
  node.focus();

  const captured = captureFocus(adapter, host);
  assert.deepEqual(captured, {
    focusId: 'focus-content-1',
    selectionStart: 1,
    selectionEnd: 3,
  });

  // Simulate replacement: old node removed, a new node carries the same id.
  host.removeChild(node);
  const replacement = doc.createElement('div');
  replacement.setAttribute('data-focus-id', 'focus-content-1');
  replacement.textContent = '可编辑内容加长';
  host.appendChild(replacement);

  assert.equal(restoreFocus(adapter, host, captured), true);
  assert.equal(doc.activeElement, replacement);
  assert.equal(replacement.selectionStart, 1);
  assert.equal(replacement.selectionEnd, 3);
});

test('selection is clipped when replacement text is shorter', () => {
  const doc = createFakeDocument();
  const adapter = createFakeAdapter(doc);
  const host = doc.createElement('slot-host');
  const node = doc.createElement('div');
  node.setAttribute('data-focus-id', 'focus-x');
  node.textContent = 'abcdef';
  node.selectionStart = 4;
  node.selectionEnd = 6;
  host.appendChild(node);
  node.focus();

  const captured = captureFocus(adapter, host);
  const shortNode = doc.createElement('div');
  shortNode.setAttribute('data-focus-id', 'focus-x');
  shortNode.textContent = 'ab';
  host.removeChild(node);
  host.appendChild(shortNode);

  restoreFocus(adapter, host, captured);
  assert.equal(shortNode.selectionStart, 2);
  assert.equal(shortNode.selectionEnd, 2);
});

test('runPreserving keeps focus across a render callback', () => {
  const doc = createFakeDocument();
  const adapter = createFakeAdapter(doc);
  const host = doc.createElement('slot-host');
  const node = doc.createElement('div');
  node.setAttribute('data-focus-id', 'focus-y');
  node.textContent = 'before';
  host.appendChild(node);
  node.focus();

  runPreserving(adapter, host, () => {
    host.removeChild(node);
    const next = doc.createElement('div');
    next.setAttribute('data-focus-id', 'focus-y');
    next.textContent = 'after';
    host.appendChild(next);
  });
  assert.equal(doc.activeElement.textContent, 'after');
});

test('capture returns null when focus is outside the host', () => {
  const doc = createFakeDocument();
  const adapter = createFakeAdapter(doc);
  const host = doc.createElement('slot-host');
  const outside = doc.createElement('div');
  outside.setAttribute('data-focus-id', 'outside');
  outside.focus();
  assert.equal(captureFocus(adapter, host), null);
});
