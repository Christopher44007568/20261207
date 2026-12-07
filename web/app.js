import {
  CAPABILITIES,
  CAPABILITY_BY_ID,
  SIMULATION_OUTCOMES,
  STATUS,
  STATUS_META,
} from "./js/definitions.js";
import {
  CapabilityStore,
  GuidePreferences,
  TransactionScope,
  createPageIdentity,
} from "./js/capability-store.js";
import { CapabilityGuideController } from "./js/guide-controller.js";
import { NativeCapabilityAdapter } from "./js/native-adapter.js";
import {
  HybridCapabilityAdapter,
  PermissionSimulatorClient,
} from "./js/simulator-client.js";

const ICONS = {
  clipboard: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="12" height="16" rx="2"/><path d="M9 5V3.8h6V5M9 10h6M9 14h6M9 18h4"/></svg>`,
  bell: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 7-2.5 7-2.5 9h17C20.5 16 18 16 18 9Z"/><path d="M10 21h4"/></svg>`,
  expand: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/><path d="m4 4 5 5m11-5-5 5M4 20l5-5m11 5-5-5"/></svg>`,
  compass: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m15 9-2 4-4 2 2-4Z"/><circle cx="12" cy="12" r=".8"/></svg>`,
};

const dom = {
  grid: document.querySelector("#capabilityGrid"),
  pageIdentity: document.querySelector("#pageIdentity"),
  guidePanel: document.querySelector("#guidePanel"),
  closeGuide: document.querySelector("#closeGuideButton"),
  reviewGuide: document.querySelector("#reviewGuideButton"),
  refresh: document.querySelector("#refreshButton"),
  availableCount: document.querySelector("#availableCount"),
  legendAvailable: document.querySelector("#legendAvailable"),
  legendPending: document.querySelector("#legendPending"),
  legendDenied: document.querySelector("#legendDenied"),
  overviewCaption: document.querySelector("#overviewCaption"),
  overviewCard: document.querySelector(".overview-card"),
  undoList: document.querySelector("#undoList"),
  undoCount: document.querySelector("#undoCount"),
  diagnosticBody: document.querySelector("#diagnosticBody"),
  diagnosticBadge: document.querySelector("#diagnosticBadge"),
  simulationOutcome: document.querySelector("#simulationOutcome"),
  simulationDelay: document.querySelector("#simulationDelay"),
  simulatorStatus: document.querySelector("#simulatorStatus"),
  environmentTag: document.querySelector("#environmentTag"),
  toastStack: document.querySelector("#toastStack"),
};

const pageIdentity = createPageIdentity();
const store = new CapabilityStore();
const preferences = new GuidePreferences(
  safeStorage(),
  pageIdentity.pageKey,
);
const nativeAdapter = new NativeCapabilityAdapter();
const simulatorClient = new PermissionSimulatorClient();
const adapter = new HybridCapabilityAdapter(nativeAdapter, simulatorClient);
const controller = new CapabilityGuideController({
  store,
  adapter,
  pageIdentity,
});
const guideSession = new TransactionScope({
  pageId: pageIdentity.id,
  name: "capability-guide-session",
});

let latestDiagnosticOperation = null;
let simulationOnline = false;
let refreshInFlight = false;
let focusStage = null;

function safeStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function shortIdentity(value) {
  return value.length > 16 ? `${value.slice(0, 7)}…${value.slice(-5)}` : value;
}

function statusLabel(status) {
  return STATUS_META[status]?.label ?? status;
}

function operationFor(capabilityId) {
  return controller
    .operations()
    .find((operation) => operation.capabilityId === capabilityId);
}

function renderAllCards() {
  dom.grid.innerHTML = CAPABILITIES.map((capability) => {
    const item = store.get(capability.id);
    return cardMarkup(capability, item);
  }).join("");
  renderSummary(store.snapshot());
  renderUndoList();
}

