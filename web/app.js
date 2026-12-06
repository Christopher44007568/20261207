import { DownloadQueue } from './download-queue.js';

const state = {
  sources: new Map(), // sourceId -> 来源对象（可被移除）
  removedSnapshots: new Map(), // sourceId -> 移除前快照，供任务定位来源与版本
  queue: null,
};

const el = (id) => document.getElementById(id);

function buildUrl(source) {
  const params = new URLSearchParams();
  if (el('opt-flaky').checked) params.set('flaky', source.id);
  if (el('opt-fail').checked) params.set('fail', '500');
  if (el('opt-delay').checked) params.set('delay', '400ms');
  const query = params.toString();
  return query ? `${source.url}${source.url.includes('?') ? '&' : '?'}${query}` : source.url;
}

async function loadProxyVersion() {
  try {
    const response = await fetch('/version');
    const data = await response.json();
    el('proxy-version').textContent = data.version;
    el('proxy-dot').className = 'dot ok';
  } catch {
    el('proxy-version').textContent = '代理不可达（请通过 Go 代理打开页面）';
    el('proxy-dot').className = 'dot bad';
  }
}

function createQueue() {
  if (state.queue) state.queue.close();
  state.queue = new DownloadQueue({
    concurrency: Number(el('concurrency').value) || 3,
    maxRetries: Number(el('max-retries').value) || 0,
    retryBaseDelayMs: 300,
  });
  const rerender = () => {
    renderTasks();
    renderSummary();
  };
  [
    'task-enqueued', 'task-started', 'task-progress', 'task-attempt',
    'task-retry', 'task-succeeded', 'task-failed', 'task-canceled',
    'task-requeued', 'task-done', 'queue-drained', 'queue-paused', 'queue-resumed',
  ].forEach((name) => state.queue.addEventListener(name, rerender));
  state.queue.addEventListener('queue-closed', () => {
    el('btn-pause').disabled = true;
    el('btn-resume').disabled = true;
    el('btn-enqueue-selected').disabled = true;
    renderTasks();
    renderSummary();
  });
  syncPauseButtons();
}

function syncPauseButtons() {
  const queue = state.queue;
  el('btn-pause').disabled = !queue || queue.closed || queue.paused;
  el('btn-resume').disabled = !queue || queue.closed || !queue.paused;
}

function renderSources() {
  const list = el('source-list');
  list.replaceChildren();
  if (state.sources.size === 0) {
    const empty = document.createElement('li');
    empty.className = 'source-item';
    empty.textContent = '暂无来源，先添加一个 mock 文件。';
    list.append(empty);
    return;
  }
  for (const source of state.sources.values()) {
    const item = document.createElement('li');
    item.className = 'source-item';
    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = source.label;
    const urlLine = document.createElement('div');
    urlLine.className = 'url';
    urlLine.textContent = source.url;
    meta.append(name, urlLine);

    const version = document.createElement('span');
    version.className = 'badge';
    version.textContent = source.version ? `版本 ${source.version}` : '未标版本';

    const enqueueBtn = document.createElement('button');
    enqueueBtn.type = 'button';
    enqueueBtn.className = 'ghost';
    enqueueBtn.textContent = '下载';
    enqueueBtn.addEventListener('click', () => enqueueSource(source.id));

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'ghost danger';
    removeBtn.textContent = '移除来源';
    removeBtn.addEventListener('click', () => removeSource(source.id));

    item.append(meta, version, enqueueBtn, removeBtn);
    list.append(item);
  }
}

function removeSource(sourceId) {
  const source = state.sources.get(sourceId);
  if (!source) return;
  // 仅移除界面来源对象；快照保留在 removedSnapshots，任务仍能定位来源与版本。
  state.removedSnapshots.set(sourceId, { ...source, removedAt: Date.now() });
  state.sources.delete(sourceId);
  renderSources();
}

function enqueueSource(sourceId) {
  const source = state.sources.get(sourceId) || state.removedSnapshots.get(sourceId);
  if (!source || !state.queue || state.queue.closed) return;
  state.queue.enqueue({
    url: buildUrl(source),
    filename: source.label,
    source: { id: source.id, label: source.label, version: source.version, url: source.url },
  });
  renderTasks();
  renderSummary();
}

function renderTasks() {
  const list = el('task-list');
  list.replaceChildren();
  const tasks = state.queue ? state.queue.listTasks() : [];
  if (tasks.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'task-item';
    empty.textContent = '暂无任务。';
    list.append(empty);
    syncPauseButtons();
    return;
  }
  for (const task of tasks) {
    list.append(renderTaskItem(task));
  }
  syncPauseButtons();
}

