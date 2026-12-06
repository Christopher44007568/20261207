// ui-button: innermost component. Only the host "button" part is exposed.
// Nothing else inside this shadow root can be themed from the outside.
const template = document.createElement('template');
template.innerHTML = `
  <style>
    :host {
      display: inline-block;
    }
    button {
      font: inherit;
      cursor: pointer;
      border: 1px solid var(--accent-strong, #1d4ed8);
      border-radius: var(--radius, 8px);
      padding: 0.5em 1em;
      background: var(--accent, #2563eb);
      color: #ffffff;
      transition: filter 120ms ease;
    }
    button:hover { filter: brightness(1.08); }
    button:focus-visible { outline: 2px solid var(--accent, #2563eb); outline-offset: 2px; }
    button:disabled { cursor: not-allowed; opacity: 0.55; }
  </style>
  <button part="button" type="button">
    <span class="label"><slot></slot></span>
  </button>
`;

export class UiButton extends HTMLElement {
  static observedAttributes = ['disabled', 'type'];

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'closed' });
    root.append(template.content.cloneNode(true));
    this.#button = root.querySelector('button');
  }

  #button;

  connectedCallback() {
    this.#button.disabled = this.hasAttribute('disabled');
  }

  attributeChangedCallback() {
    if (this.#button) this.#button.disabled = this.hasAttribute('disabled');
  }
}

customElements.define('ui-button', UiButton);
