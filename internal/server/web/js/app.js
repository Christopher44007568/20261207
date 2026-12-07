import {
  Owner,
  State,
  nestedAtBottom,
  nestedAtTop,
} from "./coordinator.js";
import { createRequestId, fetchFeed } from "./api.js";
import { RefreshCoordinator } from "./refresh-coordinator.js";

const TARGET_META = {
  following: { label: "关注", sub: "好友近况", empty: "还没有新的好友动态" },
  discover: { label: "发现", sub: "编辑精选", empty: "暂时没有新的发现" },
  nearby: { label: "附近", sub: "步行可达", empty: "附近暂时安静" },
};

const OWNER_LABEL = {
  [Owner.UNDECIDED]: "待判断",
  [Owner.NESTED]: "嵌套列表",
  [Owner.PAGE]: "页面",
  [Owner.REFRESH]: "下拉刷新",
  [Owner.BLOCKED_INPUT]: "输入框占用",
};

const KIND_LABEL = {
  note: "NOTE",
  photo: "PHOTO",
  link: "READ",
  event: "EVENT",
  story: "STORY",
  place: "PLACE",
};

const el = {
  page: document.querySelector("main"),
  syncChip: document.querySelector("#syncChip"),
  refreshButton: document.querySelector("#refreshButton"),
  statePill: document.querySelector("#statePill"),
  statePillText: document.querySelector("#statePill b"),
  coordinatorNote: document.querySelector("#coordinatorNote"),
  ownerLabel: document.querySelector("#ownerLabel"),
  positionLabel: document.querySelector("#positionLabel"),
  inputLabel: document.querySelector("#inputLabel"),
  thresholdFill: document.querySelector("#thresholdFill"),
  feedShell: document.querySelector("#feedShell"),
  feedScroll: document.querySelector("#feedScroll"),
  feedScrollInner: document.querySelector("#feedScrollInner"),
  feedList: document.querySelector("#feedList"),
  feedCount: document.querySelector("#feedCount"),
  feedContextLabel: document.querySelector("#feedContextLabel"),
  pullPill: document.querySelector("#pullPill"),
  pullText: document.querySelector("#pullText"),
  targetTabs: document.querySelector("#targetTabs"),
  searchInput: document.querySelector("#searchInput"),
  inputHint: document.querySelector("#inputHint"),
  loadMore: document.querySelector("#loadMore"),
  metricItems: document.querySelector("#metricItems"),
  metricContext: document.querySelector("#metricContext"),
  todayLabel: document.querySelector("#todayLabel"),
  toast: document.querySelector("#toast"),
  toastText: document.querySelector("#toastText"),
  liveRegion: document.querySelector("#liveRegion"),
  gestureHelp: document.querySelector("#gestureHelp"),
};

const coordinator = new RefreshCoordinator();
const cache = new Map();
const requests = new Map();
let activeTarget = "following";
let composing = false;
let lastGestureBaseline = null;
const requestBaselines = new Map();
let toastTimer = 0;
let scrollFrame = 0;
let announced = "";

function currentMeta() {
  return activeTarget ? TARGET_META[activeTarget] : null;
}

function isTextInputFocused() {
  const active = document.activeElement;
  if (!active) return false;
  return active === el.searchInput
    || active.matches?.("textarea, [contenteditable='true']");
}

/**
 * Reads only real DOM values. If the feed surface or target is absent, the
 * result is null rather than a fabricated snapshot.
 */
function readEnvironment() {
  if (!el.feedScroll || !activeTarget || !currentMeta()) return null;
  const pageScrollTop = window.scrollY;
  const nestedScrollTop = el.feedScroll.scrollTop;
  const nestedScrollHeight = el.feedScroll.scrollHeight;
  const nestedClientHeight = el.feedScroll.clientHeight;
  if (![pageScrollTop, nestedScrollTop, nestedScrollHeight, nestedClientHeight].every(Number.isFinite)) {
    return null;
  }
  return {
    pageScrollTop,
    nestedScrollTop,
    nestedScrollHeight,
    nestedClientHeight,
    inputFocused: isTextInputFocused(),
    composing,
    target: activeTarget,
  };
}

