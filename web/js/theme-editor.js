import { buildStylesheet } from './css.js';
import { mergeTheme } from './merge.js';
import {
  CUSTOM_PROPS,
  DEFAULT_THEME,
  PARTS,
  PART_PROPS,
  cloneTheme,
  partStateKey,
} from './schema.js';
import { SessionController, parseImport, requestJSON } from './session.js';
import { validateTheme } from './validate.js';
import './components/demo-app.js';

const STYLE_ELEMENT_ID = 'theme-part-editor-style';

const template = document.createElement('template');
template.innerHTML = `
  <style>
    :host { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; padding: 16px; }
    .panel { border: 1px solid #d1d5db; border-radius: 8px; padding: 12px; background: #f9fafb; }
    .panel h2 { margin: 0 0 8px; font-size: 1em; }
    label { display: grid; gap: 2px; font-size: 0.8rem; margin-bottom: 6px; }
    input, select, textarea { font: inherit; padding: 4px 6px; border: 1px solid #9ca3af; border-radius: 6px; }
    textarea { width: 100%; min-height: 320px; font-family: monospace; font-size: 0.8rem; box-sizing: border-box; }
    .toolbar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
    button { font: inherit; padding: 6px 12px; border-radius: 6px; border: 1px solid #2563eb; background: #2563eb; color: #fff; cursor: pointer; }
    button.secondary { background: #fff; color: #2563eb; }
    .status { font-size: 0.85rem; min-height: 1.4em; }
    .status.ok { color: #15803d; }
    .status.error { color: #b91c1c; }
    .status.info { color: #1d4ed8; }
    ul.issues { margin: 6px 0 0; padding-left: 18px; color: #b91c1c; font-size: 0.8rem; }
    demo-app { grid-column: 1 / -1; }
  </style>
  <section class="panel" id="form-view">
    <h2>Form view — exposed parts only</h2>
    <div class="toolbar">
      <select id="preset-select">
        <option value="">Load preset…</option>
        <option value="default">default</option>
        <option value="sunset">sunset</option>
        <option value="forest">forest</option>
      </select>
      <button id="apply-btn" type="button">Apply theme</button>
      <button id="reset-btn" class="secondary" type="button">Reset default</button>
    </div>
    <label>Theme name <input id="theme-name" type="text" /></label>
    <div id="custom-fields"></div>
    <div id="part-fields"></div>
    <div class="toolbar" style="margin-top:10px">
      <button id="save-btn" type="button">Save (simulated remote)</button>
      <button id="save-fail-btn" class="secondary" type="button">Save with failure</button>
      <button id="cancel-btn" class="secondary" type="button">Cancel request</button>
      <button id="import-btn" class="secondary" type="button">Import JSON</button>
    </div>
    <div id="status" class="status" role="status" aria-live="polite"></div>
    <ul id="issues" class="issues" hidden></ul>
  </section>
  <section class="panel" id="json-view">
    <h2>JSON view — synchronized with the form view</h2>
    <textarea id="json-editor" spellcheck="false"></textarea>
  </section>
  <demo-app></demo-app>
`;

