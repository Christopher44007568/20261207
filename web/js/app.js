// DOM wiring: connects the orientation manager, session store and phase
// controller to the control page, including the rotation click guard,
// re-measurement after orientation changes, and the audit/archive panels.

import { OrientationManager, PORTRAIT, LANDSCAPE } from './orientation.js';
import { SessionStore } from './session.js';
import { ApiClient } from './api.js';
import { PhaseController } from './phase.js';

const $ = (id) => document.getElementById(id);

const els = {
  root: document.documentElement,
  guard: $('rotation-guard'),
  filter: $('filter-select'),
  versionBadge: $('version-badge'),
  lockBadge: $('lock-badge'),
  btnPortrait: $('btn-portrait'),
  btnLandscape: $('btn-landscape'),
  btnFollow: $('btn-follow'),
  previewPhase: $('preview-phase'),
  dataSource: $('data-source'),
  metrics: $('metrics'),
  stepList: $('step-list'),
  btnPrev: $('btn-prev'),
  btnNext: $('btn-next'),
  note: $('note-input'),
  draftFlag: $('draft-flag'),
  btnConfirm: $('btn-confirm'),
  btnVersionEvent: $('btn-version-event'),
  failStep: $('fail-step-select'),
  btnStale: $('btn-stale-demo'),
  audit: $('audit-list'),
  archives: $('archive-list'),
  toast: $('toast'),
};

const api = new ApiClient('');
const phaseController = new PhaseController({
  api,
  storage: window.localStorage,
});

let session;
let orientation;
let toastTimer;

function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2600);
}

function measureOperableArea() {
  const layout = $('layout');
  const rect = layout.getBoundingClientRect();
  return {
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    at: new Date().toISOString(),
  };
}

function setGuard(on) {
  els.guard.hidden = !on;
  // Pointer-events lock is the last line of defence: even if a synthetic
  // click escapes the overlay, controls cannot be activated while rotating.
  els.root.style.pointerEvents = on ? 'none' : '';
}

function applyOrientationClass(kind) {
  els.root.dataset.orientation = kind;
  els.previewPhase.textContent = kind;
}

function renderSteps() {
  els.stepList.innerHTML = '';
  session.steps.forEach((step) => {
    const li = document.createElement('li');
    li.className = 'step-item';
    if (step.id === session.currentStepId) li.classList.add('current');
    if (session.isConfirmed(step.id)) li.classList.add('done');
    li.dataset.stepId = step.id;
    li.innerHTML = `<span>${step.id}</span><div><strong>${step.name}</strong><br /><small>要求方向：${step.requires}</small></div>`;
    li.addEventListener('click', () => {
      const blocked = orientation.shouldBlockInteraction() ? 'rotating' : null;
      if (session.goToStep(step.id, blocked)) {
        renderSteps();
        syncNote();
      } else if (blocked) {
        toast('旋转中，步骤切换已忽略');
      }
    });
    els.stepList.appendChild(li);
  });
  els.btnPrev.disabled = session.currentIndex <= 0;
  els.btnNext.disabled = session.currentIndex >= session.steps.length - 1;
}

function syncNote() {
  const step = session.currentStep;
  if (!step) return;
  els.note.value = session.noteFor(step.id);
  const submitted = session.isConfirmed(step.id);
  els.draftFlag.hidden = submitted || !els.note.value;
  els.btnConfirm.disabled = submitted;
  els.btnConfirm.textContent = submitted ? '该步骤已确认' : '提交确认结果';
}

function renderAudit() {
  els.audit.innerHTML = '';
  phaseController.audit.list().slice().reverse().forEach((entry) => {
    const li = document.createElement('li');
    li.className = `status-${entry.status}`;
    li.textContent =
      `${entry.at.slice(11, 19)} [${entry.status}] ${entry.kind} ` +
      `${entry.filter}/${entry.phase} v${entry.version ?? '-'} · ` +
      `出处=${entry.dataSource} · 出错步骤=${entry.atStep ?? '无'}` +
      (entry.error ? ` · 错误=${entry.error}` : '');
    els.audit.appendChild(li);
  });
}

function renderArchives() {
  els.archives.innerHTML = '';
  phaseController.guard.archives.forEach((arc) => {
    const li = document.createElement('li');
    li.textContent =
      `${arc.at.slice(11, 19)} ${arc.previousFilter} → ${arc.nextFilter}，` +
      `旧请求序号 ≤ ${arc.lastAcceptedId} 的结果已归档，不再生效`;
    els.archives.appendChild(li);
  });
}

async function loadCurrentSample() {
  const injected = els.failStep.value === 'fetch-sample' ? els.failStep.value : '';
  const result = await phaseController.loadSample({ injectedError: injected });
  if (result) {
    els.versionBadge.textContent = `${result.data.channel} · v${result.version}`;
    els.dataSource.textContent = result.dataSource;
  }
  renderAudit();
}

async function onOrientationSettled(detail) {
  applyOrientationClass(detail.orientation);
  phaseController.setPhase(detail.orientation);
  els.metrics.textContent =
    `${detail.metrics.width} × ${detail.metrics.height} px` +
    (detail.override ? '（按钮替代方向）' : '（跟随设备）');
  await loadCurrentSample();
  renderSteps();
  syncNote();
}

