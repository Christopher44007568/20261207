import { LifecycleDiagnostics } from "./diagnostics.js";
import { LifecycleWidget } from "./lifecycle-widget.js";

const pages = [...document.querySelectorAll("[data-page]")];
const tabs = [...document.querySelectorAll("[data-tab]")];
const diagBody = document.querySelector("#diag-rows");
const leakList = document.querySelector("#leak-list");
const logEl = document.querySelector("#event-log");

let currentPageId = null;
let switchSeq = 0;

function log(message) {
  const line = document.createElement("div");
  line.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  logEl.prepend(line);
  while (logEl.children.length > 40) logEl.lastChild.remove();
}

// Page selection lives only in the client. The Go service is never told
// which page is selected, and replaying a timeout never changes it.
export function selectPage(pageId) {
  if (pageId === currentPageId) return;
  const token = ++switchSeq;
  performance.mark(`lc:switch-start:${pageId}`);
  currentPageId = pageId;
  for (const page of pages) {
    const active = page.dataset.page === pageId;
    page.hidden = !active;
    if (active && token === switchSeq) {
      const host = page.querySelector("[data-widget-host]");
      host.replaceChildren(document.createElement("lifecycle-widget"));
    }
  }
  for (const tab of tabs) {
    tab.setAttribute("aria-selected", String(tab.dataset.tab === pageId));
  }
  performance.measure(`lc:switch:${pageId}`, { start: `lc:switch-start:${pageId}` });
  renderDiagnostics();
}

for (const tab of tabs) {
  tab.addEventListener("click", () => selectPage(tab.dataset.tab));
}

// --- rapid switching: old instances must not update the new DOM ---
document.querySelector("#stress-switch").addEventListener("click", async () => {
  const order = ["alpha", "beta", "gamma"];
  for (let i = 0; i < 30; i += 1) {
    selectPage(order[i % order.length]);
    await new Promise((r) => setTimeout(r, 30));
  }
  log("快速切页 30 次完成，检查泄漏…");
  renderDiagnostics();
});

// --- move demo: disconnect+connect synchronously, resources survive ---
document.querySelector("#move-widget").addEventListener("click", () => {
  const widget = document.querySelector("lifecycle-widget");
  const slotA = document.querySelector("[data-widget-host]");
  const slotB = document.querySelector("[data-widget-host-alt]");
  if (!widget || !slotB) return;
  (widget.parentElement === slotA ? slotB : slotA).append(widget);
  log(`移动 ${widget.instanceId}：资源保留，未重新初始化`);
  renderDiagnostics();
});

// --- adopt demo: move the widget into a same-origin iframe document ---
document.querySelector("#adopt-widget").addEventListener("click", () => {
  const widget = document.querySelector("lifecycle-widget");
  const frame = document.querySelector("#adopt-frame");
  if (!widget || !frame?.contentDocument) return;
  const adopted = frame.contentDocument.adoptNode(widget);
  frame.contentDocument.body.append(adopted);
  log(`收养 ${widget.instanceId} 到 iframe 文档（adoptedCallback 清理旧文档资源）`);
  renderDiagnostics();
});

// --- lifecycle-cleaner test: Go service replays one timeout, page stays ---
document.querySelector("#replay-timeout").addEventListener("click", async () => {
  const before = currentPageId;
  const res = await fetch("/api/replay-timeout", { method: "POST" });
  if (!res.ok) {
    log(`重放被拒绝：${await res.text()}`);
    return;
  }
  const evt = await res.json();
  log(`服务端重放 ${evt.id}（页面选择保持 ${before} → ${currentPageId}）`);
  renderDiagnostics();
});

// SSE: the server pushes the replayed timeout; dispatch by instance ownership.
const events = new EventSource("/api/events");
events.addEventListener("timeout-replay", (msg) => {
  const evt = JSON.parse(msg.data);
  const target = LifecycleWidget.registry.get(evt.instanceId);
  const handled = target ? target.handleReplayedTimeout(evt) : false;
  log(
    handled
      ? `重放 ${evt.id} 由存活实例 ${evt.instanceId} 执行`
      : `重放 ${evt.id} 被归属校验拦截（实例已断开）`
  );
  renderDiagnostics();
});

document.querySelector("#leak-check").addEventListener("click", renderDiagnostics);
document.querySelector("#reset-diag").addEventListener("click", () => {
  LifecycleDiagnostics.reset();
  renderDiagnostics();
});

function renderDiagnostics() {
  const alive = new Set(
    [...LifecycleWidget.registry.values()]
      .filter((w) => w.isConnected)
      .map((w) => w.instanceId)
  );
  const summary = LifecycleDiagnostics.summaryByInstance();
  diagBody.replaceChildren(
    ...[...summary.entries()].map(([id, s]) => {
      const tr = document.createElement("tr");
      const state = alive.has(id) ? "存活" : "已断开";
      tr.innerHTML = `<td>${id}</td><td>${state}</td><td>${s.acquired}</td>` +
        `<td>${s.released}</td><td>${s.pending.join(", ") || "无"}</td>`;
      return tr;
    })
  );
  const leaks = LifecycleDiagnostics.leaks(alive);
  leakList.replaceChildren(
    ...(leaks.length
      ? leaks.map((e) => {
          const li = document.createElement("li");
          li.textContent = `${e.instanceId} 未释放 ${e.kind}:${e.label}`;
          return li;
        })
      : [Object.assign(document.createElement("li"), { textContent: "未发现未释放资源 ✅" })])
  );
}

selectPage("alpha");
renderDiagnostics();