function cardMarkup(capability, item) {
  const operation = operationFor(capability.id);
  const isAvailable = item.status === STATUS.AVAILABLE;
  const isDenied = item.status === STATUS.DENIED;
  const isPending = item.status === STATUS.PENDING;
  const action = isAvailable
    ? `<button class="button secondary" type="button" disabled>已获得能力</button>`
    : isDenied
      ? `<button class="button secondary" type="button" data-action="alternative">使用替代入口</button>`
      : operation
        ? `<button class="button secondary" type="button" disabled>等待浏览器确认</button>`
        : `<button class="button primary" type="button" data-action="request">申请${capability.title}</button>`;
  const undo = operation
    ? `<button class="button ghost danger-ghost" type="button" data-action="undo" data-operation="${operation.id}">撤销</button>`
    : "";

  return `
    <article class="capability-card" id="cap-${capability.id}" data-capability="${capability.id}" data-status="${item.status}" style="--accent: var(--${capability.accent})">
      <div class="card-top">
        <span class="capability-icon">${ICONS[capability.icon]}</span>
        <span class="status-pill ${item.status}" data-role="status">${statusLabel(item.status)}</span>
      </div>
      <div class="card-title-row">
        <h3>${capability.title}</h3>
        <span>${capability.english}</span>
      </div>
      <p class="card-description">${capability.description}</p>
      <div class="availability" data-role="availability">
        <span class="availability-icon">›</span>
        <span>${escapeHTML(item.reason || "正在检测当前能力")}</span>
      </div>
      <div class="steps">
        ${capability.steps.map((step, index) => `
          <div class="step" data-step="${index + 1}">
            <b>${step.title}</b>${step.detail}
          </div>
        `).join("")}
      </div>
      <div class="card-footer">
        <div class="card-action">${action}</div>
        ${undo}
      </div>
      ${alternativeMarkup(capability, isDenied || Boolean(operation?.timedOut))}
      ${fallbackMarkup(capability)}
    </article>
  `;
}

function alternativeMarkup(capability, visible) {
  return `
    <div class="alternative ${visible ? "visible" : ""}" ${visible ? "" : "hidden"} data-role="alternative">
      <div class="alternative-copy">
        <b>${capability.alternative.title}</b>
        <span>${capability.alternative.detail}</span>
      </div>
      <button class="alternative-action" type="button" data-action="alternative">${capability.alternative.button}</button>
    </div>
  `;
}

function fallbackMarkup(capability) {
  if (capability.id === "clipboard") {
    return `
      <div class="inline-fallback" data-role="fallback">
        <div class="fallback-field">
          <input type="text" data-fallback-input placeholder="把文本粘贴到这里，再按回车接收" aria-label="手动粘贴内容" />
          <button type="button" data-action="receive-paste">接收</button>
        </div>
      </div>
    `;
  }
  if (capability.id === "orientation") {
    return `
      <div class="inline-fallback" data-role="fallback">
        <div class="pointer-demo" data-pointer-demo>
          <span>在框内拖动指针替代设备方向</span>
          <i></i>
        </div>
      </div>
    `;
  }
  if (capability.id === "notifications") {
    return `
      <div class="inline-fallback" data-role="fallback">
        <div class="reminder-slot">
          <i aria-hidden="true"></i>
          <span>站内提醒已就位：任务完成或需要处理时，会固定显示在这里。</span>
        </div>
      </div>
    `;
  }
  return "";
}

function renderCard(item) {
  const capability = CAPABILITY_BY_ID[item.capabilityId];
  if (!capability) return;
  const current = document.querySelector(`#cap-${item.capabilityId}`);
  const preserveFallback = current?.classList.contains("show-fallback");
  const preserveAlternative = current?.classList.contains("show-alternative");
  const markup = cardMarkup(capability, item);
  if (current) {
    current.outerHTML = markup;
  } else {
    dom.grid.insertAdjacentHTML("beforeend", markup);
  }
  const card = document.querySelector(`#cap-${item.capabilityId}`);
  card?.classList.toggle("show-fallback", Boolean(preserveFallback));
  card?.classList.toggle("show-alternative", Boolean(preserveAlternative));
}

function renderSummary(items) {
  const counts = { available: 0, pending: 0, denied: 0 };
  for (const item of items) counts[item.status] = (counts[item.status] || 0) + 1;
  dom.availableCount.textContent = counts.available;
  dom.legendAvailable.textContent = counts.available;
  dom.legendPending.textContent = counts.pending;
  dom.legendDenied.textContent = counts.denied;
  dom.overviewCard.style.setProperty(
    "--available-deg",
    `${(counts.available / CAPABILITIES.length) * 360}deg`,
  );
  if (counts.denied > 0) {
    dom.overviewCaption.textContent = `${counts.denied} 项已拒绝；替代入口已就绪，不会再次弹窗。`;
  } else if (counts.available === CAPABILITIES.length) {
    dom.overviewCaption.textContent = "四项能力均可用，页面身份与事务监听均在当前会话内。";
  } else {
    dom.overviewCaption.textContent = "逐项申请更清晰；每项变化只影响自己的状态。";
  }
}

