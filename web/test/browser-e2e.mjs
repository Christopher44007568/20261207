// Dependency-free browser E2E: drives headless Chromium over the DevTools
// Protocol using Node's built-in fetch/WebSocket. The Go server is started by
// the shell wrapper test/run-browser-e2e.sh.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.THEMEDEV_URL ?? 'http://127.0.0.1:8080';
const CHROME =
  process.env.CHROME_BIN ??
  '/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
  }

  async open() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.text + ' ' + JSON.stringify(result.exceptionDetails.exception),
      );
    }
    return result.result.value;
  }

  close() {
    this.ws.close();
  }
}

async function getJSON(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  return { status: res.status, body: await res.json() };
}

async function waitForDebugger(port, deadline = Date.now() + 10000) {
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch {}
    await sleep(150);
  }
  throw new Error('Chrome page DevTools target did not come up');
}

const checks = [];
function check(name, fn) {
  checks.push({ name, fn });
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

check('page registers all custom elements across shadow layers', async (cdp) => {
  const names = await cdp.evaluate(
    `customElements.get('demo-app') && customElements.get('ui-popover')
       && customElements.get('ui-input') && customElements.get('ui-button')
       ? 'ok' : 'missing'`,
  );
  assert(names === 'ok', 'not all custom elements were registered');
});

check('theme CSS only reaches exported parts, never the unexposed node', async (cdp) => {
  const result = await cdp.evaluate(`(async () => {
    const editor = document.querySelector('theme-editor');
    const editorRoot = editor.shadowRoot;
    const demo = editorRoot.querySelector('demo-app');
    const styleEl = document.getElementById('theme-part-editor-style');
    const sheetText = styleEl.textContent;
    const rules = [...sheetText.matchAll(/([^{}]+)\\{/g)].map((m) => m[1].trim());
    const onlyPartRules = rules.every((sel) => sel === ':root' || sel.startsWith('demo-app::part('));
    const partNames = new Set([...sheetText.matchAll(/::part\\(([a-z-]+)\\)/g)].map((m) => m[1]));
    const allPartsExposed = [...partNames].every((name) => demo.exposedParts.includes(name));
    return {
      onlyPartRules,
      hasExportParts: demo.exposedParts.length >= 6,
      sheetHasPrivateSelector: sheetText.includes('private') || sheetText.includes('wrapper'),
      allPartsExposed,
      hasUnexposedInternalNode: demo.hasUnexposedInternalNode,
      partNames: [...partNames],
    };
  })()`);
  assert(result.onlyPartRules, 'stylesheet contains a non-part selector');
  assert(result.hasExportParts, 'demo-app must forward parts explicitly');
  assert(result.allPartsExposed, `unexposed part reached the stylesheet: ${result.partNames}`);
  assert(!result.sheetHasPrivateSelector, 'stylesheet references an internal node');
  assert(result.hasUnexposedInternalNode, 'fixture must include an unexposed internal node');
});

check('hover/focus/disabled state selectors are generated and distinct', async (cdp) => {
  const css = await cdp.evaluate(`(async () => {
    const root = document.querySelector('theme-editor').shadowRoot;
    const editor = document.querySelector('theme-editor');
    editor.current = {
      name: 'states',
      partStyles: {
        'button:hover': { color: '#111111' },
        'button:focus': { color: '#222222' },
        'button:disabled': { color: '#333333' },
      },
      customProps: {},
    };
    editor.injectStyles();
    return document.getElementById('theme-part-editor-style').textContent;
  })()`);
  for (const state of ['hover', 'focus', 'disabled']) {
    assert(
      css.includes(`::part(button):${state} {`),
      `missing ${state} state selector`,
    );
  }
  const hoverCount = (css.match(/:hover/g) || []).length;
  const focusCount = (css.match(/:focus/g) || []).length;
  const disabledCount = (css.match(/:disabled/g) || []).length;
  assert(hoverCount > 0 && focusCount > 0 && disabledCount > 0, 'states must remain separate');
});

check('form view and JSON view stay synchronized in both directions', async (cdp) => {
  const synced = await cdp.evaluate(`(async () => {
    const root = document.querySelector('theme-editor').shadowRoot;
    const nameInput = root.getElementById('theme-name');
    const jsonEditor = root.getElementById('json-editor');
    nameInput.value = 'e2e-theme';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    const jsonAfterForm = JSON.parse(jsonEditor.value);
    const jsonText = JSON.stringify({
      name: 'json-driven',
      customProps: { '--accent': '#ff0000' },
      partStyles: {},
    });
    jsonEditor.value = jsonText;
    jsonEditor.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      jsonAfterForm: jsonAfterForm.name,
      formAfterJson: root.getElementById('theme-name').value,
      accentAfterJson: root.querySelector('[data-custom-prop="--accent"]').value,
    };
  })()`);
  assert(synced.jsonAfterForm === 'e2e-theme', 'form edits did not flow into JSON view');
  assert(synced.formAfterJson === 'json-driven', 'JSON edits did not flow into form view');
  assert(synced.accentAfterJson === '#ff0000', 'custom prop field did not sync from JSON');
});

check('invalid import is rejected and the previous theme content survives', async (cdp) => {
  const outcome = await cdp.evaluate(`(async () => {
    const root = document.querySelector('theme-editor').shadowRoot;
    const jsonEditor = root.getElementById('json-editor');
    const before = document.querySelector('theme-editor').current.name;
    jsonEditor.value = JSON.stringify({
      name: 'evil',
      partStyles: { 'internal-secret': { color: '#000000' } },
    });
    root.getElementById('import-btn').click();
    await new Promise((r) => setTimeout(r, 300));
    const editor = document.querySelector('theme-editor');
    return {
      retained: editor.current.name === before,
      status: root.getElementById('status').textContent,
    };
  })()`);
  assert(outcome.retained, 'failed import overwrote the old theme in the JSON view');
  assert(/retained|failed/i.test(outcome.status), 'status must explain the failed import');
});

check('failure and cancellation receipts never display success', async (cdp) => {
  const failed = await cdp.evaluate(`(async () => {
    const root = document.querySelector('theme-editor').shadowRoot;
    root.getElementById('save-fail-btn').click();
    await new Promise((r) => setTimeout(r, 700));
    return root.getElementById('status').textContent;
  })()`);
  assert(/fail/i.test(failed) && !/success/i.test(failed), `failure showed success: ${failed}`);

  const cancelled = await cdp.evaluate(`(async () => {
    const root = document.querySelector('theme-editor').shadowRoot;
    root.getElementById('save-btn').click();
    root.getElementById('cancel-btn').click();
    // Cancellation is synchronous; read immediately before any later work.
    await new Promise((r) => setTimeout(r, 20));
    return root.getElementById('status').textContent;
  })()`);
  assert(/cancel/i.test(cancelled), `cancellation showed wrong status: ${cancelled}`);
});

check('switching theme changes exposed parts but cannot style the unexposed node', async (cdp) => {
  const observed = await cdp.evaluate(`(async () => {
    const editor = document.querySelector('theme-editor');
    editor.current = {
      name: 'isolation',
      customProps: {
        '--accent': '#ff0000',
        '--accent-strong': '#cc0000',
        '--surface': '#00ff00',
        '--text': '#0000ff',
        '--radius': '2px',
        '--gap': '4px',
      },
      partStyles: {
        button: { 'background-color': '#123456' },
      },
    };
    editor.injectStyles();
    const css = document.getElementById('theme-part-editor-style').textContent;
    return {
      accentOnRoot: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      radiusOnRoot: getComputedStyle(document.documentElement).getPropertyValue('--radius').trim(),
      partButtonRule: css.includes('demo-app::part(button) {')
        && css.includes('background-color: #123456;'),
      noPrivateRule: !css.includes('data-private') && !css.includes('.private'),
    };
  })()`);
  assert(observed.accentOnRoot === '#ff0000', 'custom property did not switch on :root');
  assert(observed.radiusOnRoot === '2px', 'radius custom property did not switch');
  assert(observed.partButtonRule, 'exposed button part missing the themed declaration');
  assert(observed.noPrivateRule, 'unexposed node received a theme rule');
});

check('API envelope uses the documented fields', async () => {
  const { body } = await getJSON(`${BASE}/api/theme?requestId=e2e`);
  for (const field of ['ok', 'requestId', 'data']) {
    assert(field in body, `envelope missing field ${field}`);
  }
  assert(body.ok === true && body.requestId === 'e2e', 'unexpected envelope values');
});

check('failed API import leaves the server theme untouched', async () => {
  const before = await getJSON(`${BASE}/api/theme`);
  const bad = await getJSON(`${BASE}/api/theme/import`, {
    method: 'POST',
    body: JSON.stringify({
      requestId: 'e2e-bad-import',
      theme: { name: 'evil', partStyles: { hidden: { color: '#000' } } },
    }),
  });
  const after = await getJSON(`${BASE}/api/theme`);
  assert(bad.status === 422 && bad.body.ok === false, 'bad import must be 422 ok=false');
  assert(
    JSON.stringify(before.body.data.theme) === JSON.stringify(after.body.data.theme),
    'server theme changed despite failed import',
  );
});

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'themedev-cdp-'));
  const port = 9333;
  const chrome = spawn(CHROME, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    `${BASE}/index.html`,
  ], { stdio: 'ignore' });

  try {
    const pageTarget = await waitForDebugger(port);
    const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: `${BASE}/index.html` });
    await sleep(1000);

    let failed = 0;
    for (const { name, fn } of checks) {
      try {
        await fn(cdp);
        console.log(`PASS  ${name}`);
      } catch (err) {
        failed += 1;
        console.error(`FAIL  ${name}: ${err.message}`);
      }
    }
    cdp.close();
    if (failed > 0) process.exitCode = 1;
  } finally {
    chrome.kill('SIGTERM');
    rmSync(profile, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