export class ThemeEditor extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(template.content.cloneNode(true));
    this.#el = (id) => root.getElementById(id);
    this.sessions = new SessionController();
    this.inflight = null;
    this.suppressJsonSync = false;
  }

  #el;

  connectedCallback() {
    this.current = cloneTheme(DEFAULT_THEME);
    this.buildFields();
    this.bindEvents();
    this.renderAll();
  }

  buildFields() {
    const customHolder = this.#el('custom-fields');
    for (const prop of CUSTOM_PROPS) {
      const label = document.createElement('label');
      label.textContent = prop;
      const input = document.createElement('input');
      input.dataset.customProp = prop;
      input.type = 'text';
      input.addEventListener('input', () => this.onFieldChange());
      label.append(input);
      customHolder.append(label);
    }

    const partHolder = this.#el('part-fields');
    for (const [part, states] of Object.entries(PARTS)) {
      for (const state of states) {
        const key = partStateKey(part, state);
        for (const prop of PART_PROPS) {
          if (prop === 'padding' && part === 'input-label') continue;
          const label = document.createElement('label');
          label.textContent = `${key} / ${prop}`;
          const input = document.createElement('input');
          input.dataset.partKey = key;
          input.dataset.prop = prop;
          input.type = 'text';
          input.addEventListener('input', () => this.onFieldChange());
          label.append(input);
          partHolder.append(label);
        }
      }
    }
  }

  bindEvents() {
    this.#el('theme-name').addEventListener('input', () => this.onFieldChange());
    this.#el('json-editor').addEventListener('input', () => this.onJsonChange());
    this.#el('apply-btn').addEventListener('click', () => this.applyTheme());
    this.#el('reset-btn').addEventListener('click', () => this.resetTheme());
    this.#el('save-btn').addEventListener('click', () => this.saveTheme(false));
    this.#el('save-fail-btn').addEventListener('click', () => this.saveTheme(true));
    this.#el('cancel-btn').addEventListener('click', () => this.cancelInflight());
    this.#el('import-btn').addEventListener('click', () => this.importTheme());
    this.#el('preset-select').addEventListener('change', (event) => this.loadPreset(event));
  }

  onFieldChange() {
    const draft = this.readForm();
    this.current = draft;
    this.syncJsonView();
    this.showValidation(draft);
  }

  onJsonChange() {
    if (this.suppressJsonSync) return;
    let parsed;
    try {
      parsed = JSON.parse(this.#el('json-editor').value);
    } catch {
      this.setStatus('error', 'JSON is not parseable; the form view keeps its current theme.');
      return;
    }
    const draft = {
      name: parsed.name ?? this.current.name,
      partStyles: parsed.partStyles ?? {},
      customProps: parsed.customProps ?? {},
    };
    this.current = draft;
    this.syncFormView();
    this.showValidation(draft);
  }

  renderAll() {
    this.syncFormView();
    this.syncJsonView();
    this.injectStyles();
    this.showValidation(this.current);
  }

  readForm() {
    const draft = cloneTheme(this.current);
    draft.name = this.#el('theme-name').value;
    draft.customProps = {};
    this.#el('custom-fields').querySelectorAll('input').forEach((input) => {
      draft.customProps[input.dataset.customProp] = input.value;
    });
    draft.partStyles = {};
    this.#el('part-fields').querySelectorAll('input').forEach((input) => {
      const key = input.dataset.partKey;
      if (!input.value) return;
      draft.partStyles[key] = draft.partStyles[key] ?? {};
      draft.partStyles[key][input.dataset.prop] = input.value;
    });
    return draft;
  }

  syncFormView() {
    this.#el('theme-name').value = this.current.name ?? '';
    this.#el('custom-fields').querySelectorAll('input').forEach((input) => {
      input.value = this.current.customProps?.[input.dataset.customProp] ?? '';
    });
    this.#el('part-fields').querySelectorAll('input').forEach((input) => {
      const rule = this.current.partStyles?.[input.dataset.partKey];
      input.value = rule?.[input.dataset.prop] ?? '';
    });
  }

  syncJsonView() {
    this.suppressJsonSync = true;
    this.#el('json-editor').value = JSON.stringify(this.current, null, 2);
    this.suppressJsonSync = false;
  }

  showValidation(theme) {
    const issues = validateTheme(theme);
    const list = this.#el('issues');
    list.innerHTML = '';
    if (issues.length === 0) {
      list.hidden = true;
      return issues;
    }
    list.hidden = false;
    for (const issue of issues) {
      const item = document.createElement('li');
      item.textContent = `${issue.path} — ${issue.code}: ${issue.message}`;
      list.append(item);
    }
    return issues;
  }

  setStatus(kind, message) {
    const node = this.#el('status');
    node.className = `status ${kind}`;
    node.textContent = message;
  }

  injectStyles() {
    const merged = mergeTheme(this.current);
    const css = buildStylesheet(merged);
    let styleEl = document.getElementById(STYLE_ELEMENT_ID);
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ELEMENT_ID;
      document.head.append(styleEl);
    }
    styleEl.textContent = css;
    this.lastAppliedCSS = css;
  }

  applyTheme() {
    const issues = this.showValidation(this.current);
    if (issues.length > 0) {
      this.setStatus('error', 'Theme was not applied: unexposed parts or invalid values are present.');
      return false;
    }
    this.injectStyles();
    this.setStatus('ok', 'Theme applied through ::part() and custom properties only.');
    return true;
  }

  resetTheme() {
    this.current = cloneTheme(DEFAULT_THEME);
    this.renderAll();
    this.setStatus('info', 'Reset to component defaults.');
  }

  async loadPreset(event) {
    const name = event.target.value;
    event.target.value = '';
    if (!name) return;
    const session = this.sessions.begin();
    const { envelope } = await requestJSON(`/api/presets/${name}?requestId=preset-${Date.now()}`);
    if (!session.isCurrent()) {
      return; // stale session: never overwrite the current theme parts
    }
    if (!envelope.ok) {
      this.setStatus('error', `Preset load failed: ${envelope.message ?? envelope.error}`);
      return;
    }
    this.current = cloneTheme(envelope.data.theme);
    this.renderAll();
    this.setStatus('ok', `Preset "${name}" loaded.`);
  }

  async importTheme() {
    const session = this.sessions.begin();
    const previous = cloneTheme(this.current);
    let imported;
    try {
      imported = parseImport(this.#el('json-editor').value);
    } catch (err) {
      if (!session.isCurrent()) return;
      this.current = previous; // import failure keeps the old theme
      this.renderAll();
      this.setStatus('error', `Import failed, old theme retained: ${err.message}`);
      return;
    }

    const issues = validateTheme(imported);
    if (!session.isCurrent()) return;
    if (issues.length > 0) {
      this.current = previous;
      this.renderAll();
      this.setStatus('error', 'Import rejected (unexposed part or invalid value); old theme retained.');
      this.showValidation(imported);
      return;
    }

    const { envelope } = await requestJSON('/api/theme/import', {
      method: 'POST',
      body: { requestId: `import-${Date.now()}`, theme: imported },
    });
    if (!session.isCurrent()) return;
    if (!envelope.ok) {
      this.current = previous; // server-side rejection also keeps the old theme
      this.renderAll();
      this.setStatus('error', `Import failed (${envelope.error}); old theme retained.`);
      return;
    }
    this.current = cloneTheme(envelope.data.theme);
    this.renderAll();
    this.setStatus('ok', 'Theme imported and committed.');
  }

  async saveTheme(forceFail) {
    const issues = validateTheme(this.current);
    if (issues.length > 0) {
      this.setStatus('error', 'Save blocked: validation issues must be resolved first.');
      return;
    }
    this.cancelInflight();
    const session = this.sessions.begin();
    this.setStatus('info', 'Saving…');
    const controller = new AbortController();
    this.inflight = controller;
    const request = requestJSON('/api/save', {
      controller,
      method: 'POST',
      body: {
        requestId: `save-${Date.now()}`,
        theme: this.current,
        fail: forceFail,
      },
    });
    const { envelope, cancelled } = await request;
    this.inflight = null;
    if (!session.isCurrent()) return;

    // A failure receipt — validation error, remote failure, or cancellation —
    // must never render as success.
    if (cancelled || envelope.cancelled) {
      this.setStatus('error', 'Save cancelled before completion; no success was recorded.');
      return;
    }
    if (!envelope.ok) {
      this.setStatus('error', `Save failed (${envelope.error}); no confirmation was shown.`);
      return;
    }
    this.setStatus('ok', 'Theme saved successfully.');
  }

  cancelInflight() {
    if (this.inflight) {
      this.inflight.abort();
      this.inflight = null;
    }
  }
}

customElements.define('theme-editor', ThemeEditor);