function renderUndoList() {
  const operations = controller.operations().filter((operation) => operation.undoable);
  dom.undoCount.textContent = `${operations.length} 项`;
  if (operations.length === 0) {
    dom.undoList.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon" aria-hidden="true">↺</span>
        <p>尚无待确认操作</p>
        <small>申请进入等待后，即使继续操作也会保留在这里。</small>
      </div>
    `;
    return;
  }
  dom.undoList.innerHTML = operations.map((operation) => {
    const capability = CAPABILITY_BY_ID[operation.capabilityId];
    return `
      <div class="undo-item">
        <span class="undo-token">${operation.timedOut ? "!" : "…"}</span>
        <div class="undo-copy">
          <b>${capability.title} · ${operation.timedOut ? "等待超时" : "等待确认"}</b>
          <span>事务 ${escapeHTML(shortIdentity(operation.transactionId))} · 页面 ${escapeHTML(shortIdentity(operation.pageId))}</span>
        </div>
        <button class="undo-button" type="button" data-action="undo" data-operation="${operation.id}">撤销申请</button>
      </div>
    `;
  }).join("");
}

function renderDiagnostics(operation) {
  latestDiagnosticOperation = operation;
  const branches = operation?.diagnostic || [];
  dom.diagnosticBadge.textContent = operation
    ? `${operation.timedOut ? "超时" : "失败"} · ${branches.length} 分支`
    : "待命中";
  if (!operation || branches.length === 0) {
    dom.diagnosticBody.innerHTML = `
      <div class="diagnostic-empty">
        <div class="code-lines" aria-hidden="true">
          <span></span><span></span><span></span>
        </div>
        <p>超时后会列出最可能的失败分支，方便对照监听器、页面身份与用户手势。</p>
      </div>
    `;
    return;
  }
  dom.diagnosticBody.innerHTML = `
    <div class="branch-list">
      ${branches.map((branch) => `
        <article class="branch">
          <header><code>${escapeHTML(branch.code || "unknown")}</code></header>
          <p>${escapeHTML(branch.likelyCause || "等待补充诊断信息")}</p>
          <p>${escapeHTML(branch.nextCheck || "")}</p>
          ${branch.probe ? `<span class="probe">${escapeHTML(branch.probe)}</span>` : ""}
        </article>
      `).join("")}
    </div>
  `;
}

function showToast(title, detail, tone = "success", timeoutMs = 5200) {
  const toast = document.createElement("div");
  toast.className = `toast ${tone}`;
  toast.innerHTML = `
    <div class="toast-copy">
      <b>${escapeHTML(title)}</b>
      <span>${escapeHTML(detail)}</span>
    </div>
    <button type="button" aria-label="关闭提示">×</button>
  `;
  const remove = () => toast.remove();
  toast.querySelector("button").addEventListener("click", remove);
  dom.toastStack.append(toast);
  setTimeout(remove, timeoutMs);
}

function escapeHTML(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function requestCapability(capabilityId) {
  const item = store.get(capabilityId);
  const capability = CAPABILITY_BY_ID[capabilityId];
  if (item?.status === STATUS.DENIED) {
    openAlternative(capabilityId);
    return;
  }
  if (item?.status === STATUS.AVAILABLE) {
    showToast(`${capability.title}已经可用`, "无需再次申请，状态变化只会更新这一项。", "success");
    return;
  }
  try {
    const result = await controller.request(capabilityId);
    if (result.code === "already_pending") {
      showToast("申请仍在等待确认", "原事务保持可撤销，不会再次触发权限弹窗。", "warning");
      return;
    }
    if (result.code === "timeout") {
      showToast(
        `${capability.title}等待超时`,
        "申请仍保留在撤销栏；失败分支候选已写入下方诊断面板。",
        "warning",
      );
      return;
    }
    if (result.code === "failed") {
      openAlternative(capabilityId);
      return;
    }
    if (result.code === "stale") {
      showToast("旧页面结果已丢弃", "页面身份与申请事务不再匹配。", "danger");
    }
  } catch (error) {
    console.error("Permission request failed", error);
    showToast("申请未完成", error.message || "请稍后再试或使用替代入口。", "danger");
  }
}

function undoOperation(operationId) {
  const result = controller.undo(operationId);
  if (!result.ok) {
    showToast("无法撤销", "该操作已确认或已结束。", "danger");
    return;
  }
  const capability = CAPABILITY_BY_ID[result.operation.capabilityId];
  showToast(
    `${capability.title}申请已撤销`,
    "已恢复申请前状态，本次事务的监听器也已回收。",
    "success",
  );
}

function openAlternative(capabilityId) {
  const capability = CAPABILITY_BY_ID[capabilityId];
  if (!capability) return;
  const card = document.querySelector(`#cap-${capabilityId}`);
  card?.classList.add("show-alternative");

  if (capability.alternative.action === "manual-paste") {
    card?.classList.add("show-fallback");
    card?.querySelector("[data-fallback-input]")?.focus();
    showToast("已切换为手动粘贴", "拒绝后不会再次请求权限，按 Ctrl/⌘ + V 即可。", "warning");
    return;
  }
  if (capability.alternative.action === "in-app-reminder") {
    card?.classList.add("show-fallback");
    showToast("站内提醒已开启", "重要状态会留在活动栏，不再依赖系统通知。", "success");
    return;
  }
  if (capability.alternative.action === "focus-mode") {
    openFocusMode();
    return;
  }
  if (capability.alternative.action === "pointer-tilt") {
    card?.classList.add("show-fallback");
    showToast("指针视角已启用", "在卡片内拖动指针即可控制视角，未读取传感器。", "success");
  }
}

function receiveManualPaste(card) {
  const input = card.querySelector("[data-fallback-input]");
  const value = input?.value.trim();
  if (!value) {
    input?.focus();
    showToast("还没有内容", "请先把文本粘贴到输入框。", "warning");
    return;
  }
  input.value = "";
  showToast("已通过替代入口接收", `读取 ${value.length} 个字符，未申请剪贴板权限。`, "success");
}

function openFocusMode() {
  if (focusStage) return;
  focusStage = document.createElement("div");
  focusStage.className = "focus-stage open";
  focusStage.innerHTML = `
    <div>
      <p class="section-kicker">Fallback workspace</p>
      <h2>专注模式</h2>
      <p>这是不依赖全屏权限的沉浸布局。浏览器地址栏仍然可见，按 Esc 或下方按钮即可离开。</p>
      <button class="button secondary" type="button">退出专注模式</button>
    </div>
  `;
  const close = () => {
    focusStage?.remove();
    focusStage = null;
  };
  focusStage.querySelector("button").addEventListener("click", close);
  document.body.append(focusStage);
  document.addEventListener("keydown", escapeCloseFocus, { once: true });

  function escapeCloseFocus(event) {
    if (event.key === "Escape") close();
  }
}

function showGuide() {
  dom.guidePanel.classList.remove("closed");
  dom.guidePanel.querySelector("#guideTitle")?.focus?.();
}

function closeGuide() {
  preferences.dismiss();
  dom.guidePanel.classList.add("closed");
  showToast("引导已关闭", "能力变化只会更新对应卡片，不会自动重新打开引导。", "success");
}

store.subscribe((event) => {
  if (event.type === "capability") {
    renderCard(event.item);
    renderSummary(store.snapshot());
  }
});

controller.subscribe((event) => {
  if (event.type === "operation:started") {
    renderCard(store.get(event.operation.capabilityId));
    renderUndoList();
    return;
  }
  if (event.type === "operation:timeout") {
    renderCard(store.get(event.operation.capabilityId));
    renderUndoList();
    renderDiagnostics(event.operation);
    return;
  }
  if (event.type === "operation:undone" || event.type === "operation:discarded") {
    renderCard(store.get(event.operation.capabilityId));
    renderUndoList();
    if (event.type === "operation:discarded") {
      showToast("旧申请已丢弃", event.reason || "页面身份不再匹配。", "danger");
    }
    return;
  }
  if (event.type === "operation:confirmed") {
    renderCard(store.get(event.operation.capabilityId));
    renderUndoList();
    const capability = CAPABILITY_BY_ID[event.operation.capabilityId];
    if (event.status === STATUS.AVAILABLE) {
      showToast(`${capability.title}已可用`, event.payload?.reason || "浏览器已确认授权。", "success");
    } else {
      showToast(
        `${capability.title}未获授权`,
        "已切换到对应替代入口，本次页面会话不会重复发起该权限申请。",
        "warning",
      );
    }
  }
});

dom.grid.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const card = button.closest(".capability-card");
  if (!card) return;
  const capabilityId = card.dataset.capability;
  const action = button.dataset.action;
  if (action === "request") {
    void requestCapability(capabilityId);
  } else if (action === "undo") {
    undoOperation(button.dataset.operation);
  } else if (action === "alternative") {
    openAlternative(capabilityId);
  } else if (action === "receive-paste") {
    receiveManualPaste(card);
  }
});

