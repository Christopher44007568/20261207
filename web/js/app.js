// Focus Outline Theme Editor — application orchestrator.
import { api } from "./api.js";
import { announce } from "./announcer.js";
import { createStage } from "./stage.js";
import { buildCompareGrid } from "./compare.js";
import { createRoundController } from "./round-panel.js";
import { createImportDialog, downloadThemeFile } from "./import-dialog.js";
import { defaultTheme, cloneTheme, MODES, SECTIONS } from "./theme-model.js";
import { el } from "./dom.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const state = {
  catalog: null,
  published: defaultTheme(),
  draft: cloneTheme(defaultTheme()),
  activeMode: "light",
  scopeSection: "buttons",
};

let stage = null;
let compare = null;
let roundController = null;
let importDialog = null;

function toast(message, kind = "info", ttl = 4600) {
  const stack = $("#toast-stack");
  const node = el("div", { class: `toast toast--${kind}`, role: kind === "error" ? "alert" : "status", "data-testid": "toast", "data-kind": kind }, [
    el("span", { class: "toast-icon", "aria-hidden": "true", text: kind === "error" ? "✕" : kind === "success" ? "✓" : "i" }),
    el("span", { class: "toast-message", text: message }),
  ]);
  stack.appendChild(node);
  setTimeout(() => { node.classList.add("toast--leave"); setTimeout(() => node.remove(), 260); }, ttl);
}

function setServerStatus(ok, text) {
  const node = $('[data-testid="server-status"]');
  node.dataset.state = ok ? "ok" : "error";
  node.textContent = text || (ok ? "Go mock server 已连接" : "Go mock server 连接失败");
}

function versionLabel() { return `v${state.published.version}`; }

// Apply the current mode to the stage: the selected scope section shows the
// draft (scoped preview); every other section keeps the published source.
function applyModeToStage() {
  if (!stage) return;
  stage.setMode(state.activeMode);
  for (const section of SECTIONS) {
    if (section.id === state.scopeSection) {
      stage.applySpecToSection(section.id, state.draft.outlines[state.activeMode], `${versionLabel()}·草稿`);
    } else {
      stage.applySpecToSection(section.id, state.published.outlines[state.activeMode], versionLabel());
    }
  }
}

function syncAllFromPublished() {
  $('[data-testid="theme-version"]').textContent = `主题 ${versionLabel()}`;
  $('[data-testid="draft-source"]').textContent = versionLabel();
  applyModeToStage();
  if (compare) compare.syncTheme(state.published);
  syncTokenControls();
}

