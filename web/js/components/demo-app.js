import './ui-button.js';
import './ui-input.js';
import './ui-popover.js';

// demo-app is the outermost component. exportparts is the only bridge across
// its shadow boundary: each forwarded part is renamed and allow-listed. A part
// absent from these export lists cannot be matched by demo-app::part() in the
// document stylesheet, which is what keeps theme switching inside the
// component-isolation boundary.
const template = document.createElement('template');
template.innerHTML = `
  <style>
    .shell {
      display: grid;
      gap: var(--gap, 12px);
      padding: var(--gap, 12px);
      border: 1px solid var(--accent, #2563eb);
      border-radius: var(--radius, 8px);
      background: var(--surface, #ffffff);
      color: var(--text, #111827);
      max-width: 720px;
    }
    .row { display: flex; flex-wrap: wrap; gap: var(--gap, 12px); align-items: flex-start; }
    .private {
      border: 2px dashed #9ca3af;
      padding: 8px;
    }
  </style>
  <section class="shell" part="shell">
    <div class="row">
      <ui-button exportparts="button: button">Primary button</ui-button>
      <ui-button disabled exportparts="button: button">Disabled button</ui-button>
    </div>
    <div class="row">
      <ui-input placeholder="Type here…" exportparts="input: input, input-label: input-label">
        <span slot="label">Themed input</span>
      </ui-input>
      <ui-input disabled value="locked" exportparts="input: input, input-label: input-label">
        <span slot="label">Disabled input</span>
      </ui-input>
    </div>
    <div class="row">
      <ui-popover exportparts="popup-panel: popup-panel, popup-button: popup-button"></ui-popover>
    </div>
    <!-- Unexposed internal node: no part, no export. Theme CSS must not reach it. -->
    <div class="private" data-private="true">Internal node without an exposed part</div>
  </section>
`;

export class DemoApp extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'closed' });
    root.append(template.content.cloneNode(true));
  }

  // Read-only self-describing surface for automated checks. It exposes the
  // intended part topology, never the internal nodes themselves, so shadow
  // encapsulation remains intact.
  get exposedParts() {
    return Object.freeze(['shell', 'button', 'input', 'input-label', 'popup-panel', 'popup-button']);
  }

  get hasUnexposedInternalNode() {
    return true;
  }
}

customElements.define('demo-app', DemoApp);
