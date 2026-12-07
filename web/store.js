import { pages } from "./format.js";

const MAX_LOGS = 12;
const MAX_ARCHIVES = 8;

export class RoundController {
  constructor(id) {
    this.id = id;
    this.controller = new AbortController();
    this.timers = new Set();
    this.rafIds = new Set();
    this.observers = new Set();
    this.released = false;
    this.startedAt = performance.now();
  }

  setTimeout(callback, delay) {
    const id = window.setTimeout(() => {
      this.timers.delete(id);
      callback();
    }, delay);
    this.timers.add(id);
    return id;
  }

  requestFrame(callback) {
    let id = 0;
    id = window.requestAnimationFrame((timestamp) => {
      this.rafIds.delete(id);
      callback(timestamp);
    });
    this.rafIds.add(id);
    return id;
  }

  release(reason) {
    if (this.released) return 0;
    this.released = true;
    const count = this.timers.size + this.rafIds.size + this.observers.size + 1;
    this.controller.abort();
    this.timers.forEach((id) => window.clearTimeout(id));
    this.rafIds.forEach((id) => window.cancelAnimationFrame(id));
    this.observers.forEach((observer) => observer.disconnect());
    this.timers.clear();
    this.rafIds.clear();
    this.observers.clear();
    return { count, reason };
  }
}

