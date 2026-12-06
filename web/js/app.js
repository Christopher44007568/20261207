import {
  PANEL_IDS,
  PANEL_TITLES,
  applyPreset,
  createDefaultLayout,
  focusTargetFor,
  headingId,
  layoutExtent,
  normalizeLayout,
  rememberFocus,
  rememberScroll,
  resizePair,
  setCollapsed,
} from './layout-core.js';
import { LayoutRepository, browserStorage } from './layout-repository.js';
import { AttemptGate, RequestSequence, describeConflict } from './session-core.js';
import { WorkspaceApi } from './api.js';
import {
  buildPanels,
  focusPanelHeading,
  panelIdForNode,
  readPanelScroll,
  restorePanelScroll,
  updatePanelItems,
  updatePanelLayout,
} from './panel-view.js';

const $ = (id) => document.getElementById(id);
const els = {
  panels: $('panels'), workspaceScroll: $('workspace-scroll'),
  device: $('device-select'), task: $('task-select'), breakpoint: $('breakpoint-select'),
  filter: $('filter-select'), autoBreakpoint: $('auto-breakpoint'),
  direction: $('direction-button'), presetButtons: [...document.querySelectorAll('[data-preset]')],
  profile: $('profile-copy'), scopePill: $('scope-pill'), fitStatus: $('fit-status'),
  saveState: $('save-state'), conflictBox: $('conflict-box'), simulateConflict: $('simulate-conflict'),
  resetLayout: $('reset-layout'), toast: $('toast'),
  openSession: $('open-session'), failSession: $('fail-session'), reopenSession: $('reopen-session'),
  simulateLate: $('simulate-late'), attemptPill: $('attempt-pill'), sessionLog: $('session-log'),
};

const api = new WorkspaceApi('');
const repo = new LayoutRepository(browserStorage());
const sequence = new RequestSequence();
const state = {
  scope: initialScope(),
  filter: 'all',
  layout: createDefaultLayout(),
  revision: 0,
  saving: false,
  pendingSave: false,
  saveTimer: 0,
  scrollTimer: 0,
  localSaved: false,
  conflict: null,
  serverSession: null,
  gate: null,
  previousAttemptId: '',
  items: [],
  drag: null,
  toastTimer: 0,
};

function initialScope() {
  const width = window.innerWidth;
  return {
    device: width <= 620 ? 'phone' : width <= 1000 ? 'tablet' : 'desktop',
    taskMode: 'authoring',
    breakpoint: breakpointForWidth(width),
  };
}

function breakpointForWidth(width) {
  if (width < 720) return 'compact';
  if (width < 1100) return 'medium';
  return 'wide';
}

function showToast(message, tone = 'default') {
  els.toast.hidden = false;
  els.toast.textContent = message;
  els.toast.dataset.tone = tone;
  clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => { els.toast.hidden = true; }, 3600);
}

function scopeLabel() {
  return `${state.scope.device}/${state.scope.taskMode}/${state.scope.breakpoint}`;
}

function setControlsFromState() {
  els.device.value = state.scope.device;
  els.task.value = state.scope.taskMode;
  els.breakpoint.value = state.scope.breakpoint;
  els.filter.value = state.filter;
  els.scopePill.textContent = scopeLabel();
  els.profile.textContent = `${scopeLabel()} · 本机${state.localSaved ? '已记忆' : '默认布局'}`;
  els.saveState.textContent = `rev ${state.revision}`;
  const vertical = state.layout.direction === 'vertical';
  els.direction.innerHTML = `<span class="button-glyph" aria-hidden="true">${vertical ? '⇵' : '⇄'}</span>`
    + `切换为${vertical ? '横向' : '纵向'}`;
  for (const button of els.presetButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.preset === state.layout.preset));
  }
}

