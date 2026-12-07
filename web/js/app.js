import { ApiClient } from './api-client.js';
import { TaskManager } from './task-manager.js';
import { ReadingBudgeter, bindEnvironmentEvents } from './budget-engine.js';

const SAMPLE_PARAGRAPHS = [
  '阅读预算器按段落当前与视口的交叠比例计量用量，而不是简单地记录“看过”。',
  'IntersectionObserver 的回调在快速滚动时会高频触发，任何中间批次都不能直接入账。',
  '只有保持稳定一段时间的可见集合才会被提交，临时掠过的段落不影响预算。',
  '当用户切换到其他标签页时，页面进入 hidden 状态，计数必须立即暂停。',
  '恢复可见后会创建全新的观察周期，隐藏前的旧可见集合不会被重新计算。',
  'Web 字体加载完成可能改变所有段落的高度，布局变化后需要重新观察。',
  '字体替换会产生新的 epoch，旧观察者的延迟回调到达时会被直接丢弃。',
  '预算达到预警比例时界面提前提示，超过预算时给出明确的超限读数。',
  '过滤条件或所选对象更新后会开启新任务，已经存在的操作继续在后台运行。',
  '任务完成后历史只读，任何快照、epoch 或临时稿写入都会被拒绝。',
  '临时稿始终绑定原任务，恢复时只能回到它所属的那个阅读任务。',
  '所有提交都携带 epoch，服务端拒绝旧集合，保证预算永远基于当前集合。',
];

const $ = (sel) => document.querySelector(sel);

const state = {
  api: new ApiClient({ clientVersion: '1.2.0' }),
  manager: null,
  engine: null,
  cleanupEnv: null,
  apiOnline: true,
};

function renderArticle() {
  const article = $('#article');
  article.innerHTML = '';
  SAMPLE_PARAGRAPHS.forEach((text, index) => {
    const p = document.createElement('p');
    p.dataset.paragraphId = `p${index + 1}`;
    p.__paragraphId = `p${index + 1}`;
    p.textContent = `${index + 1}. ${text}`;
    article.appendChild(p);
  });
}

function paragraphElements() {
  return [...document.querySelectorAll('#article p')].map((el) => ({
    id: el.__paragraphId,
    el,
  }));
}

async function checkVersion() {
  const banner = $('#version-banner');
  try {
    const result = await state.api.checkVersion('1.0.0');
    banner.textContent = result.satisfies
      ? `客户端 ${state.api.clientVersion} 满足最低版本要求`
      : `客户端 ${state.api.clientVersion} 低于要求版本`;
    banner.className = `version ${result.satisfies ? 'ok' : 'bad'}`;
  } catch {
    state.apiOnline = false;
    banner.textContent = 'API 离线：仅使用本地预算引擎';
    banner.className = 'version bad';
  }
}

function readFilterForm() {
  const form = $('#filter-form');
  const data = new FormData(form);
  return {
    filter: {
      objectId: data.get('objectId'),
      condition: data.get('condition'),
    },
    budget: Number(data.get('budget')),
    warningThreshold: Number(data.get('warningThreshold')),
  };
}

async function startTask(event) {
  event.preventDefault();
  const { filter, budget, warningThreshold } = readFilterForm();

  if (state.cleanupEnv) state.cleanupEnv();

  if (state.apiOnline) {
    try {
      state.manager = new TaskManager(state.api);
      const task = await state.manager.applyFilter(filter);
      $('#task-meta').textContent = `任务 ${task.id} · epoch ${task.activeEpoch} · 状态 ${task.status}`;
    } catch (err) {
      state.apiOnline = false;
      $('#draft-hint').textContent = `服务端任务创建失败（${err.message}），切换为纯本地模式`;
    }
  }

  startEngine(budget, warningThreshold);
  await refreshHistory();
}

function startEngine(budget, warningThreshold) {
  state.engine?.dispose();
  state.engine = new ReadingBudgeter({
    paragraphs: paragraphElements(),
    budget,
    warningThreshold,
    settleDelayMs: 160,
    documentRef: document,
    observerFactory: (callback) =>
      new IntersectionObserver(callback, {
        root: null,
        rootMargin: '0px',
        threshold: [0, 0.25, 0.5, 0.75, 1],
      }),
    onUpdate: renderBudget,
    onEpochsInvalidated: handleEpochInvalidation,
  });
  state.engine.start();
  const unbindEnv = bindEnvironmentEvents(state.engine, {
    documentRef: document,
    fontSetRef: document.fonts,
  });
  state.cleanupEnv = () => {
    unbindEnv();
    state.cleanupEnv = null;
  };
}