function syncTokenControls() {
  const spec = state.draft.outlines[state.activeMode];
  const color = $("#token-color");
  color.value = spec.color.length === 7 ? spec.color : "#0969da";
  $('[data-testid="token-color-value"]').textContent = spec.color;
  $("#token-width").value = String(spec.width);
  $('[data-testid="token-width-value"]').textContent = `${spec.width}px`;
  $("#token-style").value = spec.style;
  $("#token-offset").value = String(spec.offset);
  $('[data-testid="token-offset-value"]').textContent = `${spec.offset}px`;
  const mode = MODES.find((m) => m.id === state.activeMode);
  $("#mode-label").textContent = mode.label;
  $$("[data-mode-tab]").forEach((btn) => {
    const active = btn.dataset.modeTab === state.activeMode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}

function setActiveMode(modeId) {
  if (!MODES.some((m) => m.id === modeId)) return;
  state.activeMode = modeId;
  syncTokenControls();
  applyModeToStage();
  announce(`切换到${MODES.find((m) => m.id === modeId).label}环境编辑`);
}

function setScopeSection(sectionId) {
  if (!SECTIONS.some((s) => s.id === sectionId)) return;
  state.scopeSection = sectionId;
  $$("[data-section-scope]").forEach((btn) => {
    const active = btn.dataset.sectionScope === sectionId;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  $("#scope-label").textContent = SECTIONS.find((s) => s.id === sectionId).label;
  applyModeToStage();
}

// Token input → update draft, then patch ONLY the target scope section.
function onTokenInput(token, value) {
  const spec = state.draft.outlines[state.activeMode];
  if (token === "color") spec.color = value;
  if (token === "width" || token === "offset") spec[token] = Number(value);
  if (token === "style") spec.style = value;
  $('[data-testid="token-color-value"]').textContent = spec.color;
  $('[data-testid="token-width-value"]').textContent = `${spec.width}px`;
  $('[data-testid="token-offset-value"]').textContent = `${spec.offset}px`;
  $('[data-testid="draft-source"]').textContent = `${versionLabel()}·草稿`;
  stage.applySpecToSection(state.scopeSection, spec, `${versionLabel()}·草稿`);
}

async function handlePublish() {
  const candidate = cloneTheme(state.draft);
  candidate.version = state.published.version + 1;
  candidate.updatedAt = new Date().toISOString();
  const { validateTheme } = await import("./theme-model.js");
  const result = validateTheme(candidate);
  if (!result.ok) {
    toast(`发布被拦截：${result.errors[0].message}（${result.errors[0].coordinate}）`, "error");
    return;
  }
  try {
    const res = await api.publishTheme(candidate);
    state.published = res.theme;
    state.draft = cloneTheme(res.theme);
    syncAllFromPublished();
    toast(`已发布 ${versionLabel()}：普通页面与三环境对比同步新主题`, "success");
    announce(`主题已发布为 ${versionLabel()}`);
  } catch (err) {
    toast(`发布失败，旧版本保持不变：${err.reason || err.message}`, "error");
    announce("发布失败，旧主题保持不变", { assertive: true });
  }
}

// Atomic import: no UI/theme mutation until the Go server commits. On any
// failure the snapshots are restored and the preview is re-synced to old values.
async function handleImport(doc) {
  const publishedSnapshot = cloneTheme(state.published);
  const draftSnapshot = cloneTheme(state.draft);
  try {
    const res = await api.importTheme(doc);
    if (!res.applied) throw new Error(res.message || "导入未应用");
    state.published = res.theme;
    state.draft = cloneTheme(res.theme);
    syncAllFromPublished();
    toast(`导入成功：主题 ${versionLabel()} 已原子替换，全部分区同步`, "success", 6000);
    announce(`导入成功，当前主题版本 ${versionLabel()}`);
    return { ok: true };
  } catch (err) {
    state.published = publishedSnapshot;
    state.draft = draftSnapshot;
    syncAllFromPublished();
    const errors = err.body?.fieldErrors?.length
      ? err.body.fieldErrors.map((e) => ({ coordinate: e.coordinate, code: e.code, message: e.message }))
      : [{ coordinate: err.coordinate || "api/theme/import", code: err.code || "IMPORT_FAILED", message: err.reason || err.message }];
    toast(`导入失败，已恢复旧值（${publishedSnapshot.version}）：${errors[0].message}`, "error", 7000);
    announce(`导入失败，已恢复旧主题版本 v${publishedSnapshot.version}`, { assertive: true });
    return { ok: false, errors, message: err.message || "导入失败，旧值已恢复" };
  }
}

function locateDiff(diff) {
  const modeId = diff.source?.mode;
  if (MODES.some((m) => m.id === modeId) && modeId !== state.activeMode) setActiveMode(modeId);
  if (SECTIONS.some((s) => s.id === diff.todo.section) && diff.todo.section !== state.scopeSection) setScopeSection(diff.todo.section);
  const entry = stage.entry(diff.todo.targetId);
  if (entry) {
    stage.focus(diff.todo.targetId);
    entry.ringEl.scrollIntoView({ behavior: "smooth", block: "center" });
    entry.ringEl.classList.remove("diff-locate-flash");
    void entry.ringEl.offsetWidth;
    entry.ringEl.classList.add("diff-locate-flash");
    setTimeout(() => entry.ringEl.classList.remove("diff-locate-flash"), 1800);
  }
  toast(`已定位待办坐标：${diff.todo.coordinate}`, "info");
}

function setupSystemRules() {
  const banner = $('[data-testid="system-rule-banner"]');
  const forced = window.matchMedia("(forced-colors: active)");
  const moreContrast = window.matchMedia("(prefers-contrast: more)");
  const update = () => {
    const active = forced.matches || moreContrast.matches;
    banner.hidden = !active;
    banner.dataset.active = String(active);
  };
  forced.addEventListener?.("change", update);
  moreContrast.addEventListener?.("change", update);
  update();
  window.__foSystemMedia = { forced, moreContrast, update };
}

function buildUiRefs() {
  return {
    objectSelect: $('[data-testid="round-object-select"]'),
    kindInputs: $$("[data-filter-kind]"),
    queryInput: $('[data-testid="round-query"]'),
    faultMode: $('[data-testid="fault-mode"]'),
    delayInput: $('[data-testid="round-delay"]'),
    delayValue: $('[data-testid="round-delay-value"]'),
    runBtn: $('[data-testid="run-round"]'),
    recoverBtn: $('[data-testid="recover-round"]'),
    skipBtn: $('[data-testid="skip-op"]'),
    statusHost: $('[data-testid="round-status-host"]'),
    contextLine: $('[data-testid="round-context"]'),
    ledgerBody: $('[data-testid="ledger-body"]'),
    diffList: $('[data-testid="diff-list"]'),
    recoveryHost: $('[data-testid="recovery-timeline"]'),
    sourceVersion: $('[data-testid="round-source-version"]'),
  };
}

async function init() {
  setupSystemRules();

  $$("[data-mode-tab]").forEach((btn) => btn.addEventListener("click", () => setActiveMode(btn.dataset.modeTab)));
  $$("[data-section-scope]").forEach((btn) => btn.addEventListener("click", () => setScopeSection(btn.dataset.sectionScope)));

  $("#token-color").addEventListener("input", (e) => onTokenInput("color", e.target.value));
  $("#token-width").addEventListener("input", (e) => onTokenInput("width", e.target.value));
  $("#token-offset").addEventListener("input", (e) => onTokenInput("offset", e.target.value));
  $("#token-style").addEventListener("change", (e) => onTokenInput("style", e.target.value));
  $("#occlusion-toggle").addEventListener("change", (e) => {
    stage?.setOccluder(e.target.checked);
    toast(e.target.checked ? "遮挡探针已开启：焦点环可能被悬浮条覆盖" : "遮挡探针已关闭", "info");
  });
  $("#print-check").addEventListener("click", () => window.print());
  $("#publish-theme").addEventListener("click", handlePublish);
  $("#export-theme").addEventListener("click", () => downloadThemeFile(state.draft));

  try {
    const [targetsRes, themeRes] = await Promise.all([api.targets(), api.getTheme()]);
    state.catalog = targetsRes;
    state.published = themeRes.theme;
    state.draft = cloneTheme(state.published);
    setServerStatus(true);
  } catch (err) {
    setServerStatus(false, `Mock server 连接失败：${err.message}`);
    toast(`无法连接 Go mock server：${err.message}。请先运行 go run ./cmd/focus-editor。`, "error", 9000);
    return;
  }

  stage = createStage(state.catalog);
  stage.mount($("#stage-mount"));
  compare = buildCompareGrid($("#compare-mount"));
  syncAllFromPublished();

  roundController = createRoundController({
    ui: buildUiRefs(),
    catalog: state.catalog,
    stage,
    announce,
    getPublished: () => state.published,
    getActiveMode: () => state.activeMode,
    onContextChange: () => {},
    onLocateDiff: locateDiff,
    notify: toast,
  });
  roundController.init("btn-primary");

  importDialog = createImportDialog({
    openBtn: $('[data-testid="import-open"]'),
    dialog: $('[data-testid="import-dialog"]'),
    fileInput: $('[data-testid="import-file"]'),
    pasteArea: $('[data-testid="import-paste"]'),
    errorBox: $('[data-testid="import-error"]'),
    confirmBtn: $('[data-testid="import-confirm"]'),
    cancelBtn: $('[data-testid="import-cancel"]'),
    sampleBtn: $('[data-testid="import-sample"]'),
  }, { onImport: handleImport });

  window.__foEditor = {
    state,
    stage,
    compare,
    getRound: () => roundController?.getRound() || null,
    toast,
    setScopeSection,
    setActiveMode,
    runRound: () => roundController?.run(),
  };
  console.info("[focus-outline] editor ready", state.catalog.catalogVersion);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