function renderLayout({ restoreScroll = false, restoreFocus = false } = {}) {
  updatePanelLayout(els.panels, state.layout);
  setControlsFromState();
  updateFitStatus();
  if (restoreScroll) {
    requestAnimationFrame(() => restorePanelScroll(els.panels, state.layout));
  }
  if (restoreFocus) {
    window.setTimeout(restoreFocusTarget, 40);
  }
}

function restoreFocusTarget() {
  const targetId = focusTargetFor(state.layout);
  let target = document.getElementById(targetId);
  if (!target) target = document.getElementById(headingId(state.layout.activePanel));
  if (!target) target = document.getElementById(headingId('canvas'));
  target?.focus({ preventScroll: true });
}

function captureScroll() {
  state.layout = readPanelScroll(els.panels, state.layout);
}

function persistLocal() {
  captureScroll();
  state.layout = repo.save(state.scope, state.layout);
  state.localSaved = true;
  setControlsFromState();
}

function updateFitStatus() {
  const horizontal = state.layout.direction === 'horizontal';
  const available = horizontal
    ? Math.max(0, els.workspaceScroll.clientWidth - 24)
    : Math.max(0, els.workspaceScroll.clientHeight - 24);
  const extent = layoutExtent(state.layout);
  const overflow = extent > available;
  const axis = horizontal ? '横向' : '纵向';
  els.fitStatus.className = overflow ? 'overflow' : 'fit';
  els.fitStatus.textContent = overflow
    ? `内容 ${extent}px，可视 ${available}px：工作区整体${axis}滚动，面板不重叠`
    : `内容 ${extent}px，可视 ${available}px：完整容纳`;
}

function updateItems(items, filter = state.filter) {
  state.items = items;
  updatePanelItems(els.panels, items);
  const count = items.length;
  els.filter.setAttribute('aria-label', `过滤：${filter}，${count} 项`);
  const charCount = document.getElementById('char-count');
  const note = document.getElementById('canvas-note');
  if (charCount && note) {
    charCount.textContent = `${note.value.length} chars`;
    note.oninput = () => { charCount.textContent = `${note.value.length} chars`; };
  }
}

async function loadScope(scope, { filter = state.filter, useStoredFilter = false } = {}) {
  persistLocal();
  clearTimeout(state.saveTimer);
  state.pendingSave = false;
  const switched = scope.device !== state.scope.device
    || scope.taskMode !== state.scope.taskMode
    || scope.breakpoint !== state.scope.breakpoint;
  state.scope = { ...scope };
  const saved = repo.load(state.scope, filter);
  state.localSaved = saved.saved;
  state.layout = normalizeLayout(saved.layout, filter);
  if (useStoredFilter) {
    state.filter = state.layout.filter;
  } else {
    state.filter = filter;
    state.layout.filter = filter;
  }
  state.revision = 0;
  state.conflict = null;
  renderConflict(null);
  syncControls();
  renderLayout({ restoreScroll: true, restoreFocus: true });
  if (switched) resetSessionPanel();
  await loadScopeData(saved.saved);
}

function syncControls() {
  els.device.value = state.scope.device;
  els.task.value = state.scope.taskMode;
  els.breakpoint.value = state.scope.breakpoint;
  els.filter.value = state.filter;
}

async function loadScopeData(localSaved) {
  const token = sequence.begin('bootstrap');
  els.saveState.textContent = '同步中…';
  try {
    const envelope = await api.bootstrap(state.scope, state.filter);
    if (!sequence.canApply(token)) {
      showToast('已丢弃过期的工作区响应。');
      return;
    }
    const data = envelope.data;
    state.revision = data.revision;
    if (!localSaved && data.persisted) {
      state.layout = normalizeLayout(data.layout, state.filter);
      repo.save(state.scope, state.layout);
      state.localSaved = true;
      renderLayout({ restoreScroll: true, restoreFocus: true });
    } else {
      setControlsFromState();
    }
    updateItems(data.items, data.filter);
    setControlsFromState();
    if (localSaved && !data.persisted) {
      scheduleServerSave(250);
    }
  } catch (error) {
    setControlsFromState();
    showToast(`服务暂不可用，已使用本机布局：${error.message}`, 'warning');
  }
}