function syncEnvironment() {
  const snapshot = readEnvironment();
  const result = coordinator.setEnvironment(snapshot);
  updateUI();
  return result;
}

function scheduleEnvironmentSync() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    const snapshot = readEnvironment();
    if (snapshot) coordinator.setEnvironment(snapshot);
    updateUI();
  });
}

function operationContext(trigger) {
  if (!activeTarget || !currentMeta()) {
    throw new Error("当前目标缺失，无法建立操作上下文");
  }
  return {
    requestId: createRequestId(activeTarget),
    target: activeTarget,
    filter: el.searchInput.value.trim(),
    trigger,
    startedAt: Date.now(),
  };
}

function setPullVisual(pullDistance, progress, mode = "pull") {
  const distance = Math.max(0, pullDistance);
  el.feedShell.style.setProperty("--pull", `${distance}px`);
  el.feedShell.style.setProperty("--pull-progress", String(Math.min(1, progress)));
  el.pullPill.classList.toggle("is-ready", mode === "pull-ready");
  el.pullPill.classList.toggle("is-refreshing", mode === "refreshing");
  el.feedList.classList.toggle("is-pulling", mode === "pull" || mode === "pull-ready");
  if (mode === "refreshing") {
    el.pullText.textContent = "正在整理动态…";
  } else if (mode === "pull-ready") {
    el.pullText.textContent = "松手刷新";
  } else if (mode === "pull") {
    el.pullText.textContent = "下拉刷新";
  } else {
    el.pullText.textContent = "下拉刷新";
  }
}

function statePresentation(snapshot) {
  const env = snapshot.environment;
  if (snapshot.state === State.NEEDS_RESYNC) {
    return {
      label: "需重新同步",
      tone: "blocked",
      note: `前置项缺失（${snapshot.reason || "未知"}）。等待真实滚动、输入与目标状态，不伪造默认值。`,
    };
  }
  if (snapshot.state === State.SUSPENDED) {
    return {
      label: "已暂停",
      tone: "blocked",
      note: "页面已隐藏，在途刷新已中止；返回后必须重新读取真实前置项。",
    };
  }
  if (snapshot.state === State.REFRESHING) {
    return {
      label: `刷新中 · ${snapshot.activeOperations.length}`,
      tone: "active",
      note: "请求上下文已冻结；切换目标不会改写在途请求的身份。",
    };
  }
  if (snapshot.state === State.PULLING) {
    return {
      label: `下拉 ${Math.round(snapshot.pullDistance)}`,
      tone: "active",
      note: `距离阈值 ${snapshot.threshold}px：${
        snapshot.pullDistance >= snapshot.threshold ? "已就绪，松手刷新" : "继续下拉或松手取消"
      }。`,
    };
  }
  if (snapshot.state === State.TRACKING) {
    const notes = {
      [Owner.NESTED]: "嵌套列表仍有滚动空间，本次纵向手势由列表消费。",
      [Owner.PAGE]: "嵌套滚动已到边界，边界规则把本次手势交给页面。",
      [Owner.BLOCKED_INPUT]: "输入框或输入法占用手势，不触发下拉刷新。",
      [Owner.REFRESH]: "双顶且输入空闲，手势归下拉刷新。",
    };
    return {
      label: "判断归属",
      tone: snapshot.owner === Owner.BLOCKED_INPUT ? "blocked" : "ready",
      note: notes[snapshot.owner] || "正在根据滚动边界判断手势归属。",
    };
  }
  if (!env) {
    return {
      label: "同步中",
      tone: "blocked",
      note: "正在读取真实滚动位置与输入状态，不使用默认值。",
    };
  }
  if (env.inputFocused || env.composing) {
    return {
      label: "输入优先",
      tone: "blocked",
      note: env.composing
        ? "输入法正在组合文字，下拉刷新保持禁用。"
        : "输入框聚焦，下拉手势交给列表；可用 Alt+R 显式刷新。",
    };
  }
  if (env.pageScrollTop > 0.5) {
    return {
      label: "页面已离顶",
      tone: "blocked",
      note: "页面不在顶部，下拉只滚动页面；到顶后才重新评估刷新。",
    };
  }
  if (!nestedAtTop(env)) {
    return {
      label: "列表优先",
      tone: "ready",
      note: "嵌套列表尚未到顶，下拉先消费列表滚动，不触发刷新。",
    };
  }
  return {
    label: "就绪",
    tone: "ready",
    note: "双顶成立且没有输入冲突，下拉超过阈值即可刷新。",
  };
}

