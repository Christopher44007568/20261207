// Shadow DOM construction and incremental re-render for <slot-host>.

import { SLOT_PART_ATTR, diffLayout } from './slot-engine.js';
import { runPreserving } from './focus.js';

const HOST_STYLE = `
  :host { display: block; border: 1px solid #88a; border-radius: 8px; padding: 8px; }
  [${SLOT_PART_ATTR}] { margin: 4px 0; padding: 6px 8px; border-radius: 6px; }
  [${SLOT_PART_ATTR}][data-mode="fallback"] { background: #f2f3f7; color: #667; font-style: italic; }
  [${SLOT_PART_ATTR}][data-mode="content"] { background: #e8f1ff; color: #123; }
  .slot-label { font-size: 11px; text-transform: uppercase; letter-spacing: .08em; color: #789; }
`;

// supportsDeclarativeShadowDOM mirrors the browser feature check. It is split
// out so tests can force the script-mode fallback deterministically.
export function supportsDeclarativeShadowDOM(
  doc = globalThis.document,
  featureFlag = undefined,
) {
  if (featureFlag !== undefined) {
    return featureFlag;
  }
  return typeof HTMLTemplateElement !== 'undefined' &&
    HTMLTemplateElement.prototype &&
    // eslint-disable-next-line no-prototype-builtins
    HTMLTemplateElement.prototype.hasOwnProperty('shadowRootMode');
}

// buildShadowRoot creates the identical internal structure in both DSD and
// script mode, which keeps style and event isolation equivalent.
export function buildShadowRoot(adapter, shadowRoot, declaredSlots, fallbacks) {
  const style = adapter.createElement('style');
  adapter.setText(style, HOST_STYLE);
  adapter.appendChild(shadowRoot, style);

  for (const slotName of declaredSlots) {
    const wrapper = adapter.createElement('div');
    adapter.attr(wrapper, SLOT_PART_ATTR, slotName);
    adapter.attr(wrapper, 'data-mode', 'fallback');

    const label = adapter.createElement('span');
    adapter.attr(label, 'class', 'slot-label');
    adapter.setText(label, slotName);
    adapter.appendChild(wrapper, label);

    const slot = adapter.createElement('slot');
    adapter.attr(slot, 'name', slotName);
    const fallbackText = adapter.createTextNode(fallbacks[slotName] || '');
    adapter.appendChild(slot, fallbackText);
    adapter.appendChild(wrapper, slot);
    adapter.appendChild(shadowRoot, wrapper);
  }
  return shadowRoot;
}

function makeLightNode(adapter, part) {
  const node = adapter.createElement('div');
  adapter.slotAttr(node, part.slotName);
  adapter.focusAttr(node, part.focusId);
  adapter.attr(node, 'data-layer', String(part.layer));
  adapter.attr(node, 'tabindex', '0');
  adapter.attr(node, 'contenteditable', 'true');
  adapter.setText(node, part.text);
  return node;
}

function findLightNode(adapter, host, slotName) {
  const children = host.childNodes || [];
  for (const child of children) {
    if (child && adapter.slotAttr(child) === slotName) {
      return child;
    }
  }
  return null;
}

// applyPlan incrementally updates light-DOM slot content. Only changed parts
// are touched, and focus/selection are preserved across the swap.
export function applyPlan(adapter, host, prevParts, layout) {
  const changes = diffLayout(prevParts, layout.parts);
  runPreserving(adapter, host, () => {
    for (const part of changes) {
      const existing = findLightNode(adapter, host, part.slotName);
      if (part.mode === 'fallback') {
        if (existing) {
          adapter.removeChild(host, existing);
        }
        continue;
      }
      if (existing) {
        adapter.focusAttr(existing, part.focusId);
        adapter.attr(existing, 'data-layer', String(part.layer));
        adapter.setText(existing, part.text);
      } else {
        adapter.appendChild(host, makeLightNode(adapter, part));
      }
    }
  });
  return layout.parts;
}

// adoptDeclarativeTemplate is used when the browser does not support DSD:
// the <template shadowrootmode> content is rendered via script instead so the
// visual result is equivalent and content still renders exactly once.
export function adoptDeclarativeTemplate(adapter, host, declaredSlots, fallbacks) {
  const shadowRoot = adapter.attachShadow(host);
  buildShadowRoot(adapter, shadowRoot, declaredSlots, fallbacks);
  const inert = host.querySelector('template[shadowrootmode]');
  if (inert) {
    if (inert.parentNode) {
      inert.parentNode.removeChild(inert);
    } else if (typeof inert.remove === 'function') {
      inert.remove();
    }
  }
  return shadowRoot;
}
