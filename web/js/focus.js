// Focus and text-selection preservation across slot re-renders.

import { HOST_FOCUS_ATTR } from './slot-engine.js';

// captureFocus records the active element's stable focus id plus its text
// selection range. Returns null when nothing inside the host is focused.
export function captureFocus(adapter, host) {
  const active = adapter.getActiveElement(host);
  if (!active) {
    return null;
  }
  const focusId = adapter.attr(active, HOST_FOCUS_ATTR);
  if (!focusId || !adapter.isDescendant(host, active)) {
    return null;
  }
  return {
    focusId,
    selectionStart: adapter.selectionStart(active),
    selectionEnd: adapter.selectionEnd(active),
  };
}

// restoreFocus re-applies the captured state after a render. Selection is
// only restored when the replacement node still contains enough text.
export function restoreFocus(adapter, host, captured) {
  if (!captured) {
    return false;
  }
  const target = adapter.queryByFocusId(host, captured.focusId);
  if (!target) {
    return false;
  }
  adapter.focus(target);
  if (typeof captured.selectionStart === 'number') {
    const length = adapter.textLength(target);
    const start = Math.min(captured.selectionStart, length);
    const end = Math.min(captured.selectionEnd ?? start, length);
    adapter.setSelection(target, start, end);
  }
  return true;
}

// runPreserving wraps a render callback so focus/selection survive even when
// the focused node itself is replaced.
export function runPreserving(adapter, host, render) {
  const captured = captureFocus(adapter, host);
  render();
  if (captured) {
    restoreFocus(adapter, host, captured);
  }
  return captured;
}
