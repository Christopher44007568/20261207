import { DomFocusRelay } from "../src/dom-relay.js";

const documentRef = globalThis.document;
const log = documentRef.getElementById("log");

const relay = new DomFocusRelay(documentRef, { initialFocusId: "btn-filter" });
relay.beginRun("demo-run-1");

function writeLog(line) {
  log.textContent += `${new Date().toLocaleTimeString()}  ${line}\n`;
}

function renderControls(containerId, controls) {
  const host = documentRef.getElementById(containerId);
  host.querySelectorAll("[data-focus-id]").forEach((node) => node.remove());
  for (const control of controls) {
    const node = documentRef.createElement(
      control.kind === "textbox" ? "input" : control.kind === "link" ? "a" : "button",
    );
    node.setAttribute("data-focus-id", control.id);
    node.textContent = control.label;
    if (node.tagName === "INPUT") {
      node.placeholder = control.label;
    } else {
      node.href = "#";
    }
    host.appendChild(node);
  }
}

function snapshotRegions() {
  const read = (regionId) => [
    ...documentRef.querySelectorAll(`#${regionId} [data-focus-id]`),
  ].map((node) => ({
    id: node.getAttribute("data-focus-id"),
    kind: node.tagName === "INPUT" ? "textbox" : "button",
    label: node.textContent || node.placeholder,
    focusable: true,
    regionId,
  }));
  return [
    { id: "results", kind: "list", priority: 1, order: 1,
      fallbackId: "results-container", controls: read("region-results") },
    { id: "side", kind: "panel", priority: 2, order: 2,
      fallbackId: "side-container", controls: read("region-side") },
    { id: "form", kind: "form", priority: 3, order: 3,
      fallbackId: "form-container", controls: read("region-form") },
  ];
}

function dispatch(op, triggerId, mutate, updatedRegions) {
  const before = snapshotRegions();
  const previousFocusId = documentRef.activeElement?.getAttribute("data-focus-id")
    ?? relay.relay.focusId;
  mutate();
  const after = snapshotRegions();
  const decision = relay.apply({
    runId: relay.relay.activeRunId,
    op,
    triggerId,
    updatedRegions,
    previousFocusId,
    regionsBefore: before,
    regionsAfter: after,
  });
  writeLog(`${op} -> ${decision.behavior} -> 焦点=${decision.focusId}；${decision.announce}`);
}

renderControls("results-controls", [
  { id: "result-1", kind: "button", label: "结果条目 1" },
  { id: "result-2", kind: "button", label: "结果条目 2" },
]);
renderControls("side-controls", [
  { id: "side-a", kind: "button", label: "筛选项 A" },
  { id: "side-b", kind: "button", label: "筛选项 B" },
]);
renderControls("form-controls", [
  { id: "form-name", kind: "textbox", label: "名称输入框" },
]);

documentRef.getElementById("btn-filter").addEventListener("click", () => {
  dispatch("filter", "btn-filter", () => {
    renderControls("results-controls", [
      { id: "result-1", kind: "button", label: "筛选后的结果条目 1" },
      { id: "result-3", kind: "button", label: "筛选后的结果条目 3" },
    ]);
  }, ["results"]);
});

documentRef.getElementById("btn-save").addEventListener("click", () => {
  dispatch("save_failed", "btn-save", () => {}, ["results"]);
});

documentRef.getElementById("btn-next").addEventListener("click", () => {
  dispatch("next_page", "btn-next", () => {
    renderControls("results-controls", [
      { id: "result-4", kind: "button", label: "第 2 页结果 4" },
      { id: "result-5", kind: "button", label: "第 2 页结果 5" },
    ]);
  }, ["results"]);
});

documentRef.getElementById("btn-retarget").addEventListener("click", () => {
  const runId = relay.beginRun(`demo-run-${Date.now()}`);
  writeLog(`开始新的独立运行身份：${runId}`);
  dispatch("switch_run", "btn-retarget", () => {
    renderControls("form-controls", [
      { id: "form-name", kind: "textbox", label: "切换后的名称输入框" },
      { id: "form-email", kind: "textbox", label: "邮箱输入框" },
    ]);
  }, ["form"]);
});

documentRef.getElementById("btn-remove").addEventListener("click", () => {
  dispatch("remove_control", "btn-remove", () => {
    const current = documentRef.activeElement?.getAttribute("data-focus-id");
    documentRef.querySelectorAll(`[data-focus-id="${current}"]`).forEach((node) => {
      if (!node.id?.startsWith("btn-")) {
        node.remove();
      }
    });
  }, ["results", "side", "form"]);
});