function updateUI() {
  const snapshot = coordinator.getSnapshot();
  const env = snapshot.environment;
  const presentation = statePresentation(snapshot);
  const running = snapshot.activeOperations.length > 0;

  el.statePill.classList.toggle("is-ready", presentation.tone === "ready");
  el.statePill.classList.toggle("is-active", presentation.tone === "active");
  el.statePill.classList.toggle("is-blocked", presentation.tone === "blocked");
  if (el.statePillText.textContent !== presentation.label) {
    el.statePillText.textContent = presentation.label;
  }
  el.coordinatorNote.textContent = presentation.note;

  let owner = snapshot.owner;
  if (snapshot.state === State.REFRESHING && running) owner = Owner.REFRESH;
  el.ownerLabel.textContent = OWNER_LABEL[owner] || "待判断";
  el.positionLabel.textContent = env
    ? `${Math.round(env.pageScrollTop)} / ${Math.round(env.nestedScrollTop)}`
    : "— / —";
  el.inputLabel.textContent = env
    ? (env.composing ? "输入法组合中" : env.inputFocused ? "输入冲突" : "空闲")
    : "读取中";
  el.thresholdFill.style.width = `${Math.round(snapshot.progress * 100)}%`;

  el.syncChip.classList.toggle("is-busy", running);
  el.syncChip.classList.toggle("is-offline", snapshot.state === State.SUSPENDED
    || snapshot.state === State.NEEDS_RESYNC);
  el.syncChip.lastChild.textContent = running
    ? "刷新中"
    : snapshot.state === State.SUSPENDED ? "已暂停" : "在线";
  el.refreshButton.classList.toggle("is-spinning", running);
  el.metricContext.textContent = running
    ? `${snapshot.activeOperations.length} 个`
    : env ? "待命" : "—";
  el.metricItems.textContent = cache.get(activeTarget)?.items?.length ?? "—";

  const active = snapshot.gesture?.owner === Owner.REFRESH && snapshot.state === State.PULLING;
  if (active) {
    setPullVisual(
      snapshot.pullDistance,
      snapshot.progress,
      snapshot.pullDistance >= snapshot.threshold ? "pull-ready" : "pull",
    );
  } else if (running) {
    setPullVisual(0, 0.2, "refreshing");
  } else {
    setPullVisual(0, 0, "idle");
  }

  if (presentation.label !== announced && snapshot.state !== State.PULLING) {
    announced = presentation.label;
    el.liveRegion.textContent = presentation.label;
  }
}

function showToast(message, tone = "info", duration = 2600) {
  window.clearTimeout(toastTimer);
  el.toast.classList.remove("is-warning", "is-error");
  if (tone === "warning") el.toast.classList.add("is-warning");
  if (tone === "error") el.toast.classList.add("is-error");
  el.toast.querySelector(".toast-icon").textContent = tone === "error" ? "!" : tone === "warning" ? "i" : "✓";
  el.toastText.textContent = message;
  el.toast.classList.add("is-visible");
  toastTimer = window.setTimeout(() => el.toast.classList.remove("is-visible"), duration);
}