function renderTaskItem(task) {
  const item = document.createElement('li');
  item.className = 'task-item';

  const head = document.createElement('div');
  head.className = 'task-head';
  const title = document.createElement('span');
  title.className = 'task-title';
  title.textContent = task.filename;
  const stateBadge = document.createElement('span');
  stateBadge.className = `badge state-${task.state}`;
  stateBadge.textContent = `${task.state} · 第 ${task.attempts} 次尝试`;
  head.append(title, stateBadge);

  const removed = state.removedSnapshots.has(task.source.id) && !state.sources.has(task.source.id);
  const sub = document.createElement('div');
  sub.className = 'task-sub';
  const sourceTag = removed ? '来源已移除（快照定位）' : '来源';
  sub.textContent =
    `${sourceTag}: ${task.source.label} [${task.source.id}] · ` +
    `版本: ${task.source.version || '未知'} · 响应版本: ${task.version || '—'}`;
  if (removed) {
    const removedBadge = document.createElement('span');
    removedBadge.className = 'badge removed';
    removedBadge.textContent = '来源对象已移除';
    head.append(removedBadge);
  }

  const progress = document.createElement('div');
  progress.className = 'progress';
  const bar = document.createElement('span');
  bar.style.width = `${Math.round(task.progress * 100)}%`;
  progress.append(bar);

  item.append(head, sub, progress);

  if (task.error) {
    const errorBox = document.createElement('div');
    errorBox.className = 'error-box';
    errorBox.textContent =
      `${task.error.name}: ${task.error.message} · ` +
      `定位来源 ${task.error.sourceId}@${task.error.sourceVersion || '未知'}`;
    item.append(errorBox);
  }

  const actions = document.createElement('div');
  actions.className = 'task-actions';
  if (task.state === 'queued' || task.state === 'running') {
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'ghost danger';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => state.queue.cancel(task.id));
    actions.append(cancelBtn);
  }
  if (task.state === 'failed' || task.state === 'canceled') {
    const retryBtn = document.createElement('button');
    retryBtn.className = 'ghost';
    retryBtn.textContent = '重试';
    retryBtn.addEventListener('click', () => state.queue.retry(task.id));
    actions.append(retryBtn);
  }
  if (task.state === 'succeeded' && task.objectUrl) {
    const saveBtn = document.createElement('a');
    saveBtn.className = 'ghost';
    saveBtn.textContent = '保存文件';
    saveBtn.href = task.objectUrl;
    saveBtn.download = task.filename;
    saveBtn.style.textDecoration = 'none';
    saveBtn.style.display = 'inline-block';
    actions.append(saveBtn);
  }
  if (actions.children.length > 0) item.append(actions);
  return item;
}

function renderSummary() {
  const box = el('summary');
  box.replaceChildren();
  if (!state.queue) return;
  const summary = state.queue.getSummary();
  const cells = [
    ['总任务', summary.total],
    ['成功', summary.succeeded],
    ['失败', summary.failed],
    ['取消', summary.canceled],
    ['运行中', summary.running],
    ['等待中', summary.queued],
    ['总尝试次数', summary.totalAttempts],
    ['下载字节', summary.bytes],
  ];
  for (const [label, num] of cells) {
    const cell = document.createElement('div');
    cell.className = 'cell';
    const numEl = document.createElement('div');
    numEl.className = 'num';
    numEl.textContent = String(num);
    const labelEl = document.createElement('div');
    labelEl.className = 'label';
    labelEl.textContent = label;
    cell.append(numEl, labelEl);
    box.append(cell);
  }
}

function bindEvents() {
  el('source-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const id = `src-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    state.sources.set(id, {
      id,
      label: el('source-label').value.trim(),
      url: el('source-url').value.trim(),
      version: el('source-version').value.trim() || undefined,
    });
    event.target.reset();
    renderSources();
  });

  el('btn-enqueue-selected').addEventListener('click', () => {
    for (const sourceId of state.sources.keys()) enqueueSource(sourceId);
  });
  el('btn-pause').addEventListener('click', () => {
    state.queue.pause();
    syncPauseButtons();
  });
  el('btn-resume').addEventListener('click', () => {
    state.queue.resume();
    syncPauseButtons();
  });
  el('btn-close').addEventListener('click', () => {
    state.queue.close();
    syncPauseButtons();
  });
  el('concurrency').addEventListener('change', createQueue);
  el('max-retries').addEventListener('change', createQueue);
}

function seedSources() {
  const seeds = [
    { label: '示例 Alpha', url: '/mock/alpha.txt', version: 'v1.0' },
    { label: '示例 Beta', url: '/mock/beta.txt', version: 'v1.1' },
  ];
  for (const seed of seeds) {
    const id = `src-${seed.label}`;
    state.sources.set(id, { id, ...seed });
  }
}

loadProxyVersion();
seedSources();
createQueue();
bindEvents();
renderSources();
renderTasks();
renderSummary();
