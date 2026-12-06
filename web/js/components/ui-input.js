// ui-input exposes only the "input" and "input-label" parts. The wrapper div
// and hint span intentionally have no part attribute, so theme CSS cannot
// touch them even though they live in this shadow root.
const template = document.createElement('template');
template.innerHTML = `
  <style>
    :host { display: block; }
    .wrapper { display: flex; flex-direction: column; gap: 4px; }
    label {
      font-size: 0.85em;
      color: var(--text, #111827);
    }
    input {
      font: inherit;
      border: 1px solid var(--accent, #2563eb);
      border-radius: var(--radius, 8px);
      padding: 0.45em 0.6em;
      background: var(--surface, #ffffff);
      color: var(--text, #111827);
    }
    input:hover { border-color: var(--accent-strong, #1d4ed8); }
    input:focus-visible { outline: 2px solid var(--accent, #2563eb); outline-offset: 1px; }
    input:disabled { opacity: 0.55; cursor: not-allowed; }
  </style>
  <div class="wrapper">
    <label part="input-label" for="field"><slot name="label">Label</slot></label>
    <input part="input" id="field" />
    <span class="hint"><slot name="hint"></slot></span>
  </div>
`;

export class UiInput extends HTMLElement {
  static observedAttributes = ['disabled', 'placeholder', 'value'];

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'closed' });
    root.append(template.content.cloneNode(true));
    this.#input = root.querySelector('input');
  }

  #input;

  connectedCallback() {
    this.#sync();
  }

  attributeChangedCallback() {
    if (this.#input) this.#sync();
  }

  #sync() {
    this.#input.disabled = this.hasAttribute('disabled');
    if (this.hasAttribute('placeholder')) {
      this.#input.placeholder = this.getAttribute('placeholder');
    }
    if (this.hasAttribute('value')) {
      this.#input.value = this.getAttribute('value');
    }
  }
}

customElements.define('ui-input', UiInput);