function restoreScroll(baseline) {
  if (!baseline) return false;
  if (Number.isFinite(baseline.nestedScrollTop) && el.feedScroll) {
    el.feedScroll.scrollTop = baseline.nestedScrollTop;
  }
  if (Number.isFinite(baseline.pageScrollTop)) {
    window.scrollTo({ top: baseline.pageScrollTop, left: 0, behavior: "auto" });
  }
  scheduleEnvironmentSync();
  return true;
}

function element(tag, className = "", text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

function renderLoading() {
  el.feedList.replaceChildren();
  for (let index = 0; index < 3; index += 1) {
    const skeleton = element("div", "feed-skeleton");
    skeleton.setAttribute("aria-label", "正在加载动态");
    skeleton.append(element("span"));
    const lines = element("div");
    lines.append(element("i"), element("b"), element("b"));
    skeleton.append(lines);
    el.feedList.append(skeleton);
  }
  el.feedCount.textContent = "0";
  el.loadMore.hidden = true;
}

function renderFeed() {
  const entry = cache.get(activeTarget);
  if (!entry) {
    renderLoading();
    return;
  }
  const query = el.searchInput.value.trim().toLowerCase();
  const items = (entry.items || []).filter((item) => {
    if (!query) return true;
    return `${item.title} ${item.body} ${item.author} ${item.handle}`.toLowerCase().includes(query);
  });

  el.feedList.replaceChildren();
  if (items.length === 0) {
    const empty = element("div", "feed-empty");
    empty.append(
      element("span", "feed-empty-mark", query ? "⌕" : "○"),
      element("strong", "", query ? "没有匹配的动态" : currentMeta().empty),
      element("p", "", query ? "换一个关键词试试。" : "向下一次刷新会保留当前操作上下文。"),
    );
    el.feedList.append(empty);
  }

  items.forEach((item, index) => {
    const article = element("article", "feed-item");
    article.style.animationDelay = `${Math.min(index * 28, 180)}ms`;
    const avatar = element("div", `avatar accent-${item.accent || "mint"}`, item.avatar || "·");
    avatar.setAttribute("aria-hidden", "true");

    const content = element("div", "feed-content");
    const byline = element("div", "feed-byline");
    byline.append(
      element("span", "feed-author", item.author),
      element("span", "feed-handle", item.handle),
      element("span", "feed-meta", item.meta),
    );
    const title = element("h3", "feed-title", item.title);
    const body = element("p", "feed-body", item.body);
    const footer = element("div", "feed-footer");
    const kind = element("span", `kind-badge kind-${item.kind || "note"}`, KIND_LABEL[item.kind] || "NOTE");
    const liked = index % 4 === 1;
    const like = element("button", `feed-like${liked ? " is-liked" : ""}`, `${liked ? 12 : 5}`);
    like.type = "button";
    like.setAttribute("aria-label", liked ? "取消喜欢" : "喜欢这条动态");
    like.addEventListener("click", () => {
      const nextLiked = !like.classList.contains("is-liked");
      like.classList.toggle("is-liked", nextLiked);
      like.lastChild.textContent = `${(nextLiked ? 12 : 5)}`;
      like.setAttribute("aria-label", nextLiked ? "取消喜欢" : "喜欢这条动态");
    });
    footer.append(kind, like);
    content.append(byline, title, body, footer);
    article.append(avatar, content);
    el.feedList.append(article);
  });

  el.feedCount.textContent = String(entry.items?.length ?? 0);
  el.loadMore.hidden = !entry.nextCursor || Boolean(query);
  el.loadMore.disabled = Boolean(entry.loadingMore);
  el.loadMore.textContent = entry.loadingMore ? "正在载入…" : "继续向上滚动";
  el.metricItems.textContent = String(entry.items?.length ?? "—");
}

function renderTargets() {
  for (const button of el.targetTabs.querySelectorAll(".target-tab")) {
    const selected = button.dataset.target === activeTarget;
    button.classList.toggle("is-active", selected);
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  const meta = currentMeta();
  el.feedContextLabel.textContent = meta ? `${meta.label} · ${meta.sub}` : "目标缺失";
}

function renderTargetState() {
  renderTargets();
  renderFeed();
  el.metricItems.textContent = cache.get(activeTarget)?.items?.length ?? "—";
}

async function loadTarget(target, { append = false } = {}) {
  const meta = TARGET_META[target];
  if (!meta) return;
  const existing = cache.get(target);
  if (append && (!existing?.nextCursor || existing.loadingMore)) return;
  if (!append && existing?.items?.length) return;

  let requestId;
  try {
    requestId = createRequestId(target);
  } catch (error) {
    showToast(error.message, "error");
    return;
  }
  if (append) {
    existing.loadingMore = true;
  } else if (activeTarget === target) {
    renderLoading();
  }
  if (activeTarget === target) renderFeed();

  try {
    const payload = await fetchFeed({
      target,
      requestId,
      cursor: append ? existing.nextCursor : "",
      limit: 8,
    });
    const previous = cache.get(target);
    const items = append
      ? [...(previous?.items || []), ...payload.items]
      : payload.items;
    const deduped = items.filter((item, index) => items.findIndex((other) => other.id === item.id) === index);
    cache.set(target, {
      items: deduped,
      nextCursor: payload.nextCursor,
      requestId,
      sequence: payload.sequence,
      loadedAt: payload.releasedAt,
    });
    if (activeTarget === target) renderFeed();
  } catch (error) {
    if (append && cache.has(target)) cache.get(target).loadingMore = false;
    if (activeTarget === target) renderFeed();
    showToast(`加载失败：${error.message}`, "error");
  }
}

function requestsForTarget(target) {
  return [...requests.values()].filter((entry) => entry.context.target === target);
}

async function runRefresh(event) {
  const operation = event.operation;
  const context = operation.context;
  if (!context) return;
  if (requests.has(context.requestId)) return;
  const controller = new AbortController();
  requests.set(context.requestId, { controller, context, trigger: operation.trigger });
  if (event.baseline) requestBaselines.set(context.requestId, event.baseline);
  lastGestureBaseline = null;
  updateUI();

  try {
    const payload = await fetchFeed({
      target: context.target,
      requestId: context.requestId,
      limit: 8,
      signal: controller.signal,
    });
    const completion = coordinator.completeOperation(context.requestId, { payload });
    if (!completion.ok) return;

    cache.set(context.target, {
      items: payload.items,
      nextCursor: payload.nextCursor,
      requestId: context.requestId,
      sequence: payload.sequence,
      loadedAt: payload.releasedAt,
    });
    if (event.baseline) restoreScroll(event.baseline);
    requestBaselines.delete(context.requestId);
    if (activeTarget === context.target) {
      renderFeed();
      showToast(`已刷新 ${TARGET_META[context.target].label} · 同一操作上下文`);
    } else {
      const label = TARGET_META[context.target]?.label || context.target;
      showToast(`${label}的刷新已完成，结果保留在原始目标`);
    }
  } catch (error) {
    if (error?.name === "AbortError") return;
    coordinator.failOperation(context.requestId, "network");
    if (event.baseline) restoreScroll(event.baseline);
    requestBaselines.delete(context.requestId);
    showToast(`刷新失败：${error.message}`, "error", 3200);
  } finally {
    requestBaselines.delete(context.requestId);
    requests.delete(context.requestId);
    scheduleEnvironmentSync();
    updateUI();
  }
}

function startExplicitRefresh() {
  if (stateNow() === State.SUSPENDED) {
    showToast("页面隐藏期间不可刷新，请先返回页面", "warning");
    return;
  }
  if (requestsForTarget(activeTarget).length > 0) {
    showToast("当前目标已有刷新在途，原请求身份保持不变", "warning");
    return;
  }
  let context;
  try {
    context = operationContext("keyboard");
  } catch (error) {
    showToast(error.message, "error");
    return;
  }
  const event = coordinator.beginKeyboardRefresh(context);
  if (!event.ok) {
    showToast(`无法刷新：${event.reason}`, "warning");
    return;
  }
  setPullVisual(0, 0.2, "refreshing");
  updateUI();
  showToast("通过键盘入口刷新当前目标");
  runRefresh(event);
}

function stateNow() {
  return coordinator.state;
}

function switchTarget(target) {
  if (!TARGET_META[target] || target === activeTarget) return;
  const previous = activeTarget;
  activeTarget = target;
  renderTargetState();
  syncEnvironment();

  const pending = requestsForTarget(activeTarget);
  if (pending.length) {
    showToast(`${TARGET_META[target].label}已有刷新在途，沿用其原始请求上下文`, "warning");
  } else if (requestsForTarget(previous).length) {
    showToast(`已切换目标；${TARGET_META[previous].label}的在途刷新不会改写到${TARGET_META[target].label}`);
  }
  if (!cache.get(target)?.items?.length) loadTarget(target);
}

function startGesture(y) {
  if (coordinator.gesture) return false;
  const env = readEnvironment();
  if (!env) {
    coordinator.markNeedsResync("read-environment-failed");
    updateUI();
    showToast("缺少真实滚动前置项，请先滚动或等待页面同步", "warning");
    return false;
  }
  coordinator.setEnvironment(env);
  let context;
  try {
    context = operationContext("gesture");
  } catch (error) {
    showToast(error.message, "error");
    return false;
  }
  const event = coordinator.beginGesture({ startY: y, context, now: Date.now() });
  if (!event.ok) {
    if (event.reason !== "state:refreshing" && event.reason !== "refresh-in-flight") {
      showToast(`手势未接管：${event.reason}`, "warning");
    }
    return false;
  }
  lastGestureBaseline = event.baseline;
  updateUI();
  return true;
}

function moveGesture(y) {
  if (!coordinator.gesture) return { ok: false };
  const event = coordinator.moveGesture(y);
  updateUI();
  return event;
}

function finishGesture(canceled = false) {
  if (!coordinator.gesture) return;
  const event = coordinator.endGesture({ canceled });
  updateUI();
  if (event.action === "refresh") {
    lastGestureBaseline = null;
    runRefresh(event);
    return;
  }
  if (event.action === "restore") {
    if (event.baseline) restoreScroll(event.baseline);
    lastGestureBaseline = null;
    if (canceled) {
      showToast("手势已取消，滚动位置已恢复", "warning");
    } else if (event.reason === "below-threshold") {
      showToast("未达到刷新阈值，已恢复滚动");
    }
  } else {
    lastGestureBaseline = null;
  }
}

function setupTouchGestures() {
  let active = false;
  el.feedScroll.addEventListener("touchstart", (event) => {
    if (event.touches.length !== 1 || active) return;
    if (event.target.closest("button, input, textarea, a")) return;
    active = startGesture(event.touches[0].clientY);
  }, { passive: true });

  el.feedScroll.addEventListener("touchmove", (event) => {
    if (!active) return;
    if (event.touches.length > 1) {
      finishGesture(true);
      active = false;
      return;
    }
    const result = moveGesture(event.touches[0].clientY);
    if (result.owner === Owner.REFRESH) event.preventDefault();
  }, { passive: false });

  const end = () => {
    if (!active) return;
    active = false;
    finishGesture(false);
  };
  el.feedScroll.addEventListener("touchend", end, { passive: true });
  el.feedScroll.addEventListener("touchcancel", () => {
    if (!active) return;
    active = false;
    finishGesture(true);
  }, { passive: true });
}

function setupMouseGesture() {
  let pointerId = null;
  el.feedScroll.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    if (event.target.closest("button, input, textarea, a")) return;
    if (!startGesture(event.clientY)) return;
    pointerId = event.pointerId;
    event.preventDefault();
  });

  window.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId || !coordinator.gesture) return;
    const result = moveGesture(event.clientY);
    if (result.owner === Owner.REFRESH) event.preventDefault();
  });

  const end = (event, canceled) => {
    if (event.pointerId !== pointerId) return;
    pointerId = null;
    finishGesture(canceled);
  };
  window.addEventListener("pointerup", (event) => end(event, false));
  window.addEventListener("pointercancel", (event) => end(event, true));
}