function bindEvents() {
  orientation.addEventListener('rotationstart', () => setGuard(true));
  orientation.addEventListener('rotationend', (e) => {
    setGuard(false);
    onOrientationSettled(e.detail);
  });

  // Capture-phase swallow: clicks generated during rotation never reach
  // application controls even before the overlay paints.
  document.addEventListener(
    'click',
    (event) => {
      if (orientation.shouldBlockInteraction()) {
        event.stopPropagation();
        event.preventDefault();
      }
    },
    true,
  );

  els.btnPortrait.addEventListener('click', () =>
    orientation.requestOrientation(PORTRAIT));
  els.btnLandscape.addEventListener('click', () =>
    orientation.requestOrientation(LANDSCAPE));
  els.btnFollow.addEventListener('click', () => orientation.followDevice());

  els.btnPrev.addEventListener('click', () => {
    const blocked = orientation.shouldBlockInteraction() ? 'rotating' : null;
    if (session.prev(blocked)) renderSteps(), syncNote();
    else if (blocked) toast('旋转中，上一步已忽略');
  });
  els.btnNext.addEventListener('click', () => {
    const blocked = orientation.shouldBlockInteraction() ? 'rotating' : null;
    if (session.next(blocked)) renderSteps(), syncNote();
    else if (blocked) toast('旋转中，下一步已忽略');
  });

  els.note.addEventListener('input', () => {
    const step = session.currentStep;
    if (!step) return;
    session.saveNote(step.id, els.note.value);
    syncNote();
  });

  els.btnConfirm.addEventListener('click', () => {
    const step = session.currentStep;
    if (!step) return;
    const fail = els.failStep.value === 'confirm-result';
    if (fail) {
      phaseController.audit.record({
        kind: 'confirm-error',
        filter: phaseController.filter,
        phase: phaseController.phase,
        version: phaseController.lastResult?.version ?? null,
        dataSource: phaseController.lastResult?.dataSource ?? 'local-session',
        atStep: 'confirm-result',
        status: 'failed',
        error: 'injected confirmation failure; draft retained',
      });
      renderAudit();
      toast('确认失败（演示）：未提交草稿已保留');
      return;
    }
    if (!session.confirmStep(step.id)) {
      toast('请先填写说明再提交');
      return;
    }
    phaseController.confirmResult(phaseController.phase, session.noteFor(step.id));
    renderSteps();
    syncNote();
    renderAudit();
    toast('确认结果已记录，旧请求无法替换该结果');
  });

  els.filter.addEventListener('change', async () => {
    session.archiveForFilter(els.filter.value);
    phaseController.setFilter(els.filter.value);
    renderArchives();
    await loadCurrentSample();
    toast(`已切换到 ${els.filter.value}，旧结果已归档`);
  });

  els.btnVersionEvent.addEventListener('click', async () => {
    const injected =
      els.failStep.value === 'apply-layout' ? els.failStep.value : '';
    const entry = await phaseController.handleBackgroundVersion({
      injectedError: injected,
    });
    renderAudit();
    if (entry) toast(`新版本处理：${entry.status}`);
    else toast('该版本事件已处理过（一次处理）');
  });

  els.btnStale.addEventListener('click', async () => {
    const outcome = await phaseController.simulateLateRequest(async (token) =>
      api.fetchSample({
        filter: phaseController.filter,
        phase: phaseController.phase,
        token,
      }));
    renderAudit();
    toast(outcome.stale ? '旧请求已被丢弃，确认结果未被替换' : '未检测到过期请求');
  });
}

function updateLockBadge() {
  if (!orientation.lockSupported) {
    els.lockBadge.textContent = '设备不支持旋转锁 · 按钮替代';
  } else if (orientation.locked) {
    els.lockBadge.textContent = '旋转已锁定 · 按钮替代';
  } else {
    els.lockBadge.textContent = '跟随设备旋转';
  }
}

async function boot() {
  orientation = new OrientationManager();
  orientation.start(measureOperableArea);
  phaseController.setPhase(orientation.orientation);

  const initial = await api.fetchSample({
    filter: phaseController.filter,
    phase: orientation.orientation,
    token: phaseController.guard.begin(orientation.orientation),
  });
  phaseController.audit.record({
    kind: 'sample-applied',
    filter: phaseController.filter,
    phase: orientation.orientation,
    version: initial.version,
    dataSource: initial.dataSource,
    atStep: null,
    status: 'applied',
  });
  phaseController.lastResult = initial;
  session = new SessionStore(initial.data.steps, window.localStorage);
  applyOrientationClass(orientation.orientation);
  els.versionBadge.textContent = `${initial.data.channel} · v${initial.version}`;
  els.dataSource.textContent = initial.dataSource;
  els.metrics.textContent =
    `${orientation.metrics.width} × ${orientation.metrics.height} px`;

  bindEvents();
  renderSteps();
  syncNote();
  renderAudit();
  renderArchives();
  updateLockBadge();
  orientation.addEventListener('rotationend', updateLockBadge);
}

boot().catch((err) => {
  toast(`启动失败：${err.message}`);
});