function commitLayout(next, { restoreScroll = false, restoreFocus = false, focusPanel = null } = {}) {
  captureScroll();
  state.layout = normalizeLayout(next, state.filter);
  repo.save(state.scope, state.layout);
  state.localSaved = true;
  renderLayout({ restoreScroll, restoreFocus });
  scheduleServerSave();
  if (focusPanel) {
    window.setTimeout(() => focusPanelHeading(els.panels, focusPanel), 0);
  }
}

function scheduleServerSave(delay = 700) {
  if (state.conflict) return;
  state.pendingSave = true;
  clearTimeout(state.saveTimer);
  state.saveTimer = window.setTimeout(flushServerSave, delay);
}

async function flushServerSave() {
  if (state.saving || !state.pendingSave || state.conflict) return;
  state.pendingSave = false;
  state.saving = true;
  captureScroll();
  const sentScope = { ...state.scope };
  const sentProfile = scopeLabel();
  const sentLayout = normalizeLayout(state.layout, state.filter);
  const expectedRevision = state.revision;
  els.saveState.textContent = '保存中…';

  try {
    const envelope = await api.saveLayout(sentScope, expectedRevision, sentLayout);
    if (scopeLabel() === sentProfile) {
      state.revision = envelope.data.revision;
      repo.save(sentScope, sentLayout);
      els.saveState.textContent = `rev ${state.revision}`;
      state.localSaved = true;
      setControlsFromState();
    }
  } catch (error) {
    if (error.status === 409 && scopeLabel() === sentProfile) {
      const conflict = describeConflict(error.body);
      if (conflict) {
        state.conflict = conflict;
        state.pendingSave = false;
        state.revision = conflict.currentRevision ?? expectedRevision;
        renderConflict(conflict);
        els.saveState.textContent = '冲突待选择';
        showToast('布局写入发生并发冲突：服务器版本与当前草稿均保留，请明确选择。', 'warning');
      }
    } else if (scopeLabel() === sentProfile) {
      els.saveState.textContent = '仅本机保存';
    }
  } finally {
    state.saving = false;
    if (state.pendingSave && !state.conflict) {
      state.saveTimer = window.setTimeout(flushServerSave, 0);
    }
  }
}

function layoutSummary(layout) {
  return PANEL_IDS.map((id) => {
    const panel = layout.panels?.[id];
    const flags = panel?.collapsed ? ' · 折叠' : '';
    return `${PANEL_TITLES[id]}  ${panel?.size ?? '?'}px${flags}`;
  }).join('\n');
}

function renderConflict(conflict) {
  if (!conflict) {
    els.conflictBox.hidden = true;
    els.conflictBox.innerHTML = '';
    return;
  }
  els.conflictBox.hidden = false;
  els.conflictBox.innerHTML = `
    <div class="conflict-head">
      <strong>409 · 两份布局均保留</strong>
      <span>${conflict.profileKey}</span>
      <span>期望 rev ${conflict.expectedRevision}</span>
    </div>
    <div class="conflict-columns">
      <div class="conflict-version server">
        <b>服务器版本 · rev ${conflict.currentRevision}</b>
        <pre>${layoutSummary(conflict.currentLayout)}</pre>
      </div>
      <div class="conflict-version local">
        <b>你的并发草稿 · 未自动覆盖</b>
        <pre>${layoutSummary(conflict.attemptedLayout)}</pre>
      </div>
    </div>
    <div class="conflict-choice">
      <button class="text-button" type="button" id="accept-server">采用服务器版本</button>
      <button class="primary-button" type="button" id="keep-draft">以我的草稿提交新版本</button>
    </div>`;
  $('accept-server').addEventListener('click', acceptServerLayout);
  $('keep-draft').addEventListener('click', keepDraftLayout);
}