function suspendPage(reason, announce = true) {
  for (const request of requests.values()) request.controller.abort();
  const event = coordinator.suspend(reason);
  for (const id of event.abortedOperationIds) requests.delete(id);
  const baseline = requestBaselines.values().next().value
    ?? (event.baseline || lastGestureBaseline);
  if (baseline) restoreScroll(baseline);
  requestBaselines.clear();
  lastGestureBaseline = null;
  setPullVisual(0, 0, "idle");
  updateUI();
  if (announce) {
    showToast("页面隐藏：刷新已中止，返回后重新同步前置项", "warning", 3600);
  }
}

function handleVisibilityChange() {
  if (document.hidden) {
    suspendPage("page-hidden");
    return;
  }

  const environment = readEnvironment();
  const result = coordinator.resume(environment);
  updateUI();
  if (!result.ok) {
    showToast("返回页面后前置项缺失，已进入重新同步；未使用默认值", "warning", 3800);
  } else {
    showToast("已回到前台，使用当前真实滚动与输入状态");
  }
}

function setupControls() {
  el.refreshButton.addEventListener("click", startExplicitRefresh);

  el.targetTabs.addEventListener("click", (event) => {
    const button = event.target.closest(".target-tab");
    if (!button) return;
    button.classList.add("is-switching");
    window.setTimeout(() => button.classList.remove("is-switching"), 500);
    switchTarget(button.dataset.target);
  });

  el.targetTabs.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const tabs = [...el.targetTabs.querySelectorAll(".target-tab")];
    const current = tabs.indexOf(document.activeElement);
    if (current < 0) return;
    event.preventDefault();
    const next = (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    switchTarget(tabs[next].dataset.target);
  });

  el.searchInput.addEventListener("input", () => {
    renderFeed();
    scheduleEnvironmentSync();
  });
  el.searchInput.addEventListener("focus", scheduleEnvironmentSync);
  el.searchInput.addEventListener("blur", () => {
    composing = false;
    scheduleEnvironmentSync();
  });
  el.searchInput.addEventListener("compositionstart", () => {
    composing = true;
    el.inputHint.textContent = "输入法组合中";
    scheduleEnvironmentSync();
  });
  el.searchInput.addEventListener("compositionend", () => {
    composing = false;
    el.inputHint.textContent = "输入时暂停下拉";
    scheduleEnvironmentSync();
  });

  el.feedScroll.addEventListener("scroll", scheduleEnvironmentSync, { passive: true });
  window.addEventListener("scroll", scheduleEnvironmentSync, { passive: true });
  window.addEventListener("resize", scheduleEnvironmentSync, { passive: true });

  el.loadMore.addEventListener("click", () => loadTarget(activeTarget, { append: true }));

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && coordinator.gesture) {
      event.preventDefault();
      finishGesture(true);
      return;
    }
    if (event.altKey && event.code === "KeyR" && !event.repeat) {
      event.preventDefault();
      startExplicitRefresh();
    }
  });

  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("pagehide", () => {
    if (coordinator.state !== State.SUSPENDED) suspendPage("pagehide", false);
  });
}

function setupDate() {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "short",
  });
  el.todayLabel.textContent = formatter.format(now);
}

async function init() {
  setupDate();
  setupControls();
  setupTouchGestures();
  setupMouseGesture();
  renderTargets();
  updateUI();
  await loadTarget(activeTarget);
  syncEnvironment();
  if (!cache.get(activeTarget)?.items?.length) {
    coordinator.markNeedsResync("initial-load-failed");
    updateUI();
  }
}

init().catch((error) => {
  coordinator.markNeedsResync("initialization-failed");
  updateUI();
  showToast(`初始化失败：${error.message}`, "error", 4200);
});