export function createStore(emit) {
  const state = {
    ready: false,
    loadingSession: false,
    scenarios: [],
    activeScenarioId: "steady",
    pageId: "catalog",
    session: null,
    generation: 0,
    sequence: 0,
    round: null,
    records: [],
    archives: [],
    logs: [],
    lastRelease: null,
    notice: null,
    busy: false,
  };

  function notify() {
    emit(state);
  }

  function log(kind, text, detail = "") {
    state.logs.unshift({
      id: `${performance.now()}-${state.logs.length}`,
      at: new Date().toISOString(),
      kind,
      text,
      detail,
    });
    state.logs = state.logs.slice(0, MAX_LOGS);
  }

  function findRecord(interactionId) {
    return state.records.find((record) => record.id === interactionId);
  }

  function activeScenario() {
    return state.scenarios.find((scenario) => scenario.id === state.activeScenarioId);
  }

  function releaseRound(reason) {
    if (!state.round) {
      state.lastRelease = { reason, count: 0, at: new Date().toISOString() };
      return;
    }
    const release = state.round.release(reason);
    state.records.forEach((record) => {
      if (record.roundId === state.round.id && record.status === "capturing") {
        record.status = "superseded";
        record.releasedAt = new Date().toISOString();
      }
    });
    state.round = null;
    state.lastRelease = { ...release, at: new Date().toISOString() };
    log("release", "上轮资源已释放", `${release.count} 个句柄 · ${reason}`);
  }

  function beginRound(reason) {
    releaseRound(reason);
    const id = `round-${state.generation}-${state.sequence}-${performance.now().toFixed(0)}`;
    state.round = new RoundController(id);
    log("round", "新采样轮次已启动", `${id} · ${reason}`);
    return state.round;
  }

  function archiveCurrent(reason) {
    if (!state.session && state.records.length === 0) return;
    const scenario = state.scenarios.find((item) => item.id === state.session?.scenarioId);
    state.archives.unshift({
      sessionId: state.session?.id || "unassigned",
      pageId: state.pageId,
      pageName: pages[state.pageId]?.name || state.pageId,
      scenarioId: state.session?.scenarioId || "unknown",
      scenarioName: scenario?.name || "未知场景",
      reason,
      records: state.records.map((record) => ({ ...record })),
      createdAt: state.session?.createdAt || new Date().toISOString(),
      closedAt: new Date().toISOString(),
    });
    state.archives = state.archives.slice(0, MAX_ARCHIVES);
    log("isolate", "旧分组已冻结", `${state.records.length} 条记录未进入新分组 · ${reason}`);
  }

  function prepareNewSession(pageId, reason) {
    releaseRound("新会话建立前释放");
    archiveCurrent(reason);
    state.records = [];
    state.session = null;
    state.generation += 1;
    state.pageId = pageId;
    state.loadingSession = true;
    state.notice = null;
    notify();
  }

  function installSession(session) {
    state.session = session;
    state.loadingSession = false;
    state.generation += 1;
    log("session", "新会话已建立", `${session.id} · ${pages[session.pageId]?.name || session.pageId}`);
    notify();
  }

  function sessionFailed(error) {
    state.loadingSession = false;
    state.notice = {
      tone: "error",
      title: "会话建立失败",
      text: error?.message || "无法连接 Mock API",
    };
    log("error", "会话建立失败", state.notice.text);
    notify();
  }

  function addCapture(capture) {
    const record = {
      id: capture.id,
      roundId: state.round?.id,
      sessionId: state.session?.id,
      pageId: state.pageId,
      generation: state.generation,
      sequence: state.sequence,
      kind: capture.kind,
      target: capture.target,
      startedAt: capture.startedAt,
      clientLatencyMs: capture.clientLatencyMs,
      status: "capturing",
      pinned: false,
      result: null,
      error: null,
    };
    state.sequence += 1;
    state.records.unshift(record);
    log(
      "capture",
      capture.kind === "keyboard" ? "键盘交互已捕获" : "点击交互已捕获",
      `${capture.target} · ${record.id}`,
    );
    notify();
    return record;
  }

  function receiveResult(interactionId, result) {
    const record = findRecord(interactionId);
    if (!record) {
      log("late", "迟到结果已丢弃", "交互记录已不在当前分组");
      notify();
      return false;
    }
    if (record.status !== "capturing") {
      log("late", "迟到结果已丢弃", `记录状态为 ${record.status}`);
      notify();
      return false;
    }
    if (
      record.sessionId !== state.session?.id ||
      record.pageId !== state.pageId ||
      record.generation !== state.generation
    ) {
      record.status = "superseded";
      log("late", "跨分组结果已隔离", `${record.id} 不属于当前会话`);
      notify();
      return false;
    }
    if (record.pinned || record.result) {
      log("late", "固定记录已拒绝覆盖", record.id);
      notify();
      return false;
    }
    record.result = deepFreeze(result);
    record.status = "awaiting_confirmation";
    log("result", "归因结果已绑定", `${record.target} · rev ${result.revision}`);
    notify();
    return true;
  }

  function failCapture(interactionId, error) {
    const record = findRecord(interactionId);
    if (!record || record.status !== "capturing") return;
    if (error?.name === "AbortError" || record.generation !== state.generation) {
      record.status = "superseded";
      log("late", "已释放的请求没有回写", record.id);
    } else {
      record.status = "error";
      record.error = error?.message || "采样失败";
      log("error", "Mock API 采样失败", record.error);
    }
    notify();
  }

  function cancelCapture(interactionId) {
    const record = findRecord(interactionId);
    if (!record) return null;
    const wasCurrentRound = state.round && record.roundId === state.round.id;
    if (wasCurrentRound && record.status === "capturing") {
      releaseRound("用户取消当前任务");
    }
    record.status = "canceled";
    record.canceledAt = new Date().toISOString();
    log("cancel", "任务已取消", `${record.target} 不会进入完成列表`);
    notify();
    return record;
  }

  function pinCapture(interactionId) {
    const record = findRecord(interactionId);
    if (!record || !record.result || record.status === "canceled") return null;
    record.pinned = true;
    log("pin", "记录已固定", `${record.target} · 后续采样不可覆盖`);
    notify();
    return record;
  }

  function confirmCapture(interactionId) {
    const record = findRecord(interactionId);
    if (!record || record.status !== "awaiting_confirmation") return null;
    record.status = "confirmed";
    record.confirmedAt = new Date().toISOString();
    log("confirm", "待确认内容已归档", `${record.target} 已进入完成列表`);
    notify();
    return record;
  }

  function setScenarioSelection(scenarioId) {
    state.activeScenarioId = scenarioId;
  }

  function setBusy(value) {
    state.busy = value;
    notify();
  }

  function setNotice(notice) {
    state.notice = notice;
    notify();
  }

  return {
    state,
    notify,
    log,
    activeScenario,
    releaseRound,
    beginRound,
    prepareNewSession,
    installSession,
    sessionFailed,
    addCapture,
    receiveResult,
    failCapture,
    cancelCapture,
    pinCapture,
    confirmCapture,
    setScenarioSelection,
    setBusy,
    setNotice,
    findRecord,
  };
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}