function acceptServerLayout() {
  if (!state.conflict?.currentLayout) return;
  state.layout = normalizeLayout(state.conflict.currentLayout, state.filter);
  state.revision = state.conflict.currentRevision ?? state.revision;
  state.conflict = null;
  repo.save(state.scope, state.layout);
  state.localSaved = true;
  renderConflict(null);
  renderLayout({ restoreScroll: true, restoreFocus: true });
  showToast('已明确采用服务器布局，本断点其他断点未受影响。');
}

async function keepDraftLayout() {
  if (!state.conflict) return;
  const expected = state.conflict.currentRevision;
  const draft = normalizeLayout(state.layout, state.filter);
  state.pendingSave = false;
  try {
    const envelope = await api.saveLayout(state.scope, expected, draft);
    state.revision = envelope.data.revision;
    state.layout = draft;
    state.conflict = null;
    persistLocal();
    renderConflict(null);
    setControlsFromState();
    showToast('已按当前草稿生成新的 revision。');
  } catch (error) {
    if (error.status === 409) {
      const nextConflict = describeConflict(error.body);
      state.conflict = nextConflict;
      renderConflict(nextConflict);
      showToast('保存期间又有写入，请再次明确选择。', 'warning');
      return;
    }
    showToast(`草稿提交失败：${error.message}`, 'warning');
  }
}

async function simulateConcurrentWrite() {
  captureScroll();
  state.conflict = null;
  renderConflict(null);
  const expected = state.revision;
  const layoutA = normalizeLayout(state.layout, state.filter);
  layoutA.panels.canvas.size = Math.min(1000, layoutA.panels.canvas.size + 42);
  const layoutB = normalizeLayout(state.layout, state.filter);
  const pair = [
    api.saveLayout(state.scope, expected, layoutA),
    api.saveLayout(state.scope, expected, layoutB),
  ];
  const results = await Promise.allSettled(pair);
  const conflictResult = results.find((result) =>
    result.status === 'rejected' && result.reason?.status === 409);
  if (conflictResult) {
    const conflict = describeConflict(conflictResult.reason.body);
    state.conflict = conflict;
    state.revision = conflict?.currentRevision ?? state.revision;
    renderConflict(conflict);
    els.saveState.textContent = '冲突待选择';
    showToast('两次并发写入只产生一个 revision；另一份未被静默覆盖。', 'warning');
    return;
  }
  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  if (fulfilled.length === 1) {
    state.revision = fulfilled[0].value.data.revision;
    setControlsFromState();
    showToast('本次没有形成并发竞争，请再次尝试。');
  } else {
    showToast('并发模拟未得到预期结果，请稍后重试。', 'warning');
  }
}

function resetCurrentLayout() {
  state.layout = createDefaultLayout(state.filter);
  state.conflict = null;
  renderConflict(null);
  repo.save(state.scope, state.layout);
  state.localSaved = true;
  renderLayout({ restoreScroll: true, restoreFocus: true });
  scheduleServerSave(50);
  showToast(`仅重置 ${scopeLabel()}；其他断点配置保持不变。`);
}

function appendSessionLog(message, tone = '') {
  const placeholder = els.sessionLog.querySelector('.muted');
  if (placeholder) placeholder.remove();
  const row = document.createElement('div');
  row.className = tone;
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  row.textContent = `${time} · ${message}`;
  els.sessionLog.appendChild(row);
  els.sessionLog.scrollTop = els.sessionLog.scrollHeight;
}

function syncSessionControls() {
  const gate = state.gate;
  const record = state.serverSession;
  if (!gate || !record) {
    els.attemptPill.textContent = '未打开';
    els.failSession.disabled = true;
    els.reopenSession.disabled = true;
    els.simulateLate.disabled = true;
    return;
  }
  els.attemptPill.textContent = `${record.sessionId} · ${gate.attemptId} · epoch ${gate.epoch}`;
  els.failSession.disabled = gate.status === 'failed';
  els.reopenSession.disabled = gate.status !== 'failed';
  els.simulateLate.disabled = !state.previousAttemptId;
}

