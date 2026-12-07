import { IDBStore } from './store.js';
import { Bus } from './bus.js';
import { Arbiter, Status, Priority } from './engine.js';
import { GoTransport } from './transport.js';
import {
  uuid, fmtTime, fmtDateTime, fmtRelative, countdown,
  escapeHtml as esc, shortId, truncate,
} from './util.js';
import { runDemo } from './demo.js';

const TARGETS = ['notes/daily', 'notes/meeting', 'project/plan', 'draft/inbox'];

const SEED_CONTENT = {
  'notes/daily': '每日笔记\n- 仲裁面板：优先级队列 + 锁版本\n- 高优先级保存走快车道，草稿走公平队列',
  'notes/meeting': '会议纪要\n议题：多标签页写入仲裁、冲突双方保留、合并后提交。',
  'project/plan': '项目计划\n1. IndexedDB 存储与仲裁引擎\n2. Go 版本化读写服务\n3. 冲突合并与重试幂等',
  'draft/inbox': '草稿箱：随时记录的低优先级想法，不会阻塞高优先级保存。',
};
const SEED_TIME = Date.UTC(2026, 11, 6, 23, 58, 31);

const params = new URLSearchParams(location.search);
const numParam = (key, fallback) => {
  const value = Number(params.get(key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

function resolveTabId() {
  const existing = sessionStorage.getItem('ldb-tab-id');
  if (existing) return existing;
  const id = uuid('tab');
  sessionStorage.setItem('ldb-tab-id', id);
  return id;
}

const tabId = resolveTabId();
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const UI = {
  tab: 'requests',
  target: TARGETS[0],
  reqFilter: 'all',
  mergeDrafts: new Map(),
  identityReleased: false,
  demoRunning: false,
  service: { health: null, faults: {}, ops: [], identities: [] },
};

let db;
let bus;
let engine;
let transport;
let renderChain = Promise.resolve();

const ctx = {
  UI,
  get db() { return db; },
  get engine() { return engine; },
  get transport() { return transport; },
  bus: null,
  toast,
  openModal,
  closeModal,
  selectTarget,
  switchTab,
  refresh: scheduleRender,
  setComposer: (value) => { $('#composer-content').value = value; },
};

// ---------------------------------------------------------------------------
// Boot / seed
// ---------------------------------------------------------------------------

async function seedIfEmpty() {
  const existing = await db.all('docs');
  if (existing.length > 0) return;
  const now = Date.now();
  for (const [index, target] of TARGETS.entries()) {
    const ts = SEED_TIME + index * 1000;
    await db.put('docs', target, {
      target, content: SEED_CONTENT[target], rev: 1,
      updatedAt: ts, lastWriteAt: ts, writerTab: 'seed',
    });
    await db.put('versions', `${target}@v1`, {
      id: `${target}@v1`, target, rev: 1, content: SEED_CONTENT[target],
      updatedAt: ts, writerTab: 'seed', source: 'seed',
    });
  }
  // A little delivery history so the queue panel is never empty on first paint.
  const history = [
    { id: 'req-seed-1', requestId: 'req-seed-1', opId: 'req-seed-1', target: 'project/plan', kind: 'write', priority: Priority.HIGH, content: SEED_CONTENT['project/plan'], baseRev: 1, requestVersion: 1, tabId: 'seed', status: Status.DELIVERED, attempts: 1, createdAt: SEED_TIME + 21000, updatedAt: SEED_TIME + 21500, nextAttemptAt: SEED_TIME, lastError: null, conflictId: null, receipt: { ok: true, kind: 'write_result', servedVersion: 1 }, committedRev: 1 },
    { id: 'req-seed-2', requestId: 'req-seed-2', opId: 'req-seed-2', target: 'draft/inbox', kind: 'write', priority: Priority.LOW, content: SEED_CONTENT['draft/inbox'], baseRev: 1, requestVersion: 2, tabId: 'seed', status: Status.DELIVERED, attempts: 1, createdAt: SEED_TIME + 37000, updatedAt: SEED_TIME + 37600, nextAttemptAt: SEED_TIME, lastError: null, conflictId: null, receipt: { ok: true, kind: 'write_result', servedVersion: 1 }, committedRev: 1 },
  ];
  for (const req of history) await db.put('requests', req.id, req);
  await db.put('journal', 'evt-seed-1', { id: 'evt-seed-1', ts: SEED_TIME, type: 'enqueue', message: '面板初始化：IndexedDB 存储已就绪，4 个读写目标已播种', });
  await db.put('journal', 'evt-seed-2', { id: 'evt-seed-2', ts: now, type: 'identity', message: `本页身份 ${tabId} 启动，等待仲裁调度`, });
}

async function boot() {
  db = await IDBStore.open();
  await seedIfEmpty();
  bus = new Bus('ldb-arb-panel');
  transport = new GoTransport({ baseUrl: location.origin, tabId });
  ctx.bus = bus;

  engine = new Arbiter({
    db, bus, transport, tabId,
    leaseMs: numParam('lease', 5000),
    agingStepMs: numParam('aging', 4000),
    starveMs: numParam('starve', 10000),
    tickIntervalMs: numParam('tick', 250),
  });
  window.__arb = { UI, engine, db, bus, transport, ctx, tabId };

  await engine.registerIdentity();
  engine.switchTarget(UI.target);
  engine.start();

  const doc = await db.get('docs', UI.target);
  $('#composer-content').value = doc?.content ?? '';

  wireStaticEvents();
  subscribeBus();
  await pollService();
  renderAll();

  setInterval(() => { renderChrome(); tickCountdowns(); }, 1000);
  setInterval(() => { pollService().then(() => { if (UI.tab === 'service') renderActive(); renderFaultControls(); }); }, 2500);
  setInterval(() => {
    if (!UI.identityReleased) engine.heartbeatIdentity([UI.target]).catch(() => {});
  }, 2000);
  setInterval(scheduleRender, 4000);

  window.addEventListener('pagehide', () => {
    try { transport.beaconReleaseIdentity(tabId); } catch { /* best effort */ }
    engine.shutdown().catch(() => {});
  });
  window.addEventListener('beforeunload', () => {
    try { transport.beaconReleaseIdentity(tabId); } catch { /* best effort */ }
  });

  toast('仲裁面板已就绪：可点击「一键演示」查看优先级、冲突、重试与切换竞速', 'success', {
    label: '开始演示', action: () => runDemo('guided', ctx),
  });
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function wireStaticEvents() {
  $('#tabbar').addEventListener('click', (event) => {
    const tab = event.target.closest('.tab');
    if (tab) switchTab(tab.dataset.tab);
  });
  $('#modal-close').addEventListener('click', closeModal);
  $('#modal-root').addEventListener('click', (event) => {
    if (event.target.id === 'modal-root') closeModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeModal();
  });

  $('#btn-submit').addEventListener('click', () => onSubmit(false));
  $('#btn-final-confirm').addEventListener('click', () => onSubmit(true));
  $('#btn-view-read').addEventListener('click', onViewRead);
  $('#btn-open-tab').addEventListener('click', () => window.open(location.href, '_blank', 'noopener'));
  $('#btn-demo').addEventListener('click', () => {
    if (!UI.demoRunning) runDemo('guided', ctx);
  });

  document.addEventListener('click', (event) => {
    const demoButton = event.target.closest('[data-demo]');
    if (demoButton && !UI.demoRunning) runDemo(demoButton.dataset.demo, ctx);
  });

  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-act]');
    if (!trigger) return;
    handleAction(trigger.dataset.act, trigger.dataset, trigger).catch((err) => {
      console.error('[app] action failed', err);
      toast(`操作失败：${err.message}`, 'error');
    });
  });

  document.addEventListener('input', (event) => {
    const merge = event.target.closest('[data-merge-input]');
    if (merge) UI.mergeDrafts.set(merge.dataset.mergeInput, merge.value);
  });
}

function subscribeBus() {
  const debounced = () => scheduleRender();
  ['request-changed', 'docs-changed', 'lock-acquired', 'lock-released', 'lock-reaped',
   'readonly-added', 'journal', 'remote-write', 'view-changed'].forEach((type) =>
    bus.on(type, debounced));
  bus.on('conflict-created', (msg) => {
    scheduleRender();
    toast('检测到锁版本冲突：双方版本与最后写入时间均已保留，等待合并', 'warn', {
      label: '去合并', action: () => switchTab('conflicts'),
    });
    if (msg.conflictId) UI.lastConflictId = msg.conflictId;
  });
  bus.on('conflict-resolved', () => {
    scheduleRender();
    toast('冲突已按用户选择合并并提交', 'success');
  });
  bus.on('identity-released', (msg) => {
    scheduleRender();
    if (msg.tabId !== tabId) toast(`标签 ${shortId(msg.tabId, 12)} 已释放队列身份，其锁与请求可被接管`, 'success');
  });
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

function toast(message, type = '', action = null) {
  const root = $('#toast-root');
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  const msg = document.createElement('span');
  msg.className = 'toast-msg';
  msg.textContent = message;
  node.appendChild(msg);
  if (action) {
    const btn = document.createElement('button');
    btn.className = 'toast-action';
    btn.type = 'button';
    btn.textContent = action.label || '查看';
    btn.addEventListener('click', () => { action.action?.(); node.remove(); });
    node.appendChild(btn);
  }
  const close = document.createElement('button');
  close.className = 'toast-close';
  close.type = 'button';
  close.textContent = '✕';
  close.addEventListener('click', () => node.remove());
  node.appendChild(close);
  root.appendChild(node);
  setTimeout(() => node.remove(), action ? 9000 : 4600);
}

function openModal(title, html) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal-root').classList.remove('hidden');
}

function closeModal() {
  $('#modal-root').classList.add('hidden');
  $('#modal-body').innerHTML = '';
}

function scheduleRender() {
  renderChain = renderChain.then(() => renderAll()).catch((err) => console.warn('[render]', err));
}

async function renderAll() {
  await Promise.allSettled([renderSidebar(), renderActive()]);
  renderChrome();
}

async function switchTab(tab) {
  UI.tab = tab;
  $$('#tabbar .tab').forEach((node) => node.classList.toggle('active', node.dataset.tab === tab));
  for (const name of ['requests', 'locks', 'retries', 'conflicts', 'readonly', 'service', 'log']) {
    $(`#panel-${name}`).classList.toggle('hidden', name !== tab);
  }
  await renderActive();
}

async function selectTarget(target) {
  UI.target = target;
  engine.switchTarget(target);
  const doc = await db.get('docs', target);
  $('#composer-content').value = doc?.content ?? '';
  scheduleRender();
}

async function pollService() {
  try {
    const health = await transport.health();
    UI.service.health = { ok: true, service: health.service || 'localdb-arbitration' };
  } catch {
    UI.service.health = { ok: false };
  }
  try {
    const targets = await transport.getTargets();
    UI.service.faults = targets.payload?.faults || {};
  } catch { /* keep last */ }
  try {
    const ops = await transport.listOps();
    UI.service.ops = ops.payload?.operations || [];
  } catch { /* keep last */ }
  try {
    const identities = await transport._json('/api/identities');
    UI.service.identities = identities.payload?.identities || [];
  } catch { /* keep last */ }
  renderChrome();
}

function tickCountdowns() {
  const now = Date.now();
  $$('[data-countdown]').forEach((node) => {
    node.textContent = countdown(Number(node.dataset.countdown), now);
  });
  $$('[data-rel-ts]').forEach((node) => {
    node.textContent = fmtRelative(Number(node.dataset.relTs), now);
  });
}

async function onSubmit(isFinal) {
  const content = $('#composer-content').value;
  if (!content.trim()) { toast('写入内容不能为空', 'warn'); return; }
  const priority = $('input[name="priority"]:checked')?.value || Priority.HIGH;
  const doc = await db.get('docs', UI.target);
  const baseRev = doc?.rev ?? 0;
  if (isFinal) {
    const req = await engine.confirmWrite(UI.target, content, baseRev);
    toast(`最终确认已提交：${UI.target} v${req.requestVersion}（高优先级，优先于后到响应）`, 'success');
  } else {
    const req = await engine.enqueue({ target: UI.target, content, priority, baseRev });
    toast(`${priority === Priority.HIGH ? '高优先级保存' : '低优先级草稿'}已入队：${shortId(req.id)}`, 'success');
  }
  scheduleRender();
}

async function onViewRead() {
  const result = await engine.viewRead(UI.target);
  if (result.accepted) {
    openModal(`读取结果 · ${UI.target}`, renderEnvelopeJson(result.env));
  } else if (result.archived) {
    toast('目标代次已切换，此前的读取结果已转为只读记录', 'warn', {
      label: '查看记录', action: () => switchTab('readonly'),
    });
    scheduleRender();
  } else {
    toast(`读取失败：${result.error?.message || '未知错误'}`, 'error');
  }
}

async function resolveConflictChoice(conflictId, choice) {
  const conflict = await db.get('conflicts', conflictId);
  if (!conflict || conflict.status !== 'pending') return;
  const content = choice === 'local' ? conflict.local.content : conflict.remote.content;
  await engine.submitMerge(conflictId, content);
  toast(choice === 'local' ? '已采用我方版本并提交合并' : '已采用对方版本并提交合并', 'success');
  scheduleRender();
}

async function submitMerge(conflictId, content) {
  if (!content.trim()) { toast('合并内容不能为空', 'warn'); return; }
  await engine.submitMerge(conflictId, content);
  toast('合并结果已作为高优先级请求提交，提交后冲突关闭', 'success');
  scheduleRender();
}

async function showRecord(recordId) {
  const record = await db.get('readonly', recordId);
  if (!record) return;
  openModal(`只读记录 · ${record.target}`, `
    <div class="ro-banner">🔒 只读记录：${esc(record.message || record.reason)} —— 不可编辑、不可再次提交</div>
    <div class="lock-kv" style="margin-bottom:12px">
      <span class="muted">原因</span><b>${esc(record.reason)}</b>
      <span class="muted">请求版本</span><b>v${record.requestVersion ?? '—'}</b>
      <span class="muted">归档时间</span><b>${fmtDateTime(record.archivedAt)}</b>
    </div>
    <pre class="json-pre">${esc(JSON.stringify(record.envelope || record.summary || record, null, 2))}</pre>`);
}

async function showOp(opId) {
  try {
    const envelope = await transport.getOp(opId);
    openModal(`Go 服务结构化载荷 · ${opId}`, renderEnvelopeJson(envelope));
  } catch (err) {
    toast(`无法读取操作 ${opId}：${err.message}`, 'error');
  }
}

function renderEnvelopeJson(envelope) {
  return `<pre class="json-pre">${esc(JSON.stringify(envelope, null, 2))}</pre>`;
}

async function applyFaultFromForm() {
  const mode = $('#fault-mode')?.value || 'none';
  const failFirstN = Number($('#fault-failn')?.value) || 0;
  const slowMs = Number($('#fault-slow')?.value) || 0;
  const config = { mode, failFirstN, slowMs };
  await transport.setFaults({ target: UI.target, config });
  toast(`故障已下发到 Go 服务：${UI.target} → ${mode}`, 'success');
  await pollService();
  renderFaultControls();
}

async function applyFaultPreset(mode) {
  const presets = {
    none: { mode: 'none', failFirstN: 0, slowMs: 0 },
    retry2: { mode: 'retryable', failFirstN: 2, slowMs: 0 },
    always: { mode: 'always_fail', failFirstN: 0, slowMs: 0 },
    slow: { mode: 'slow', failFirstN: 0, slowMs: 2500 },
  };
  const config = presets[mode] || presets.none;
  await transport.setFaults({ target: UI.target, config });
  toast(`故障预设已应用：${UI.target} → ${mode}`, 'success');
  await pollService();
  renderFaultControls();
}

async function releaseMyIdentity() {
  UI.identityReleased = true;
  engine.stop();
  await engine.releaseIdentity('manual');
  renderChrome();
  scheduleRender();
  toast('本页队列身份已释放：锁已删除、在途请求重新排队；其他标签页可接管', 'warn', {
    label: '重新加入', action: rejoinIdentity,
  });
}

async function rejoinIdentity() {
  UI.identityReleased = false;
  await engine.registerIdentity();
  engine.start();
  renderChrome();
  scheduleRender();
  toast('本页已重新注册队列身份并恢复仲裁调度', 'success');
}

async function handleAction(act, data) {
  switch (act) {
    case 'tab': await switchTab(data.tab); break;
    case 'target': await selectTarget(data.target); break;
    case 'cancel-req':
      await engine.cancelRequest(data.id);
      toast('取消请求已处理；执行中的操作会通知 Go 服务独立取消');
      scheduleRender();
      break;
    case 'retry-req':
      await engine.retryRequest(data.id);
      toast('已立即重试，复用同一 requestId，不会重复写入', 'success');
      scheduleRender();
      break;
    case 'filter-req': UI.reqFilter = data.filter; await renderActive(); break;
    case 'open-conflict': await switchTab('conflicts'); break;
    case 'merge-local': await resolveConflictChoice(data.id, 'local'); break;
    case 'merge-remote': await resolveConflictChoice(data.id, 'remote'); break;
    case 'merge-submit': {
      const textarea = document.getElementById(`merge-text-${data.id}`);
      await submitMerge(data.id, textarea?.value ?? '');
      break;
    }
    case 'view-record': await showRecord(data.id); break;
    case 'view-op': await showOp(data.id); break;
    case 'cancel-op':
      await transport.cancelOp(data.id);
      toast(`已请求独立取消操作 ${shortId(data.id, 16)}`);
      await pollService();
      break;
    case 'fault-apply': await applyFaultFromForm(); break;
    case 'fault-preset': await applyFaultPreset(data.mode); break;
    case 'release-identity': await releaseMyIdentity(); break;
    case 'rejoin': await rejoinIdentity(); break;
    case 'open-tab': window.open(location.href, '_blank', 'noopener'); break;
    case 'modal-close': closeModal(); break;
    default: break;
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const STATUS_META = {
  queued: ['排队中', 'st-queued'],
  claimed: ['已认领', 'st-claimed'],
  locked: ['加锁中', 'st-locked'],
  executing: ['执行中', 'st-executing'],
  retry_wait: ['等待重试', 'st-retry_wait'],
  conflict: ['待合并', 'st-conflict'],
  delivered: ['已交付', 'st-delivered'],
  canceled: ['已取消', 'st-canceled'],
  failed: ['失败', 'st-failed'],
};

const FILTERS = [
  ['all', '全部'],
  ['active', '进行中'],
  ['conflict', '冲突'],
  ['retry', '重试/失败'],
  ['delivered', '已交付'],
  ['stopped', '已取消/失败'],
];

function statusBadge(status) {
  const [label, cls] = STATUS_META[status] || [status, 'st-queued'];
  return `<span class="status ${cls}">${esc(label)}</span>`;
}

function priorityBadge(req, now = Date.now()) {
  const high = req.priority === Priority.HIGH;
  const terminal = [Status.DELIVERED, Status.CANCELED, Status.FAILED].includes(req.status);
  let boost = '';
  if (!terminal && engine) {
    const score = engine.score(req, now);
    const base = high ? 0 : 1;
    if (score < base) boost = '<span class="boost-tag">老化↑</span>';
  }
  return `<span class="pri ${high ? 'pri-high' : 'pri-low'}">${high ? '高' : '低'}${boost}</span>`;
}

function filterMatches(req, filter) {
  switch (filter) {
    case 'active': return [Status.QUEUED, Status.CLAIMED, Status.LOCKED, Status.EXECUTING, Status.RETRY_WAIT].includes(req.status);
    case 'conflict': return req.status === Status.CONFLICT;
    case 'retry': return req.status === Status.RETRY_WAIT || req.status === Status.FAILED || req.attempts > 0;
    case 'delivered': return req.status === Status.DELIVERED;
    case 'stopped': return req.status === Status.CANCELED || req.status === Status.FAILED;
    default: return true;
  }
}

async function renderChrome() {
  if (!db) return;
  const requests = await db.all('requests');
  const locks = await db.all('locks');
  const conflicts = await db.all('conflicts');
  const readonlyRecords = await db.all('readonly');
  const delivered = requests.filter((r) => r.status === Status.DELIVERED).length;
  const active = requests.filter((r) =>
    [Status.QUEUED, Status.CLAIMED, Status.LOCKED, Status.EXECUTING, Status.RETRY_WAIT].includes(r.status)).length;
  const retryBadge = requests.filter((r) => r.status === Status.RETRY_WAIT || r.status === Status.FAILED).length;
  const pendingConflicts = conflicts.filter((c) => c.status === 'pending').length;

  $('#delivery-count').textContent = `${delivered}/${requests.length}`;
  $('#badge-requests').textContent = active || '';
  $('#badge-locks').textContent = locks.length || '';
  $('#badge-retries').textContent = retryBadge || '';
  $('#badge-conflicts').textContent = pendingConflicts || '';
  $('#badge-readonly').textContent = readonlyRecords.length || '';

  const svc = $('#svc-status');
  if (UI.service.health?.ok) {
    svc.className = 'badge badge-svc ok';
    svc.textContent = `Go 服务在线 · ${location.hostname}:${location.port || '80'}`;
  } else if (UI.service.health) {
    svc.className = 'badge badge-svc bad';
    svc.textContent = 'Go 服务离线（IndexedDB 仲裁仍可用）';
  } else {
    svc.className = 'badge badge-svc unknown';
    svc.textContent = '本地服务检测中…';
  }
  const chip = $('#identity-chip');
  chip.className = `badge badge-id${UI.identityReleased ? ' released' : ''}`;
  chip.textContent = `${UI.identityReleased ? '身份已释放' : '本页身份'} ${shortId(tabId, 16)}`;
}

async function renderSidebar() {
  const [docs, locks] = await Promise.all([db.all('docs'), db.all('locks')]);
  const docMap = new Map(docs.map((d) => [d.target, d]));
  const lockMap = new Map(locks.map((l) => [l.target, l]));
  $('#target-list').innerHTML = TARGETS.map((target) => {
    const doc = docMap.get(target);
    const lock = lockMap.get(target);
    const fault = UI.service.faults[target] || UI.service.faults['*'];
    const dotClass = lock ? 'locked' : (fault && fault.mode && fault.mode !== 'none' ? 'fault' : '');
    const sub = lock
      ? (lock.ownerTab === tabId ? '本页持有锁' : `锁被 ${shortId(lock.ownerTab, 10)} 持有`)
      : (fault?.mode && fault.mode !== 'none' ? `故障注入：${fault.mode}` : '空闲可写');
    return `
      <li>
        <button class="target-item ${UI.target === target ? 'active' : ''}" data-act="target" data-target="${esc(target)}" type="button">
          <span class="target-dot ${dotClass}"></span>
          <span class="target-meta">
            <span class="target-name">${esc(target)}</span>
            <span class="target-sub">${esc(sub)} · ${fmtRelative(doc?.updatedAt)}</span>
          </span>
          <span class="target-rev">v${doc?.rev ?? 0}</span>
        </button>
      </li>`;
  }).join('');
  $('#composer-target').textContent = UI.target;
  $('#composer-rev').textContent = `v${docMap.get(UI.target)?.rev ?? 0}`;
  renderFaultControls();
}

function renderFaultControls() {
  const host = $('#fault-controls');
  if (!host) return;
  const cfg = UI.service.faults[UI.target] || { mode: 'none', failFirstN: 0, slowMs: 0 };
  const option = (value, label) =>
    `<option value="${value}" ${cfg.mode === value ? 'selected' : ''}>${label}</option>`;
  host.innerHTML = `
    <div class="fault-row">
      <select id="fault-mode" aria-label="故障模式">
        ${option('none', '正常')}
        ${option('retryable', '前 N 次可重试失败')}
        ${option('always_fail', '持续失败（不可重试）')}
        ${option('slow', '慢响应（可取消）')}
      </select>
      <input id="fault-failn" type="number" min="0" max="99" value="${cfg.failFirstN || 0}" title="前 N 次失败" aria-label="前 N 次失败" />
      <input id="fault-slow" type="number" min="0" step="100" value="${cfg.slowMs || 0}" title="慢响应毫秒" aria-label="慢响应毫秒" />
    </div>
    <div class="btn-row" style="margin-top:0">
      <button class="btn btn-small btn-primary" data-act="fault-apply" type="button">应用到 ${esc(UI.target)}</button>
    </div>
    <div class="fault-presets">
      <button class="btn btn-tiny" data-act="fault-preset" data-mode="none" type="button">恢复正常</button>
      <button class="btn btn-tiny" data-act="fault-preset" data-mode="retry2" type="button">失败 2 次</button>
      <button class="btn btn-tiny" data-act="fault-preset" data-mode="always" type="button">持续失败</button>
      <button class="btn btn-tiny" data-act="fault-preset" data-mode="slow" type="button">慢 2.5s</button>
    </div>`;
}

async function renderActive() {
  const renderers = {
    requests: renderRequests,
    locks: renderLocks,
    retries: renderRetries,
    conflicts: renderConflicts,
    readonly: renderReadonly,
    service: renderService,
    log: renderLog,
  };
  const renderer = renderers[UI.tab] || renderRequests;
  $('#panel-' + UI.tab).innerHTML = await renderer();
}

function requestActions(req) {
  const cancel = `<button class="btn btn-tiny btn-danger" data-act="cancel-req" data-id="${esc(req.id)}" type="button">取消</button>`;
  const retry = `<button class="btn btn-tiny btn-success" data-act="retry-req" data-id="${esc(req.id)}" type="button">立即重试</button>`;
  switch (req.status) {
    case Status.QUEUED: return cancel;
    case Status.CLAIMED:
    case Status.LOCKED:
    case Status.EXECUTING:
    case Status.RETRY_WAIT: return cancel;
    case Status.FAILED: return retry;
    case Status.CANCELED: return retry;
    case Status.CONFLICT:
      return `<button class="btn btn-tiny" data-act="open-conflict" type="button">去合并</button>`;
    case Status.DELIVERED:
      return `<button class="btn btn-tiny" data-act="view-op" data-id="${esc(req.opId || req.requestId)}" type="button">结构化载荷</button>`;
    default: return '';
  }
}

async function renderRequests() {
  const requests = await db.all('requests');
  const now = Date.now();
  const sorted = [...requests].sort((a, b) => b.createdAt - a.createdAt);
  const queued = requests.filter((r) => r.status === Status.QUEUED);
  const queueOrder = [...queued].sort((a, b) => {
    const sa = engine.score(a, now);
    const sb = engine.score(b, now);
    if (sa !== sb) return sa - sb;
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const queueTokens = queueOrder.length
    ? queueOrder.slice(0, 8).map((req, index) => {
        const score = engine.score(req, now);
        const boosted = score < (req.priority === Priority.HIGH ? 0 : 1);
        return `<span class="queue-token ${boosted ? 'boost' : ''}"><span class="rank">#${index + 1}</span>${esc(req.target)} ${req.priority === Priority.HIGH ? '高' : '低'}${boosted ? '·老化' : ''}</span>`;
      }).join('')
    : '<span class="muted" style="font-size:12px">队列为空 —— 从左侧操作台提交写入，或运行演示脚本。</span>';

  const counts = {};
  for (const [key] of FILTERS) counts[key] = requests.filter((r) => filterMatches(r, key)).length;
  const rows = sorted.filter((r) => filterMatches(r, UI.reqFilter));

  const filterBar = FILTERS.map(([key, label]) =>
    `<button class="chip ${UI.reqFilter === key ? 'active' : ''}" data-act="filter-req" data-filter="${key}" type="button">${label} ${counts[key]}</button>`).join('');

  const table = rows.length ? `
    <div class="table-wrap">
      <table class="data">
        <thead><tr>
          <th>状态</th><th>优先级/仲裁分</th><th>目标</th><th>内容摘要</th>
          <th>来源标签</th><th>请求版本</th><th>尝试</th><th>入队时间</th><th>操作</th>
        </tr></thead>
        <tbody>
          ${rows.map((req) => `
            <tr>
              <td>${statusBadge(req.status)}${req.status === Status.RETRY_WAIT ? `<div class="muted mono" data-countdown="${req.nextAttemptAt}" style="margin-top:3px"></div>` : ''}</td>
              <td>${priorityBadge(req, now)}${[Status.DELIVERED, Status.CANCELED, Status.FAILED].includes(req.status) ? '' : `<div class="muted mono" style="margin-top:2px">score=${engine.score(req, now)}</div>`}</td>
              <td class="mono">${esc(req.target)}</td>
              <td class="cell-content" title="${esc(req.content)}">${esc(truncate(req.content, 42))}</td>
              <td class="mono muted" title="${esc(req.tabId)}">${esc(shortId(req.tabId, 12))}</td>
              <td class="mono">v${req.requestVersion}</td>
              <td class="mono">${req.attempts || 0}${req.committedRev ? ` → rev${req.committedRev}` : ''}</td>
              <td class="cell-time" data-rel-ts="${req.createdAt}">${fmtTime(req.createdAt)}</td>
              <td class="cell-actions">${requestActions(req)}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`
    : `<div class="empty"><span class="empty-icon">🗂️</span>当前筛选下没有写入请求。<br/>多标签页打开本面板后，各标签提交的请求会汇总在这里。</div>`;

  return `
    <div class="panel-head">
      <div><h2>写入请求队列</h2><p class="panel-desc">按任务优先级与老化公平排序；同一目标经锁版本串行仲裁，跨标签页共享 IndexedDB 队列。</p></div>
      <div class="filter-chips">${filterBar}</div>
    </div>
    <div class="queue-strip"><span class="strip-label">当前仲裁顺序</span>${queueTokens}</div>
    ${table}`;
}

async function renderLocks() {
  const [locks, identities, requests] = await Promise.all([
    db.all('locks'), db.all('identities'), db.all('requests'),
  ]);
  const now = Date.now();
  const ownerCount = new Map();
  for (const lock of locks) ownerCount.set(lock.ownerTab, (ownerCount.get(lock.ownerTab) || 0) + 1);
  const requestMap = new Map(requests.map((r) => [r.id, r]));

  const lockCards = locks.length ? `<div class="grid-cards">${locks.map((lock) => {
    const age = now - (lock.heartbeatAt || lock.acquiredAt || now);
    const lease = lock.leaseMs || 5000;
    const pct = Math.min(100, Math.round((age / lease) * 100));
    const mine = lock.ownerTab === tabId;
    const ownerReq = requestMap.get(lock.ownerRequest);
    return `
      <div class="lock-card held">
        <div class="lock-card-head">
          <span class="lock-target">🔒 ${esc(lock.target)}</span>
          <span class="status st-locked">锁版本 v${lock.lockVersion}</span>
        </div>
        <div class="lock-kv">
          <span class="muted">持有标签</span><b>${esc(shortId(lock.ownerTab, 16))}${mine ? '（本页）' : ''}</b>
          <span class="muted">持有请求</span><b>${esc(shortId(lock.ownerRequest, 18))}${ownerReq ? ` · ${esc(STATUS_META[ownerReq.status]?.[0] || ownerReq.status)}` : ''}</b>
          <span class="muted">获取时间</span><b>${fmtTime(lock.acquiredAt)}</b>
          <span class="muted">心跳龄</span><b data-rel-ts="${lock.heartbeatAt}">${fmtRelative(lock.heartbeatAt, now)}</b>
        </div>
        <div class="lease-bar" title="租约进度；超时未心跳将被其他标签回收"><i style="width:${pct}%"></i></div>
      </div>`;
  }).join('')}</div>`
    : `<div class="empty"><span class="empty-icon">🔓</span>当前没有任何目标持锁，所有目标处于空闲状态。<br/>提交写入或运行演示后，这里会显示锁版本、持有标签与心跳租约。</div>`;

  const identityRows = identities.sort((a, b) => (b.heartbeatAt || 0) - (a.heartbeatAt || 0)).map((id) => {
    const stateClass = id.state === 'active' ? 'st-delivered' : id.state === 'released' ? 'st-canceled' : 'st-retry_wait';
    const stateLabel = id.state === 'active' ? '活跃' : id.state === 'released' ? '已释放' : '超时回收';
    const isMe = id.tabId === tabId;
    const action = isMe
      ? (UI.identityReleased
        ? `<button class="btn btn-tiny btn-success" data-act="rejoin" type="button">重新加入</button>`
        : `<button class="btn btn-tiny btn-danger" data-act="release-identity" type="button">释放本页身份</button>`)
      : '<span class="muted">—</span>';
    return `
      <tr>
        <td class="mono">${esc(id.tabId)}${isMe ? ' <span class="reason-tag">本页</span>' : ''}</td>
        <td><span class="status ${stateClass}">${stateLabel}</span></td>
        <td class="cell-time" data-rel-ts="${id.heartbeatAt}">${fmtTime(id.heartbeatAt)}</td>
        <td class="mono">${ownerCount.get(id.tabId) || 0} 把锁</td>
        <td>${action}</td>
      </tr>`;
  }).join('');

  return `
    <div class="panel-head">
      <div><h2>锁状态与标签队列身份</h2><p class="panel-desc">锁记录保存在 IndexedDB（含单调锁版本与心跳租约），浏览器 Web Locks 在标签关闭时自动释放；关闭页面也会通过 beacon 释放 Go 侧身份。</p></div>
      <button class="btn btn-small" data-act="open-tab" type="button">在新标签页打开面板</button>
    </div>
    <h3 class="section-sub">目标锁</h3>
    ${lockCards}
    <h3 class="section-sub">标签身份（跨标签页共享）</h3>
    <div class="table-wrap">
      <table class="data">
        <thead><tr><th>标签 ID</th><th>状态</th><th>最近心跳</th><th>持锁数</th><th>操作</th></tr></thead>
        <tbody>${identityRows || '<tr><td colspan="5" class="muted">暂无身份记录</td></tr>'}</tbody>
      </table>
    </div>`;
}

async function renderRetries() {
  const [requests, ledger] = await Promise.all([db.all('requests'), db.all('ledger')]);
  const retryable = requests
    .filter((r) => r.attempts > 0 || [Status.RETRY_WAIT, Status.FAILED].includes(r.status))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const rows = retryable.length ? `
    <div class="table-wrap">
      <table class="data">
        <thead><tr><th>请求 / 目标</th><th>失败原因</th><th>尝试</th><th>下次重试</th><th>幂等键 requestId</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>
          ${retryable.map((req) => `
            <tr>
              <td><div class="mono">${esc(shortId(req.id, 16))}</div><div class="muted mono">${esc(req.target)}</div></td>
              <td class="error-text">${esc(req.lastError ? `${req.lastError.code || 'error'}：${req.lastError.message || ''}` : '—')}</td>
              <td class="mono">${req.attempts || 0} / ${engine.maxAttempts}</td>
              <td class="cell-time">${req.status === Status.RETRY_WAIT ? `<span data-countdown="${req.nextAttemptAt}"></span>` : '—'}</td>
              <td class="mono muted" title="${esc(req.requestId)}">${esc(shortId(req.requestId, 20))}</td>
              <td>${statusBadge(req.status)}</td>
              <td class="cell-actions">
                ${req.status === Status.FAILED || req.status === Status.RETRY_WAIT || req.status === Status.CANCELED
                  ? `<button class="btn btn-tiny btn-success" data-act="retry-req" data-id="${esc(req.id)}" type="button">立即重试</button>` : ''}
                ${[Status.QUEUED, Status.CLAIMED, Status.LOCKED, Status.EXECUTING, Status.RETRY_WAIT].includes(req.status)
                  ? `<button class="btn btn-tiny btn-danger" data-act="cancel-req" data-id="${esc(req.id)}" type="button">取消</button>` : ''}
              </td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`
    : `<div class="empty"><span class="empty-icon">🔁</span>暂无失败重试记录。<br/>在左侧「故障注入」选择“前 N 次可重试失败”，再到任意目标提交写入，即可观察退避重试与幂等账本。</div>`;

  const ledgerRows = [...ledger].sort((a, b) => b.at - a.at).map((entry) => `
    <tr>
      <td class="mono">${esc(entry.requestId)}</td>
      <td class="mono">${esc(entry.target)}</td>
      <td class="mono">rev ${entry.rev}</td>
      <td class="cell-time">${fmtDateTime(entry.at)}</td>
    </tr>`).join('');

  return `
    <div class="panel-head">
      <div><h2>失败重试与幂等账本</h2><p class="panel-desc">重试始终复用同一 requestId；指数退避 + 抖动，且只有成功提交才写入版本。账本记录已生效的幂等键，重复送达不会二次写入。</p></div>
    </div>
    ${rows}
    <h3 class="section-sub">幂等写入账本（IndexedDB ledger 存储）</h3>
    <div class="table-wrap">
      <table class="data">
        <thead><tr><th>requestId</th><th>目标</th><th>提交版本</th><th>生效时间</th></tr></thead>
        <tbody>${ledgerRows || '<tr><td colspan="4" class="muted">账本为空 —— 成功提交后自动记录。</td></tr>'}</tbody>
      </table>
    </div>`;
}

async function renderConflicts() {
  const conflicts = await db.all('conflicts');
  const pending = conflicts.filter((c) => c.status === 'pending').sort((a, b) => b.createdAt - a.createdAt);
  const resolved = conflicts.filter((c) => c.status !== 'pending').sort((a, b) => (b.resolution?.resolvedAt || 0) - (a.resolution?.resolvedAt || 0));

  const pendingHtml = pending.length ? pending.map((cf) => {
    const draft = UI.mergeDrafts.get(cf.id) ?? cf.local.content;
    return `
      <article class="conflict-card">
        <div class="conflict-head">
          <span class="conflict-title">⚡ 锁版本冲突 · ${esc(cf.target)}</span>
          <span class="muted mono">基线 v${cf.baseRev} → 当前 v${cf.currentRev} · ${fmtDateTime(cf.createdAt)}</span>
        </div>
        <div class="version-grid">
          <div class="version-pane local">
            <div class="version-pane-head"><span>我方版本（${cf.local.priority === Priority.HIGH ? '高优先级' : '低优先级'}）</span><span>v 基线</span></div>
            <div class="version-pane-body">${esc(cf.local.content)}</div>
            <div class="version-meta">requestId=${esc(shortId(cf.local.requestId, 18))} · 标签 ${esc(shortId(cf.local.tabId, 12))} · 最后写入 ${fmtTime(cf.local.updatedAt)}</div>
          </div>
          <div class="version-pane remote">
            <div class="version-pane-head"><span>对方/当前版本</span><span>v${cf.currentRev}</span></div>
            <div class="version-pane-body">${esc(cf.remote.content)}</div>
            <div class="version-meta">写入标签 ${esc(shortId(cf.remote.writerTab, 14))} · 最后写入 ${fmtTime(cf.remote.updatedAt)}</div>
          </div>
        </div>
        <div class="merge-workspace">
          <label for="merge-text-${cf.id}">合并结果（可编辑；选择合并后才会提交新版本）</label>
          <textarea id="merge-text-${cf.id}" class="area" rows="4" data-merge-input="${cf.id}">${esc(draft)}</textarea>
          <div class="merge-actions">
            <button class="btn btn-danger" data-act="merge-local" data-id="${cf.id}" type="button">采用我方版本</button>
            <button class="btn" data-act="merge-remote" data-id="${cf.id}" type="button">采用对方版本</button>
            <button class="btn btn-accent" data-act="merge-submit" data-id="${cf.id}" type="button">提交合并结果</button>
          </div>
        </div>
      </article>`;
  }).join('') : `<div class="empty"><span class="empty-icon">🤝</span>没有待处理冲突。<br/>运行「高低竞速·冲突」演示，或在一个标签页基于旧版本提交、由另一个标签页先写入，即可看到双方版本保留与合并流程。</div>`;

  const resolvedHtml = resolved.length ? `
    <h3 class="section-sub">已解决冲突（${resolved.length}）</h3>
    ${resolved.map((cf) => `
      <details class="resolved-conflict">
        <summary>✅ ${esc(cf.target)} · 决策：${cf.resolution?.decision || 'merged'} · 提交到 rev ${cf.resolution?.rev ?? '?'} · ${fmtDateTime(cf.resolution?.resolvedAt)}</summary>
        <div class="resolved-body">
          <div class="version-grid" style="margin:8px 0">
            <div class="version-pane local"><div class="version-pane-head"><span>我方</span></div><div class="version-pane-body">${esc(cf.local.content)}</div></div>
            <div class="version-pane remote"><div class="version-pane-head"><span>对方</span></div><div class="version-pane-body">${esc(cf.remote.content)}</div></div>
          </div>
          <strong>最终合并：</strong><pre class="json-pre" style="max-height:160px">${esc(cf.resolution?.content || '')}</pre>
        </div>
      </details>`).join('')}` : '';

  return `
    <div class="panel-head">
      <div><h2>冲突保留与用户合并</h2><p class="panel-desc">锁版本不一致时绝不覆盖：双方记录、各自最后写入时间与来源标签完整保留；只有用户选择“采用某方”或编辑合并结果后，才以高优先级合并请求提交新版本。</p></div>
    </div>
    ${pendingHtml}
    ${resolvedHtml}`;
}

async function renderReadonly() {
  const records = await db.all('readonly');
  const sorted = records.sort((a, b) => (b.archivedAt || 0) - (a.archivedAt || 0));
  if (!sorted.length) {
    return `<div class="panel-head"><div><h2>只读记录</h2><p class="panel-desc">快速切换读写目标或最终确认之后到达的旧响应，会在这里归档为只读记录。</p></div></div>
      <div class="empty"><span class="empty-icon">📜</span>暂无只读记录。<br/>运行「快速切换目标」演示：对 A 发起慢读取后立刻切到 B，A 的后到响应将归档到这里。</div>`;
  }
  return `
    <div class="panel-head">
      <div><h2>只读记录（旧代次 / 后到响应）</h2><p class="panel-desc">这些结果只作历史快照展示，不参与当前目标的状态变更，也不能再次提交。</p></div>
    </div>
    ${sorted.map((rec) => {
      const cls = rec.reason === 'target_switched' ? 'switched' : 'late';
      const label = rec.reason === 'target_switched' ? '切换目标·代次过期' : '确认优先·后到响应';
      return `
        <div class="readonly-card ${cls}" data-act="view-record" data-id="${esc(rec.id)}" role="button" tabindex="0">
          <div class="readonly-head">
            <span class="reason-tag ${cls}">${label}</span>
            <span class="readonly-title">${esc(rec.target)}</span>
            <span class="muted mono">v${rec.requestVersion ?? '—'}</span>
            <span class="muted" style="margin-left:auto" data-rel-ts="${rec.archivedAt}">${fmtRelative(rec.archivedAt)}</span>
          </div>
          <div class="readonly-preview">${esc(rec.message || rec.summary?.content || JSON.stringify(rec.summary || {}).slice(0, 160))}</div>
        </div>`;
    }).join('')}`;
}

function opStatusBadge(status) {
  const map = {
    running: ['执行中', 'st-executing'],
    succeeded: ['成功', 'st-delivered'],
    failed: ['失败', 'st-failed'],
    canceled: ['已取消', 'st-canceled'],
  };
  const [label, cls] = map[status] || [status, 'st-queued'];
  return `<span class="status ${cls}">${label}</span>`;
}

async function renderService() {
  const { health, ops, identities } = UI.service;
  const stats = `
    <div class="svc-grid">
      <div class="svc-stat"><div class="k">Go 本地服务</div><div class="v">${health?.ok ? '在线 · localdb-arbitration v2' : '离线'}</div></div>
      <div class="svc-stat"><div class="k">服务地址</div><div class="v">${esc(location.origin)}</div></div>
      <div class="svc-stat"><div class="k">已跟踪操作</div><div class="v">${ops.length}</div></div>
      <div class="svc-stat"><div class="k">Go 侧队列身份</div><div class="v">${identities.length}</div></div>
    </div>`;

  const opRows = ops.length ? `
    <div class="table-wrap">
      <table class="data">
        <thead><tr><th>opId / requestId</th><th>请求版本</th><th>目标</th><th>类型/优先级</th><th>状态</th><th>尝试</th><th>错误</th><th>时间</th><th>操作</th></tr></thead>
        <tbody>
          ${ops.map((op) => `
            <tr>
              <td class="mono" style="max-width:180px"><div title="${esc(op.opId)}">${esc(shortId(op.opId, 18))}</div><div class="muted">${esc(shortId(op.requestId, 16))}</div></td>
              <td class="mono">v${op.requestVersion}</td>
              <td class="mono">${esc(op.target)}</td>
              <td>${esc(op.kind)} / ${esc(op.priority)}</td>
              <td>${opStatusBadge(op.status)}</td>
              <td class="mono">${op.attempt}</td>
              <td class="error-text">${op.error ? esc(`${op.error.code}: ${op.error.message}`) : '—'}</td>
              <td class="cell-time">${fmtTime(op.createdAt)}</td>
              <td class="cell-actions">
                <button class="btn btn-tiny" data-act="view-op" data-id="${esc(op.opId)}" type="button">载荷</button>
                ${op.status === 'running' ? `<button class="btn btn-tiny btn-danger" data-act="cancel-op" data-id="${esc(op.opId)}" type="button">独立取消</button>` : ''}
              </td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`
    : `<div class="empty"><span class="empty-icon">🛰️</span>Go 服务暂无操作记录。提交写入或读取后，这里会显示按请求版本返回的结构化载荷与生命周期。</div>`;

  const identityRows = identities.length ? `
    <h3 class="section-sub">Go 侧标签身份（pagehide 时 sendBeacon 释放）</h3>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>tabId</th><th>状态</th><th>最近心跳</th></tr></thead>
      <tbody>${identities.map((id) => `<tr><td class="mono">${esc(id.tabId)}</td><td>${opStatusBadge(id.state === 'active' ? 'running' : id.state === 'released' ? 'canceled' : 'failed')}</td><td class="cell-time">${fmtDateTime(id.lastSeenAt)}</td></tr>`).join('')}</tbody>
    </table></div>` : '';

  return `
    <div class="panel-head">
      <div><h2>Go 本地读写服务 · 结构化载荷</h2><p class="panel-desc">服务位于 <span class="mono">internal/arbapi</span>（Go 标准库），每个操作带 requestVersion 与独立 context；<span class="mono">POST /api/ops/{id}/cancel</span> 只取消该操作。</p></div>
      <button class="btn btn-small" data-act="tab" data-tab="requests" type="button">回到请求队列</button>
    </div>
    ${stats}
    <h3 class="section-sub">操作记录（轮询 /api/ops）</h3>
    ${opRows}
    ${identityRows}`;
}

function logTypeClass(type) {
  if (type.includes('conflict')) return 'lt-conflict';
  if (type.includes('retry') || type.includes('failed')) return 'lt-retry';
  if (type.includes('cancel')) return 'lt-cancel';
  if (type.includes('commit') || type.includes('delivered') || type.includes('resolved')) return 'lt-commit';
  if (type.includes('readonly') || type.includes('archive')) return 'lt-readonly';
  if (type.includes('identity') || type.includes('reclaim')) return 'lt-identity';
  if (type.includes('remote')) return 'lt-remote';
  if (type.includes('lock')) return 'lt-lock';
  if (type.includes('enqueue')) return 'lt-enqueue';
  return 'lt-priority';
}

async function renderLog() {
  const events = await db.all('journal');
  const sorted = events.sort((a, b) => b.ts - a.ts).slice(0, 220);
  const items = sorted.map((event) => `
    <li class="log-item">
      <span class="log-time">${fmtTime(event.ts)}</span>
      <span class="log-type ${logTypeClass(event.type)}">${esc(event.type)}</span>
      <span class="log-msg">${esc(event.message)}</span>
    </li>`).join('');
  return `
    <div class="panel-head">
      <div><h2>仲裁审计日志</h2><p class="panel-desc">只增记录：入队、优先级排序、加锁/释放、回收、重试调度、冲突、合并提交、身份释放与只读归档。</p></div>
    </div>
    <ul class="log-list">${items || '<li class="muted">暂无日志</li>'}</ul>`;
}

boot().catch((err) => {
  console.error('[boot]', err);
  toast(`面板启动失败：${err.message}`, 'error');
});