dom.grid.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  const input = event.target.closest("[data-fallback-input]");
  if (!input) return;
  receiveManualPaste(input.closest(".capability-card"));
});

dom.grid.addEventListener("pointermove", (event) => {
  const stage = event.target.closest("[data-pointer-demo]");
  if (!stage) return;
  const bounds = stage.getBoundingClientRect();
  const indicator = stage.querySelector("i");
  if (!indicator) return;
  const x = Math.max(8, Math.min(bounds.width - 8, event.clientX - bounds.left));
  const y = Math.max(8, Math.min(bounds.height - 8, event.clientY - bounds.top));
  indicator.style.left = `${x}px`;
  indicator.style.top = `${y}px`;
});

dom.undoList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action='undo'][data-operation]");
  if (button) undoOperation(button.dataset.operation);
});

dom.closeGuide.addEventListener("click", closeGuide);
dom.reviewGuide.addEventListener("click", showGuide);
dom.refresh.addEventListener("click", () => {
  void refreshCapabilities(true);
});
dom.simulationOutcome.addEventListener("change", async () => {
  const outcome = dom.simulationOutcome.value;
  const delay = Number(dom.simulationDelay.value);
  adapter.setSimulation(outcome || null, delay);
  dom.environmentTag.textContent = outcome
    ? `模拟联调 · ${SIMULATION_OUTCOMES.find((item) => item.value === outcome)?.label ?? outcome}`
    : "真实浏览器检测";
  if (outcome === "timeout") {
    const capabilityId = "notifications";
    try {
      const result = await simulatorClient.failureBranches(capabilityId);
      renderDiagnostics({
        timedOut: true,
        diagnostic: result.failureBranches || [],
      });
      dom.diagnosticBadge.textContent = "超时预案 · 候选分支";
    } catch {
      renderDiagnostics(null);
    }
  } else {
    renderDiagnostics(latestDiagnosticOperation?.timedOut ? latestDiagnosticOperation : null);
  }
});
dom.simulationDelay.addEventListener("change", () => {
  adapter.setSimulation(dom.simulationOutcome.value || null, Number(dom.simulationDelay.value));
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !dom.guidePanel.classList.contains("closed")) {
    closeGuide();
  }
});

