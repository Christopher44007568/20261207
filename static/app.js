import { FrameBudgetAnalyzer, STATUS, computeStats, frameTotal } from './analyzer.js';

const el = (id) => document.getElementById(id);

const analyzer = new FrameBudgetAnalyzer({ baseUrl: '', pollIntervalMs: 300 });

function setButtons(status) {
  el('btn-start').disabled = status === STATUS.RUNNING || status === STATUS.PAUSED;
  el('btn-pause').disabled = status !== STATUS.RUNNING;
  el('btn-resume').disabled = status !== STATUS.PAUSED;
  el('btn-switch').disabled = status === STATUS.ENDED || status === STATUS.IDLE;
  el('btn-destroy').disabled = status === STATUS.ENDED || status === STATUS.IDLE;
}

function showError(message) {
  const banner = el('error-banner');
  if (!message) {
    banner.classList.add('hidden');
    banner.textContent = '';
    return;
  }
  banner.textContent = message;
  banner.classList.remove('hidden');
}

function renderPhases(stats) {
  const tbody = el('phase-table').querySelector('tbody');
  tbody.innerHTML = '';
  for (const phase of stats.phases) {
    const tr = document.createElement('tr');
    const avg = phase.averageMs === null ? '<span class="missing-tag">无有效采样</span>' : phase.averageMs;
    tr.innerHTML = `<td>${phase.name}</td><td>${phase.samples}</td><td>${phase.missing}</td><td>${avg}</td><td>${phase.maxMs}</td>`;
    tbody.appendChild(tr);
  }
}

function renderOverBudget(stats) {
  const tbody = el('over-table').querySelector('tbody');
  tbody.innerHTML = '';
  el('over-empty').classList.toggle('hidden', stats.overBudgetCount > 0);
  for (const item of stats.overBudget.slice(-20)) {
    const tr = document.createElement('tr');
    tr.className = 'over';
    tr.innerHTML = `<td>#${item.seq}</td><td>${item.scenario}</td><td>${item.total}</td><td>${item.budgetMs}</td><td>${item.dominantPhase ?? '—'}</td><td>${item.missingPhases}</td>`;
    tbody.appendChild(tr);
  }
}

function renderFrames(frames) {
  const list = el('frame-list');
  list.innerHTML = '';
  for (const frame of frames.slice(-15)) {
    const total = frameTotal(frame);
    const over = total > frame.budgetMs;
    const widthPct = Math.min(100, (total / frame.budgetMs) * 100);
    const missing = frame.phases.filter((phase) => phase.cost === null || phase.cost === undefined).length;
    const row = document.createElement('div');
    row.className = `frame-row${over ? ' over' : ''}`;
    row.innerHTML = `
      <span>#${frame.seq}</span>
      <span>${frame.scenario}</span>
      <div class="bar"><div class="bar-fill${over ? ' over' : ''}" style="width:${widthPct}%"></div></div>
      <span>${total} ms${missing ? ` <span class="missing-tag">缺${missing}</span>` : ''}</span>`;
    list.appendChild(row);
  }
}

function render(snapshot) {
  el('stat-status').textContent = snapshot.status;
  el('stat-session').textContent = snapshot.sessionId ?? '—';
  el('stat-frames').textContent = String(snapshot.frameCount);
  el('stat-over').textContent = String(snapshot.stats.overBudgetCount);
  el('stat-avg').textContent = snapshot.stats.averageTotalMs === null
    ? '—'
    : `${snapshot.stats.averageTotalMs} ms`;
  el('stat-handles').textContent = String(snapshot.tempHandleCount);
  showError(snapshot.lastError);
  renderPhases(snapshot.stats);
  renderOverBudget(snapshot.stats);
}

analyzer.on((event, snapshot) => {
  render(snapshot);
  setButtons(snapshot.status);
  if (event.type === 'sample') {
    renderFrames([...analyzer.frames]);
  }
  if (event.type === 'start' || event.type === 'page') {
    renderFrames([]);
  }
});

el('btn-start').addEventListener('click', async () => {
  showError('');
  try {
    await analyzer.start(el('scenario').value);
  } catch (error) {
    showError(error.message);
  }
});
el('btn-pause').addEventListener('click', () => analyzer.pause());
el('btn-resume').addEventListener('click', () => analyzer.resume());

// 切换页面：结束上一页全部观察，再以当前所选场景创建新会话。
el('btn-switch').addEventListener('click', async () => {
  try {
    await analyzer.switchPage(el('scenario').value);
  } catch (error) {
    showError(error.message);
  }
});

// 收尾：中止在途请求、释放临时句柄、移除监听并结束后端会话。
el('btn-destroy').addEventListener('click', async () => {
  await analyzer.destroy();
  render(analyzer.snapshot());
  setButtons(analyzer.snapshot().status);
  renderFrames([]);
});

// 页面卸载时同样必须完成收尾，避免监听与临时句柄泄漏。
window.addEventListener('pagehide', () => {
  analyzer.destroy('pagehide');
});

async function checkHealth() {
  try {
    const response = await fetch('/api/health');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    el('health-dot').className = 'dot ok';
    el('health-text').textContent = 'Go 数据模拟器在线';
  } catch {
    el('health-dot').className = 'dot bad';
    el('health-text').textContent = '模拟器不可达（请通过 Go 服务打开页面）';
  }
}

setButtons(STATUS.IDLE);
checkHealth();
render({
  status: STATUS.IDLE,
  sessionId: null,
  frameCount: 0,
  lastError: null,
  tempHandleCount: 0,
  stats: computeStats([]),
});
