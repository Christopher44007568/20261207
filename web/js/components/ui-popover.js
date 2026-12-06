import './ui-button.js';

// ui-popover is a second shadow layer: it contains a ui-button, which has its
// own closed shadow root. exportparts explicitly forwards only the button part
// (renamed popup-button) and the panel part is exposed directly. The nested
// button's internal label span is never forwarded and stays unreachable.
const template = document.createElement('template');
template.innerHTML = `
  <style>
    :host { display: inline-block; position: relative; }
    .panel {
      margin-top: 6px;
      min-width: 220px;
      display: none;
      flex-direction: column;
      gap: var(--gap, 12px);
      padding: var(--gap, 12px);
      border: 1px solid var(--accent, #2563eb);
      border-radius: var(--radius, 8px);
      background: var(--surface, #ffffff);
      color: var(--text, #111827);
    }
    :host([open]) .panel { display: flex; }
    .panel:hover { box-shadow: 0 6px 18px rgba(0,0,0,0.12); }
  </style>
  <ui-button id="trigger" exportparts="button: popup-button">Toggle popover</ui-button>
  <div class="panel" part="popup-panel">
    <slot name="content">
      <ui-button part="popup-action" exportparts="button: popup-button">Nested action</ui-button>
    </slot>
  </div>
`;

export class UiPopover extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'closed' });
    root.append(template.content.cloneNode(true));
    this.#trigger = root.getElementById('trigger');
  }

  #trigger;

  connectedCallback() {
    this.#trigger.addEventListener('click', () => {
      this.toggleAttribute('open');
    });
  }
}

customElements.define('ui-popover', UiPopover);
