import { api } from "./api.js";
import { createStore } from "./store.js";
import { createView } from "./ui.js";

const app = document.querySelector("#app");
const render = createView(app);
const store = createStore((state) => render(state));
const state = store.state;

let sessionRequest = 0;

async function bootstrap() {
  try {
    const payload = await api.scenarios();
    state.scenarios = payload.scenarios || [];
    state.activeScenarioId = payload.active || "steady";
    state.ready = true;
    store.notify();
    await startNewSession("catalog", "初始化会话");
  } catch (error) {
    store.setNotice({
      tone: "error",
      title: "无法连接 Mock API",
      text: error?.message || "请确认 Go 服务已启动。",
    });
    store.log("error", "引导失败", error?.message || "unknown");
  }
}

async function startNewSession(pageId, reason, options = {}) {
  const request = ++sessionRequest;
  if (options.prepare !== false) {
    store.prepareNewSession(pageId, reason);
  }
  const requestedGeneration = state.generation;
  try {
    const session = await api.createSession(pageId, reason);
    if (request !== sessionRequest || requestedGeneration !== state.generation) {
      store.log("late", "过期会话响应已丢弃", session.id);
      return;
    }
    store.installSession(session);
    store.setBusy(false);
    store.setNotice({
      tone: "success",
      title: "隔离会话已就绪",
      text: `${session.id} · ${pageId}`,
    });
  } catch (error) {
    if (request !== sessionRequest) return;
    store.sessionFailed(error);
    store.setBusy(false);
  }
}

async function switchPage(pageId) {
  if (state.busy || state.loadingSession || pageId === state.pageId) return;
  store.setBusy(true);
  await startNewSession(pageId, "页面切换");
}

async function retest() {
  if (state.busy || state.loadingSession) return;
  store.setBusy(true);
  await startNewSession(state.pageId, "手动重测");
}

async function switchScenario(scenarioId) {
  if (state.busy || state.loadingSession || scenarioId === state.activeScenarioId) return;
  const previous = state.activeScenarioId;
  const request = ++sessionRequest;
  store.setBusy(true);
  store.prepareNewSession(state.pageId, "场景切换");
  const requestedGeneration = state.generation;
  try {
    await api.selectScenario(scenarioId);
    if (request !== sessionRequest || requestedGeneration !== state.generation) return;
    store.setScenarioSelection(scenarioId);
    store.notify();
    const session = await api.createSession(state.pageId, "场景切换");
    if (request !== sessionRequest || requestedGeneration !== state.generation) {
      store.log("late", "场景会话响应已丢弃", session.id);
      return;
    }
    store.installSession(session);
    store.setBusy(false);
  } catch (error) {
    if (request !== sessionRequest) return;
    store.setScenarioSelection(previous);
    store.sessionFailed(error);
    store.setBusy(false);
  }
}

async function captureInteraction(kind, target) {
  if (!state.session || state.loadingSession || state.busy) return;
  const scenario = store.activeScenario();
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const id = `int-${state.generation}-${state.sequence}-${randomFragment()}`;
  const round = store.beginRound("开始新一轮交互");
  const record = store.addCapture({
    id,
    kind,
    target,
    startedAt,
    clientLatencyMs: performance.now() - started,
  });

  round.requestFrame(() => {});
  round.requestFrame(() => {});
  round.setTimeout(() => {}, Math.max(160, scenario?.latencyMs || 500));

  try {
    const result = await api.capture(
      {
        sessionId: record.sessionId,
        pageId: record.pageId,
        interactionId: id,
        kind,
        target,
        roundId: record.roundId,
        startedAt,
        clientLatencyMs: performance.now() - started,
      },
      round.controller.signal,
    );
    if (round.released) {
      store.log("late", "已释放轮次的响应被拦截", id);
      return;
    }
    const accepted = store.receiveResult(id, result);
    if (accepted) applyVisualEvidence(result);
  } catch (error) {
    store.failCapture(id, error);
  }
}

function applyVisualEvidence(result) {
  const stage = document.querySelector(".demo-surface");
  const card = document.getElementById("captureCard");
  if (!stage || !card) return;
  if (result.effects?.layoutShiftPx > 0) {
    stage.classList.remove("shifted");
    void stage.offsetWidth;
    stage.classList.add("shifted");
    const timer = state.round?.setTimeout(() => stage.classList.remove("shifted"), 620);
    if (!timer) {
      window.setTimeout(() => stage.classList.remove("shifted"), 620);
    }
  }
  if (result.effects?.longTaskMs > 0) {
    card.classList.add("is-blocked");
    const timer = state.round?.setTimeout(() => card.classList.remove("is-blocked"), 480);
    if (!timer) {
      window.setTimeout(() => card.classList.remove("is-blocked"), 480);
    }
  }
}

async function cancelTask(record) {
  if (!record) return;
  const wasCapturing = record.status === "capturing";
  const canceled = store.cancelCapture(record.id);
  if (!canceled) return;
  if (wasCapturing) {
    try {
      await api.cancel(record.sessionId, record.id);
    } catch (error) {
      store.log("error", "取消回执失败", error?.message || "unknown");
      store.notify();
    }
  }
}

function handleAction(element) {
  const action = element.dataset.action;
  if (action === "page") {
    switchPage(element.dataset.page);
    return;
  }
  if (action === "retest") {
    retest();
    return;
  }
  if (action === "scenario") {
    switchScenario(element.dataset.scenarioId);
    return;
  }
  if (action === "capture") {
    captureInteraction(element.dataset.kind, element.dataset.target);
    return;
  }
  const record = store.findRecord(element.dataset.id);
  if (action === "cancel") cancelTask(record);
  if (action === "pin") store.pinCapture(element.dataset.id);
  if (action === "confirm") store.confirmCapture(element.dataset.id);
}

app.addEventListener("click", (event) => {
  const element = event.target.closest("[data-action]");
  if (!element || element.disabled) return;
  if (element.dataset.action === "capture" && event.detail === 0) return;
  handleAction(element);
});

app.addEventListener("keydown", (event) => {
  const button = event.target.closest('[data-action="capture"]');
  if (!button || button.disabled) return;
  if (!["Enter", " ", "Spacebar"].includes(event.key) || event.repeat) return;
  event.preventDefault();
  handleAction(button);
});

window.addEventListener("beforeunload", () => {
  store.releaseRound("页面卸载");
});

function randomFragment() {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replaceAll("-", "").slice(0, 6);
  }
  return Math.random().toString(36).slice(2, 8);
}

window.__janklens = {
  state,
  store,
  actions: { captureInteraction, switchPage, retest, switchScenario },
};
render(state);
bootstrap();
