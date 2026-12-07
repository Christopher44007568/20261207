"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { StubElement, StubDocument, makeEvent } = require("./dom-stub.js");

function loadApp() {
  importStore = new Map();
  const document = new StubDocument();

  const ids = [
    "pane-left", "pane-right", "hunk-list", "hunk-summary", "sync-status",
    "position-text", "position-bar", "filter-unhandled", "import-dialog",
    "import-form", "replay-note", "left-meta", "right-meta",
    "btn-import", "btn-close", "import-cancel",
  ];
  for (const id of ids) {
    const node = new StubElement("div");
    if (id === "import-dialog") {
      node.returnValue = "";
      node.showModal = () => { node.open = true; };
      node.close = (v) => { node.open = false; node.returnValue = v; node.dispatch(makeEvent("close")); };
    }
    if (id === "filter-unhandled") node.checked = false;
    document.registerId(id, node);
  }

  // Form with elements + textareas.
  const form = document.getElementById("import-form");
  form.elements = {};
  ["importId", "session", "file", "leftRev", "rightRev", "leftText", "rightText"].forEach((name) => {
    const field = new StubElement("textarea");
    field.name = name;
    field.value = "";
    form.elements[name] = field;
  });
  form.dispatch = (event) => (form.listeners.get(event.type) || []).forEach((fn) => fn(event));

  // Theme buttons.
  const themeButtons = ["light", "dark", "hc"].map((theme) => {
    const btn = new StubElement("button");
    btn.dataset.themeChoice = theme;
    document.append(btn);
    return btn;
  });
  const baseQuerySelectorAll = StubDocument.prototype.querySelectorAll.bind(document);
  document.querySelectorAll = (selector) =>
    selector === "[data-theme-choice]" ? themeButtons : baseQuerySelectorAll(selector);

  const dialog = document.getElementById("import-dialog");
  const fetchCalls = [];
  const sandbox = {
    document,
    console,
    CSS: { escape: (v) => String(v).replace(/"/g, '\\"') },
    fetch: async (url, opts) => {
      fetchCalls.push({ url, opts });
      return fetchResponder(url, opts);
    },
    FormData: class {
      constructor() { this.map = new Map(Object.entries(form.elements).map(([k, v]) => [k, v.value])); }
      entries() { return this.map.entries(); }
    },
    alert: () => {},
    setTimeout,
    requestAnimationFrame: (fn) => setTimeout(() => fn(performance.now()), 0),
    performance: { now: () => Date.now() },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
  vm.runInContext(code, sandbox);
  return { document, sandbox, fetchCalls, form, dialog, themeButtons };
}

let importStore = new Map();

function fetchResponder(url, opts) {
  const method = (opts && opts.method) || "GET";
  if (method === "POST" && url.endsWith("/imports")) {
    const req = JSON.parse(opts.body);
    if (importStore.has(req.importId)) {
      const existing = importStore.get(req.importId);
      return Promise.resolve({
        ok: true, status: 200,
        json: () => Promise.resolve({
          stage: "high-contrast-diff", apiVersion: "v1", reused: true,
          checksum: existing.checksum, unhandledCount: existing.unhandled,
          totalHunks: 1, data: existing.data,
        }),
      });
    }
    // Mirror the server's LCS/hunk shape for a two-line change.
    const rows = buildRows(req.leftText, req.rightText);
    const hunk = {
      id: "h0", source: {
        importId: req.importId, session: req.session, file: req.file,
        leftRev: req.leftRev, rightRev: req.rightRev,
      },
      handled: false, rowStart: 0, rowEnd: 1, addCount: 1, delCount: 1,
    };
    rows.forEach((r) => { if (r.op !== "equal") r.hunkId = "h0"; });
    const data = {
      source: hunk.source, rows, hunks: [hunk], checksum: "abc123",
      createdAt: new Date().toISOString(), reused: false,
    };
    importStore.set(req.importId, { checksum: "abc123", unhandled: 1, data });
    return Promise.resolve({
      ok: true, status: 201,
      json: () => Promise.resolve({
        stage: "high-contrast-diff", apiVersion: "v1",
        checksum: "abc123", unhandledCount: 1, totalHunks: 1, data,
      }),
    });
  }
  if (method === "PATCH") {
    const rec = [...importStore.values()][0];
    rec.data.hunks[0].handled = true;
    rec.unhandled = 0;
    return Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve({
        stage: "high-contrast-diff", apiVersion: "v1",
        unhandledCount: 0, totalHunks: 1, data: rec.data,
      }),
    });
  }
  return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
}

function buildRows(leftText, rightText) {
  const l = leftText.trim().split("\n");
  const r = rightText.trim().split("\n");
  const rows = [];
  const n = Math.max(l.length, r.length);
  for (let i = 0; i < n; i++) {
    if (l[i] !== undefined && r[i] !== undefined && l[i] === r[i]) {
      rows.push({ id: `r${rows.length}`, op: "equal", visible: true,
        left: { lineNo: i + 1, text: l[i] }, right: { lineNo: i + 1, text: r[i] } });
    } else {
      if (l[i] !== undefined) rows.push({ id: `r${rows.length}`, op: "del", visible: true,
        left: { lineNo: i + 1, text: l[i] } });
      if (r[i] !== undefined) rows.push({ id: `r${rows.length}`, op: "add", visible: true,
        right: { lineNo: i + 1, text: r[i] } });
    }
  }
  return rows;
}

async function importSample(env) {
  const { form, sandbox } = env;
  form.elements.importId.value = "imp-x";
  form.elements.leftText.value = "a\nb";
  form.elements.rightText.value = "a\nB";
  form.dispatch(makeEvent("submit", { preventDefault() {} }));
  await new Promise((resolve) => sandbox.setTimeout(resolve, 0));
  return sandbox.window.hcdiff;
}

test("theme switch keeps selection and diff position", async () => {
  const env = loadApp();
  const hc = await importSample(env);
  assert.ok(hc.state.selectedRowId, "a row should be auto-selected");
  const before = hc.state.selectedRowId;

  env.themeButtons[2].dispatch(makeEvent("click"));
  assert.equal(env.document.documentElement.getAttribute("data-theme"), "hc");
  assert.equal(hc.state.selectedRowId, before, "selection survives theme switch");
  assert.equal(hc.state.rows.length, 3, "rows are not rebuilt by theme switch");

  env.themeButtons[1].dispatch(makeEvent("click"));
  assert.equal(env.document.documentElement.getAttribute("data-theme"), "dark");
  assert.equal(hc.state.selectedRowId, before, "selection still kept in dark");
});

test("keyboard navigation never lands on an invisible diff", async () => {
  const env = loadApp();
  const hc = await importSample(env);
  // Two change rows: r1 (del), r2 (add).
  const changes = hc.state.rows.filter((r) => r.op !== "equal");
  assert.equal(changes.length, 2);
  hc.state.selectedRowId = changes[0].id;

  // Hide the currently selected row via the unhandled filter after marking
  // its hunk handled; keyboard move must skip to a visible change only.
  hc.state.hunks[0].handled = true;
  hc.state.onlyUnhandled = true;
  assert.equal(hc.rowVisible(changes[0]), false);
  assert.equal(hc.rowVisible(changes[1]), false);

  // With no visible changes, pressing next must not select anything hidden.
  env.sandbox.document.dispatch(makeEvent("keydown", { key: "n" }));
  assert.equal(hc.state.selectedRowId, changes[0].id, "stays put rather than jumping hidden");

  // Restore visibility and verify normal n/p cycling.
  hc.state.onlyUnhandled = false;
  env.sandbox.document.dispatch(makeEvent("keydown", { key: "n", preventDefault() {} }));
  assert.equal(hc.state.selectedRowId, changes[1].id, "n moves to next visible diff");
  env.sandbox.document.dispatch(makeEvent("keydown", { key: "p", preventDefault() {} }));
  assert.equal(hc.state.selectedRowId, changes[0].id, "p moves to previous visible diff");
});

test("scroll sync failure shows both side positions", async () => {
  const env = loadApp();
  const hc = await importSample(env);
  const left = hc.el.paneLeft;
  const right = hc.el.paneRight;
  left.scrollTop = 120;
  left.dispatch(makeEvent("scroll"));
  assert.equal(right.scrollTop, 120, "healthy sync mirrors scrollTop");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(hc.el.syncStatus.getAttribute("data-level"), null);

  // Simulate sync failure: target pane throws on scroll assignment.
  Object.defineProperty(right, "scrollTop", {
    get() { return 0; },
    set() { throw new Error("layout detached"); },
    configurable: true,
  });
  left.scrollTop = 240;
  assert.doesNotThrow(() => left.dispatch(makeEvent("scroll")));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(hc.el.syncStatus.getAttribute("data-level"), "error");
  assert.match(hc.el.syncStatus.textContent, /滚动同步失败/);
  assert.match(hc.el.syncStatus.textContent, /左/);
  assert.match(hc.el.syncStatus.textContent, /右/);
});

test("mirrored scroll event does not ping-pong back", async () => {
  const env = loadApp();
  const hc = await importSample(env);
  const left = hc.el.paneLeft;
  const right = hc.el.paneRight;

  left.scrollTop = 88;
  left.dispatch(makeEvent("scroll"));
  assert.equal(right.scrollTop, 88, "target mirrors source");

  // The mirrored assignment fires the target's own scroll handler. It must
  // be suppressed while a sync frame is in flight.
  right.dispatch(makeEvent("scroll"));
  assert.equal(left.scrollTop, 88, "source must not be overwritten by echo");

  await new Promise((resolve) => setTimeout(resolve, 0));
  right.scrollTop = 140;
  right.dispatch(makeEvent("scroll"));
  assert.equal(left.scrollTop, 140, "sync resumes after the frame drains");
});

test("closing viewer restores prior theme and focus", async () => {
  const env = loadApp();
  await importSample(env);
  const doc = env.document;
  doc.documentElement.setAttribute("data-theme", "light");
  const originalFocus = new StubElement("button");
  doc.activeElement = originalFocus;
  doc.getElementById("btn-import").dispatch(makeEvent("click"));
  assert.equal(doc.getElementById("import-dialog").open, true);

  env.themeButtons[2].dispatch(makeEvent("click"));
  assert.equal(doc.documentElement.getAttribute("data-theme"), "hc");

  // Esc closes and restores the light theme plus original focus.
  doc.dispatch(makeEvent("keydown", { key: "Escape", preventDefault() {} }));
  assert.equal(doc.documentElement.getAttribute("data-theme"), "light", "theme restored");
  assert.equal(doc.activeElement, originalFocus, "focus restored");
});

test("repeated import reuses the original business result", async () => {
  const env = loadApp();
  const hc = await importSample(env);
  const firstRows = hc.state.rows;

  // Replay with different text but the same importId.
  env.form.elements.rightText.value = "totally different";
  env.form.dispatch(makeEvent("submit", { preventDefault() {} }));
  await new Promise((resolve) => env.sandbox.setTimeout(resolve, 0));

  assert.equal(hc.state.rows, firstRows, "original result object reused, not recomputed");
  assert.equal(hc.el.replayNote.hidden, false);
  assert.match(hc.el.replayNote.textContent, /复用原业务结果/);
  const lastCall = env.fetchCalls[env.fetchCalls.length - 1];
  assert.ok(lastCall.url.endsWith("/imports"));
});
