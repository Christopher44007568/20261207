// Real DOM adapter used by the custom element in the browser.

import { HOST_FOCUS_ATTR, SLOT_ATTR } from './slot-engine.js';

export function createDomAdapter(doc = globalThis.document) {
  return {
    createElement(tag) {
      return doc.createElement(tag);
    },
    createTextNode(text) {
      return doc.createTextNode(text);
    },
    appendChild(parent, child) {
      parent.appendChild(child);
    },
    removeChild(parent, child) {
      parent.removeChild(child);
    },
    clearChildren(node) {
      while (node.firstChild) {
        node.removeChild(node.firstChild);
      }
    },
    setText(node, text) {
      node.textContent = text;
    },
    attr(node, name, value) {
      if (value === undefined) {
        return node.getAttribute && node.getAttribute(name);
      }
      node.setAttribute(name, value);
    },
    slotAttr(node, value) {
      if (value === undefined) {
        return node.getAttribute && node.getAttribute(SLOT_ATTR);
      }
      node.setAttribute(SLOT_ATTR, value);
    },
    focusAttr(node, value) {
      node.setAttribute(HOST_FOCUS_ATTR, value);
    },
    focus(node) {
      if (typeof node.focus === 'function') {
        node.focus();
      }
    },
    isDescendant(ancestor, node) {
      return ancestor.contains(node);
    },
    getActiveElement(root) {
      const owner = root.getRootNode ? root.getRootNode() : doc;
      return owner.activeElement || null;
    },
    queryByFocusId(root, focusId) {
      const selector = `[${HOST_FOCUS_ATTR}="${cssEscape(focusId)}"]`;
      const direct = root.querySelector(selector);
      if (direct) {
        return direct;
      }
      // Light-DOM slot content lives outside the shadow root; search the host
      // itself so focus can be restored after a slot swap.
      if (root.host) {
        return root.host.querySelector(selector);
      }
      return null;
    },
    selectionStart(node) {
      return typeof node.selectionStart === 'number' ? node.selectionStart : null;
    },
    selectionEnd(node) {
      return typeof node.selectionEnd === 'number' ? node.selectionEnd : null;
    },
    setSelection(node, start, end) {
      if (typeof node.setSelectionRange === 'function') {
        node.setSelectionRange(start, end);
      }
    },
    textLength(node) {
      return (node.textContent || '').length;
    },
    attachShadow(host) {
      return host.attachShadow({ mode: 'open' });
    },
  };
}

function cssEscape(value) {
  return String(value).replace(/["\\]/g, '\\$&');
}