async function handleEpochInvalidation({ epoch, reason }) {
  // The first observer lines up with the freshly created task's epoch 1;
  // only later invalidations (hidden / visible / font swap / new paragraphs)
  // need to move the server epoch forward.
  if (reason === 'start') {
    $('#task-meta').textContent =
      `当前 epoch ${epoch}（${reason}）` + (state.manager ? ` · 任务 ${state.manager.currentTaskId}` : '');
    return;
  }
  if (state.manager && state.apiOnline) {
    try {
      await state.manager.bumpEpoch(reason);
    } catch {
      /* read-only or offline: local epoch still protects the budget */
    }
  }
  $('#task-meta').textContent =
    `当前 epoch ${epoch}（${reason}）` + (state.manager ? ` · 任务 ${state.manager.currentTaskId}` : '');
}

function renderBudget(snapshot) {
  const card = $('#budget-card');
  card.dataset.status = snapshot.status;
  $('#budget-status').textContent = snapshot.paused
    ? '暂停中'
    : { ok: '正常', warning: '接近预算上限', over: '已超预算' }[snapshot.status];
  $('#budget-used').textContent = snapshot.used;
  $('#budget-total').textContent = snapshot.budget;
  $('#budget-remaining').textContent = `剩余 ${snapshot.remaining}`;
  $('#paused-badge').classList.toggle('hidden', !snapshot.paused);
  $('#meter-fill').style.width =
    `${Math.min(100, (snapshot.used / Math.max(snapshot.budget, 0.0001)) * 100)}%`;

  const warning = $('#budget-warning');
  if (snapshot.status === 'over') {
    warning.textContent = `内容已超出阅读预算 ${snapshot.overBy}，旧可见集合未参与本次计算。`;
  } else if (snapshot.status === 'warning') {
    warning.textContent = '用量已达到预警比例，请提前控制后续阅读内容。';
  } else {
    warning.textContent = '';
  }

  const visibleIds = new Set(snapshot.paragraphs.map((p) => p.paragraphId));
  document.querySelectorAll('#article p').forEach((el) => {
    el.classList.toggle('visible', visibleIds.has(el.__paragraphId));
  });

  if (snapshot.reason === 'stable' && state.manager && state.apiOnline) {
    state.manager.submitStableSnapshot(snapshot).catch(() => {});
  }
}

async function saveDraft() {
  const body = $('#draft-body').value;
  if (!state.manager || !state.apiOnline) {
    $('#draft-hint').textContent = '离线模式下临时稿仅保存在浏览器本地。';
    return;
  }
  try {
    await state.manager.saveDraft(body);
    $('#draft-hint').textContent = '临时稿已与当前任务绑定保存。';
  } catch (err) {
    $('#draft-hint').textContent = err.message;
  }
}

async function recoverDraft() {
  if (!state.manager?.currentTaskId) {
    $('#draft-hint').textContent = '请先开启任务，再恢复对应的临时稿。';
    return;
  }
  try {
    const { draft, mismatch } = await state.manager.restore(state.manager.currentTaskId);
    if (mismatch) {
      $('#draft-hint').textContent = '临时稿属于其他任务，已拒绝恢复。';
      return;
    }
    $('#draft-body').value = draft?.body ?? '';
    $('#draft-hint').textContent = draft?.body ? '临时稿已随原任务恢复。' : '该任务没有可恢复的临时稿。';
  } catch (err) {
    $('#draft-hint').textContent = err.message;
  }
}

async function completeTask() {
  if (!state.manager?.currentTaskId) return;
  await state.manager.completeCurrent();
  $('#draft-body').value = '';
  $('#draft-hint').textContent = '任务已完成，历史转为只读；现有其他操作不受影响。';
  await refreshHistory();
}

async function refreshHistory() {
  if (!state.apiOnline) return;
  const tasks = await state.manager?.listHistory().catch(() => []) ?? [];
  const list = $('#history-list');
  list.innerHTML = '';
  for (const task of tasks) {
    const li = document.createElement('li');
    li.className = task.status;
    li.textContent = `${task.filter.objectId} · ${task.filter.condition}`;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${task.id} · ${task.status} · 快照 ${task.snapshots?.length ?? 0} · epoch ${task.activeEpoch}`;
    li.appendChild(meta);
    list.appendChild(li);
  }
}

function bindUI() {
  $('#filter-form').addEventListener('submit', startTask);
  $('#save-draft').addEventListener('click', saveDraft);
  $('#recover-draft').addEventListener('click', recoverDraft);
  $('#complete-task').addEventListener('click', completeTask);
}

renderArticle();
bindUI();
checkVersion();