function resetSessionPanel() {
  state.serverSession = null;
  state.gate = null;
  state.previousAttemptId = '';
  els.sessionLog.innerHTML = '<span class="muted">打开环节后显示尝试代次与数据接收状态。</span>';
  syncSessionControls();
}

async function openWorkspaceSession() {
  try {
    const envelope = await api.openSession(state.scope, state.filter);
    const record = envelope.data;
    state.serverSession = record;
    state.previousAttemptId = '';
    state.gate = new AttemptGate(record.attempt.attemptId, record.attempt.epoch);
    syncSessionControls();
    appendSessionLog(`环节已打开：${record.sessionId}，当前 ${record.attempt.attemptId}。`, 'ok');
  } catch (error) {
    showToast(`打开环节失败：${error.message}`, 'warning');
  }
}

async function failCurrentStep() {
  if (!state.serverSession || !state.gate) return;
  const attemptId = state.gate.attemptId;
  try {
    const envelope = await api.failSession(state.serverSession.sessionId, attemptId, 'apply-layout');
    state.serverSession = envelope.data;
    state.gate.fail(attemptId, 'apply-layout');
    syncSessionControls();
    appendSessionLog(`步骤 apply-layout 失败；${attemptId} 已关闭，迟到的数据将被拒绝。`, 'bad');
  } catch (error) {
    showToast(`失败步骤记录失败：${error.message}`, 'warning');
  }
}

async function reopenWorkspaceSession() {
  if (!state.serverSession || !state.gate) return;
  const oldAttempt = state.gate.attemptId;
  try {
    const envelope = await api.reopenSession(state.serverSession.sessionId);
    const record = envelope.data;
    state.serverSession = record;
    state.previousAttemptId = oldAttempt;
    state.gate.reopen(record.attempt.attemptId);
    syncSessionControls();
    appendSessionLog(`环节已重新打开：旧 ${oldAttempt} 封闭；新 ${record.attempt.attemptId} 从空数据桶开始。`, 'ok');
  } catch (error) {
    showToast(`重新打开失败：${error.message}`, 'warning');
  }
}

async function simulateLateData() {
  if (!state.serverSession || !state.gate || !state.previousAttemptId) return;
  try {
    const freshId = `fresh-${Date.now()}`;
    const fresh = await api.ingest(
      state.serverSession.sessionId, state.gate.attemptId, freshId, 'current',
    );
    state.gate.ingest(state.gate.attemptId, freshId, 'current');
    appendSessionLog(`当前尝试接收 ${freshId}：${fresh.data.reason}。`, 'ok');

    const lateId = `late-${Date.now()}`;
    const late = await api.ingest(
      state.serverSession.sessionId, state.previousAttemptId, lateId, 'previous',
    );
    state.gate.ingest(state.previousAttemptId, lateId, 'previous');
    state.serverSession = late.data.session;
    appendSessionLog(
      `旧尝试 ${state.previousAttemptId} 迟到数据被拒：${late.data.reason}；当前数据桶未变化。`,
      'warn',
    );
  } catch (error) {
    showToast(`迟到数据模拟失败：${error.message}`, 'warning');
  }
}

function onScopeControlChange() {
  const scope = {
    device: els.device.value,
    taskMode: els.task.value,
    breakpoint: els.breakpoint.value,
  };
  loadScope(scope, { filter: state.filter, useStoredFilter: true });
}

