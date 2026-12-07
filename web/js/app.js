import { SyncEngine, SyncMode } from './sync-engine.js';
import { ApiClient, runLookup } from './api-client.js';

const FIELDS = [
  { id: 'channel', label: '投放渠道（多选）', options: ['feed', 'search', 'display', 'video'], kind: 'multiselect' },
  { id: 'budget', label: '预算档位（计数）', options: [], kind: 'counter' },
];

const MODE_HINTS = {
  [SyncMode.FULL]: '同步全部：其他标签页的选择与计数都会按版本号收敛到当前状态。',
  [SyncMode.COUNT]: '仅同步计数：只接收计数字段，本地选择保持不变。',
  [SyncMode.ISOLATED]: '完全隔离：不应用任何远程状态，消息仅保留在历史中。',
};

const engine = new SyncEngine({ channelName: 'selection-sync-demo' });
const client = new ApiClient({ baseUrl: '', pollIntervalMs: 150 });

const els = {
  tabId: document.querySelector('#tab-id'),
  modeHint: document.querySelector('#mode-hint'),
  reauditBtn: document.querySelector('#reaudit-btn'),
  fieldsRoot: document.querySelector('#fields-root'),
  targetField: document.querySelector('#target-field'),
  lookupForm: document.querySelector('#lookup-form'),
  businessNo: document.querySelector('#business-no'),
  taskList: document.querySelector('#task-list'),
  traceBody: document.querySelector('#trace-body'),
  historyRoot: document.querySelector('#history-root'),
};

const taskRows = new Map();

function renderMode() {
  document.querySelectorAll('input[name="mode"]').forEach((input) => {
    input.checked = input.value === engine.mode;
  });
  els.modeHint.textContent = MODE_HINTS[engine.mode];
}

function renderFields() {
  els.fieldsRoot.innerHTML = '';
  for (const def of FIELDS) {
    const field = engine.getField(def.id);
    const card = document.createElement('div');
    card.className = 'field-card';

    const head = document.createElement('div');
    head.className = 'field-head';
    head.innerHTML = `<strong>${def.label}</strong>
      <span class="field-meta">
        v${field?.version ?? 0} · 来源 ${field?.origin ?? '本地'}
        ${field?.confirmed ? '<span class="confirmed-tag">已最终确认</span>' : ''}
      </span>`;
    card.appendChild(head);

    if (def.kind === 'multiselect') {
      const options = document.createElement('div');
      options.className = 'options';
      for (const option of def.options) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `option-chip${field?.selection?.includes(option) ? ' selected' : ''}`;
        chip.textContent = option;
        chip.addEventListener('click', () => engine.toggleOption(def.id, option));
        options.appendChild(chip);
      }
      card.appendChild(options);
    }

    const counter = document.createElement('div');
    counter.className = 'counter-row';
    counter.innerHTML = `<span class="field-meta">计数</span>`;
    const minus = document.createElement('button');
    minus.type = 'button';
    minus.className = 'secondary';
    minus.textContent = '−';
    const value = document.createElement('span');
    value.className = 'counter-value';
    value.textContent = String(field?.count ?? 0);
    const plus = document.createElement('button');
    plus.type = 'button';
    plus.className = 'secondary';
    plus.textContent = '+';
    minus.addEventListener('click', () => engine.setCount(def.id, (field?.count ?? 0) - 1));
    plus.addEventListener('click', () => engine.setCount(def.id, (field?.count ?? 0) + 1));
    counter.append(minus, value, plus);
    card.appendChild(counter);

    const actions = document.createElement('div');
    actions.className = 'counter-row';
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'secondary';
    confirmBtn.textContent = field?.confirmed ? '重新处理（沿用最终确认）' : '确认当前选择';
    confirmBtn.addEventListener('click', () => {
      if (field?.confirmed) {
        const reused = engine.reprocess(def.id);
        console.info('reprocess follows confirmed selection', reused);
      } else {
        engine.confirm(def.id);
      }
    });
    actions.appendChild(confirmBtn);
    card.appendChild(actions);

    els.fieldsRoot.appendChild(card);
  }
}

