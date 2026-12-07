// <slot-host> custom element: multi-layer slots with fallback content,
// focus-preserving updates and equivalent rendering when declarative Shadow
// DOM is unsupported.

import { createDomAdapter } from './dom-adapter.js';
import { buildLayout } from './slot-engine.js';
import {
  adoptDeclarativeTemplate,
  applyPlan,
  buildShadowRoot,
  supportsDeclarativeShadowDOM,
} from './shadow-slot.js';

const HTMLElementBase = (globalThis.HTMLElement) || class HTMLElement {};

export class SlotHost extends HTMLElementBase {
  static observedAttributes = ['data-mode'];

  constructor() {
    super();
    this.adapter = createDomAdapter();
    this.layers = [];
    this.fallbacks = {};
    this.declaredSlots = [];
    this.prevParts = [];
    this.renderCount = 0;
    this.shadowReady = false;
  }

  connectedCallback() {
    this.declaredSlots = (this.dataset.slots || 'header,banner,content,footer')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean);
    this.fallbacks = this.readFallbacks();
    this.ensureShadowRoot();
    this.isolateEvents();
    this.render();
  }

  attributeChangedCallback() {
    if (this.isConnected && this.shadowReady) {
      // Mode changes reuse the same shadow root; content must render once.
      this.render();
    }
  }

  readFallbacks() {
    const result = {};
    for (const slotName of this.declaredSlots) {
      const node = this.querySelector(`[data-fallback="${slotName}"]`);
      result[slotName] = node ? node.textContent.trim() : `回退：${slotName}`;
    }
    return result;
  }

  ensureShadowRoot() {
    if (this.shadowRoot) {
      this.shadowReady = true;
      return;
    }
    const wantsDeclarative = this.dataset.mode === 'declarative';
    if (wantsDeclarative && supportsDeclarativeShadowDOM(
      globalThis.document,
      this.dsdSupported,
    )) {
      // Browser parsed the DSD template itself; nothing extra to build.
      this.shadowReady = true;
      return;
    }
    if (wantsDeclarative) {
      adoptDeclarativeTemplate(this.adapter, this, this.declaredSlots, this.fallbacks);
    } else {
      const root = this.adapter.attachShadow(this);
      buildShadowRoot(this.adapter, root, this.declaredSlots, this.fallbacks);
    }
    this.shadowReady = true;
  }

  // setLayers replaces the layer stack and schedules one render. Higher
  // layer numbers take precedence; empty pieces fall through to lower layers.
  setLayers(layers) {
    this.layers = layers.map((entry) => ({
      layer: entry.layer,
      content: entry.content || {},
    }));
    this.render();
  }

  setMode(mode) {
    this.dataset.mode = mode;
    if (this.setAttribute) {
      this.setAttribute('data-mode', mode);
    }
  }

  currentLayout() {
    const known = new Set(this.declaredSlots);
    const unknown = [];
    for (const entry of this.layers) {
      for (const slotName of Object.keys(entry.content)) {
        if (!known.has(slotName)) {
          unknown.push(slotName);
        }
      }
    }
    return buildLayout(this.declaredSlots, this.layers, this.fallbacks, unknown);
  }

  render() {
    if (!this.shadowReady) {
      return;
    }
    const layout = this.currentLayout();
    this.prevParts = applyPlan(this.adapter, this, this.prevParts, layout);
    this.renderCount += 1;
    this.dispatchEvent(new CustomEvent('slot-rendered', {
      bubbles: true,
      composed: true,
      detail: {
        revision: this.renderCount,
        missing: layout.missing,
      },
    }));
  }

  // isolateEvents retargets inner interaction events through the shadow
  // boundary with a stable detail payload so page-level listeners cannot see
  // internal nodes directly.
  isolateEvents() {
    if (this._eventsIsolated) {
      return;
    }
    this._eventsIsolated = true;
    this.addEventListener('click', (event) => {
      const slotName = this.adapter.slotAttr(event.target);
      this.dispatchEvent(new CustomEvent('slot-action', {
        bubbles: true,
        composed: true,
        detail: { slotName: slotName || null },
      }));
    });
  }
}

export function defineSlotHost(win = window) {
  if (!win.customElements.get('slot-host')) {
    win.customElements.define('slot-host', SlotHost);
  }
  return SlotHost;
}