async function onFilterChange() {
  captureScroll();
  const nextFilter = els.filter.value;
  sequence.invalidate('filter-change');
  state.filter = nextFilter;
  state.layout.filter = nextFilter;
  repo.save(state.scope, state.layout);
  state.localSaved = true;
  setControlsFromState();
  els.saveState.textContent = '筛选同步中…';
  const token = sequence.begin('filter');
  try {
    const envelope = await api.bootstrap(state.scope, nextFilter);
    if (!sequence.canApply(token)) {
      showToast('过滤已再次变化，旧响应被丢弃，未改写当前布局。', 'warning');
      return;
    }
    const data = envelope.data;
    state.revision = data.revision;
    updateItems(data.items, data.filter);
    setControlsFromState();
    showToast(`过滤 ${nextFilter} 已生效，布局尺寸从本断点记忆恢复（${data.items.length} 项）。`);
  } catch (error) {
    setControlsFromState();
    showToast(`过滤请求失败，保留本地列表：${error.message}`, 'warning');
  }
}

function onPanelsClick(event) {
  const collapse = event.target.closest?.('[data-action="collapse"]');
  if (collapse) {
    const panelId = collapse.dataset.panel;
    captureScroll();
    const collapsed = state.layout.panels[panelId].collapsed;
    const next = setCollapsed(state.layout, panelId, !collapsed);
    commitLayout(next, { restoreScroll: !next.panels[panelId].collapsed, focusPanel: panelId });
    showToast(collapsed
      ? `${PANEL_TITLES[panelId]}已展开，恢复 ${next.panels[panelId].size}px 与滚动位置。`
      : `${PANEL_TITLES[panelId]}已折叠，焦点回到标题；原尺寸与滚动已记忆。`);
    return;
  }
  const item = event.target.closest?.('.list-item');
  if (item) {
    const panelId = panelIdForNode(item, els.panels);
    if (panelId) {
      state.layout = rememberFocus(state.layout, panelId, item.id || headingId(panelId));
      repo.save(state.scope, state.layout);
    }
  }
}

function onPanelsFocusIn(event) {
  const panelId = panelIdForNode(event.target, els.panels);
  if (!panelId) return;
  const targetId = event.target.id || headingId(panelId);
  state.layout = rememberFocus(state.layout, panelId, targetId);
  repo.save(state.scope, state.layout);
  for (const panel of els.panels.querySelectorAll('.panel')) {
    panel.classList.toggle('active', panel.dataset.panelId === panelId);
  }
}

function onPanelScroll(event) {
  const target = event.target;
  if (!target.classList?.contains('panel-scroll')) return;
  const panelId = panelIdForNode(target, els.panels);
  if (!panelId) return;
  state.layout = rememberScroll(state.layout, panelId, target.scrollTop);
  clearTimeout(state.scrollTimer);
  state.scrollTimer = window.setTimeout(() => repo.save(state.scope, state.layout), 140);
}

function onResizePointerDown(event) {
  const resizer = event.target.closest?.('.resizer');
  if (!resizer || event.button !== 0) return;
  captureScroll();
  const axis = state.layout.direction === 'vertical' ? 'y' : 'x';
  state.drag = {
    resizer, pointerId: event.pointerId, axis,
    start: axis === 'x' ? event.clientX : event.clientY,
    before: resizer.dataset.before, after: resizer.dataset.after,
    layout: normalizeLayout(state.layout, state.filter),
  };
  resizer.setPointerCapture?.(event.pointerId);
  document.body.classList.add('is-resizing');
  document.body.classList.toggle('is-resizing-vertical', state.layout.direction === 'vertical');
  event.preventDefault();
}

function onResizePointerMove(event) {
  const drag = state.drag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  const current = drag.axis === 'x' ? event.clientX : event.clientY;
  const delta = current - drag.start;
  state.layout = resizePair(drag.layout, drag.before, drag.after, delta);
  renderLayout();
  event.preventDefault();
}

function onResizePointerUp(event) {
  if (!state.drag || event.pointerId !== state.drag.pointerId) return;
  state.drag.resizer.releasePointerCapture?.(event.pointerId);
  state.drag = null;
  document.body.classList.remove('is-resizing');
  document.body.classList.remove('is-resizing-vertical');
  persistLocal();
  renderLayout();
  scheduleServerSave();
}