function renderTargetOptions() {
  els.targetField.innerHTML = '';
  for (const def of FIELDS) {
    const option = document.createElement('option');
    option.value = def.id;
    option.textContent = def.label;
    els.targetField.appendChild(option);
  }
}

function addTraceRow(trace) {
  const row = document.createElement('tr');
  const time = new Date(trace.at ?? Date.now()).toLocaleTimeString();
  row.innerHTML = `
    <td>${time}</td>
    <td>${trace.fieldId}</td>
    <td><code>${trace.taskId ?? '—'}</code></td>
    <td>${trace.source ?? '—'}</td>
    <td>v${trace.version ?? '—'}</td>
    <td class="status-${trace.status}">${trace.status}</td>
    <td>${trace.failedStage ?? '—'}${trace.error ? `（${trace.error}）` : ''}</td>`;
  els.traceBody.prepend(row);
}

function addTaskRow(handle, businessNo, fieldId) {
  const row = document.createElement('div');
  row.className = 'task-row';
  row.innerHTML = `
    <span><code>${handle.taskId}</code> · ${businessNo} → ${fieldId}
      <span class="status-running" data-role="status">running</span>
    </span>`;
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'danger';
  cancelBtn.textContent = '取消该任务';
  cancelBtn.addEventListener('click', async () => {
    cancelBtn.disabled = true;
    await handle.cancel();
  });
  row.appendChild(cancelBtn);
  els.taskList.prepend(row);
  taskRows.set(handle.taskId, { row, cancelBtn });
}

function finishTaskRow(taskId, status, extra = '') {
  const entry = taskRows.get(taskId);
  if (!entry) return;
  const statusEl = entry.row.querySelector('[data-role="status"]');
  statusEl.className = `status-${status}`;
  statusEl.textContent = `${status}${extra}`;
  entry.cancelBtn.disabled = true;
}

function renderHistory() {
  els.historyRoot.innerHTML = '';
  for (const entry of engine.history.slice().reverse()) {
    const row = document.createElement('div');
    const tone = entry.applied ? 'applied'
      : (entry.outcome ?? '').includes('stale') || (entry.outcome ?? '').includes('ignored') ? 'stale'
        : '';
    row.className = `history-entry ${tone}`;
    const time = new Date(entry.recordedAt).toLocaleTimeString();
    row.innerHTML = `
      <span class="kind">${entry.kind}</span>
      <span>${time}</span>
      <span>${entry.fieldId ?? '—'} ${entry.version != null ? `v${entry.version}` : ''}</span>
      <span>${entry.outcome ?? entry.type ?? ''}</span>
      <span>${entry.source ? `来自 ${entry.source}` : ''}</span>`;
    els.historyRoot.appendChild(row);
  }
}

async function submitLookup(event) {
  event.preventDefault();
  const businessNo = els.businessNo.value.trim();
  const fieldId = els.targetField.value;
  if (!businessNo) return;

  const result = await runLookup(engine, client, fieldId, businessNo, {
    onTask: (handle) => addTaskRow(handle, businessNo, fieldId),
  });
  const taskId = result.trace.taskId;
  if (result.outcome === 'canceled' || result.outcome === 'failed' || result.outcome === 'error') {
    finishTaskRow(taskId, result.outcome, ` · ${result.trace.failedStage}`);
  } else {
    finishTaskRow(taskId, 'succeeded', ` · ${result.outcome}`);
  }
}

function bindEvents() {
  document.querySelectorAll('input[name="mode"]').forEach((input) => {
    input.addEventListener('change', () => engine.setMode(input.value));
  });
  els.reauditBtn.addEventListener('click', () => engine.requestSync('manual-reaudit'));
  els.lookupForm.addEventListener('submit', submitLookup);
  engine.addEventListener('change', renderAll);
  engine.addEventListener('history', renderHistory);
  engine.addEventListener('trace', (event) => addTraceRow(event.detail));
}

function renderAll() {
  renderMode();
  renderFields();
  renderHistory();
}

bindEvents();
renderTargetOptions();
els.tabId.textContent = engine.tabId;
renderAll();