async function refreshCapabilities(notify = false) {
  if (refreshInFlight) return;
  refreshInFlight = true;
  dom.refresh.disabled = true;
  try {
    await controller.refresh();
    if (notify) {
      showToast("已重新检测", "仅发生变化的单项会更新，待确认操作保持不变。", "success");
    }
  } finally {
    refreshInFlight = false;
    dom.refresh.disabled = false;
  }
}

async function probeSimulator() {
  try {
    const health = await simulatorClient.health();
    simulationOnline = Boolean(health.ok);
    dom.simulatorStatus.classList.add("online");
    dom.simulatorStatus.querySelector("span").textContent = "Go 模拟器在线";
  } catch {
    simulationOnline = false;
    dom.simulatorStatus.classList.add("offline");
    dom.simulatorStatus.querySelector("span").textContent = "Go 模拟器离线";
    dom.simulationOutcome.disabled = true;
  }
}

function seedSimulationOptions() {
  dom.simulationOutcome.insertAdjacentHTML(
    "beforeend",
    SIMULATION_OUTCOMES.map(
      (item) => `<option value="${item.value}">${item.label}</option>`,
    ).join(""),
  );
}

function disposePageTransactions() {
  controller.dispose("page_hidden");
  guideSession.dispose("page_hidden");
}

async function initialize() {
  dom.pageIdentity.textContent = shortIdentity(pageIdentity.id);
  dom.pageIdentity.title = `${pageIdentity.id} · ${pageIdentity.href}`;
  seedSimulationOptions();
  nativeAdapter.observe(store, guideSession);
  renderAllCards();
  renderUndoList();
  renderDiagnostics(null);
  if (preferences.isDismissed()) {
    dom.guidePanel.classList.add("closed");
  }
  void probeSimulator();
  void refreshCapabilities(false);
  window.addEventListener("pagehide", disposePageTransactions, { once: true });
}

initialize().catch((error) => {
  console.error("Capability guide initialization failed", error);
  showToast("初始化失败", "页面仍可查看，但能力检测未完成。", "danger");
});