function onResizerKeyDown(event) {
  const resizer = event.target.closest?.('.resizer');
  if (!resizer) return;
  const vertical = state.layout.direction === 'vertical';
  let delta = 0;
  if (event.key === 'ArrowLeft' && !vertical) delta = -24;
  if (event.key === 'ArrowRight' && !vertical) delta = 24;
  if (event.key === 'ArrowUp' && vertical) delta = -24;
  if (event.key === 'ArrowDown' && vertical) delta = 24;
  if (!delta) return;
  event.preventDefault();
  const next = resizePair(state.layout, resizer.dataset.before, resizer.dataset.after, delta);
  commitLayout(next);
}

function onDirectionToggle() {
  captureScroll();
  state.layout.direction = state.layout.direction === 'horizontal' ? 'vertical' : 'horizontal';
  persistLocal();
  renderLayout({ restoreScroll: true });
  scheduleServerSave();
  showToast(`已切换为${state.layout.direction === 'horizontal' ? '横向分屏' : '纵向分屏'}；尺寸仍按当前 profile 独立保存。`);
}

function onPresetClick(event) {
  const button = event.target.closest?.('[data-preset]');
  if (!button) return;
  commitLayout(applyPreset(state.layout, button.dataset.preset));
  showToast(`已应用“${button.textContent.trim()}”布局；仅更新 ${scopeLabel()}。`);
}

let breakpointTimer = 0;
function onWindowResize() {
  updateFitStatus();
  clearTimeout(breakpointTimer);
  breakpointTimer = window.setTimeout(() => {
    if (!els.autoBreakpoint.checked) return;
    const next = breakpointForWidth(window.innerWidth);
    if (next === state.scope.breakpoint) return;
    els.breakpoint.value = next;
    loadScope({ ...state.scope, breakpoint: next }, {
      filter: state.filter, useStoredFilter: true,
    });
  }, 180);
}

function wireEvents() {
  els.device.addEventListener('change', onScopeControlChange);
  els.task.addEventListener('change', onScopeControlChange);
  els.breakpoint.addEventListener('change', onScopeControlChange);
  els.filter.addEventListener('change', onFilterChange);
  els.direction.addEventListener('click', onDirectionToggle);
  for (const button of els.presetButtons) button.addEventListener('click', onPresetClick);
  els.simulateConflict.addEventListener('click', simulateConcurrentWrite);
  els.resetLayout.addEventListener('click', resetCurrentLayout);
  els.openSession.addEventListener('click', openWorkspaceSession);
  els.failSession.addEventListener('click', failCurrentStep);
  els.reopenSession.addEventListener('click', reopenWorkspaceSession);
  els.simulateLate.addEventListener('click', simulateLateData);
  els.panels.addEventListener('click', onPanelsClick);
  els.panels.addEventListener('focusin', onPanelsFocusIn);
  els.panels.addEventListener('scroll', onPanelScroll, true);
  els.panels.addEventListener('pointerdown', onResizePointerDown);
  els.panels.addEventListener('keydown', onResizerKeyDown);
  window.addEventListener('pointermove', onResizePointerMove, { passive: false });
  window.addEventListener('pointerup', onResizePointerUp);
  window.addEventListener('pointercancel', onResizePointerUp);
  window.addEventListener('resize', onWindowResize);
  window.addEventListener('beforeunload', persistLocal);
}

async function boot() {
  buildPanels(els.panels, 'horizontal');
  wireEvents();
  const saved = repo.load(state.scope, 'all');
  state.localSaved = saved.saved;
  state.layout = normalizeLayout(saved.layout, saved.layout.filter || 'all');
  state.filter = state.layout.filter || 'all';
  syncControls();
  syncSessionControls();
  renderLayout({ restoreScroll: true, restoreFocus: true });
  await loadScopeData(saved.saved);
}

boot();
