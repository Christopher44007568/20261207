// 页面装配层：
//  - 监听控制器的单项 task 事件，只更新对应行的变化字段（缩小重算范围）；
//  - 批次事件才重建整表，保证旧批次 DOM 与 Object URL 不残留；
//  - 清单失败显示错误面板与重试，绝不渲染成空列表。

import { DecodeController } from './decode-controller.js';
import { ApiClient } from './api-client.js';
import { Stage, StageLabel, SizeOrder, SizeLabel, isActive } from './task-model.js';
import { buildComparison, canCompare } from './compare.js';

const platform = {
  fetch: globalThis.fetch.bind(globalThis),
  URL: globalThis.URL,
  createImageBitmap: globalThis.createImageBitmap?.bind(globalThis),
  ImageDecoder: globalThis.ImageDecoder,
};

const els = {
  batchSelect: document.querySelector('#batch-select'),
  reload: document.querySelector('#reload-manifest'),
  batchMeta: document.querySelector('#batch-meta'),
  manifestError: document.querySelector('#manifest-error'),
  manifestErrorText: document.querySelector('#manifest-error-text'),
  manifestRetry: document.querySelector('#manifest-retry'),
  tbody: document.querySelector('#task-tbody'),
  compareEmpty: document.querySelector('#compare-empty'),
  comparePanel: document.querySelector('#compare-panel'),
};

const api = new ApiClient('');
const controller = new DecodeController(platform, { concurrency: 2 });

/** @type {Map<string, HTMLTableRowElement>} */
const rowRefs = new Map();
/** @type {Set<string>} */
const compareSelection = new Set();

function badgeClass(stage) {
  if (stage === Stage.SUCCEEDED) {
    return 'badge badge-ok';
  }
  if (stage === Stage.FAILED) {
    return 'badge badge-err';
  }
  if (stage === Stage.CANCELED) {
    return 'badge badge-canceled';
  }
  if (stage === Stage.IDLE) {
    return 'badge badge-idle';
  }
  return 'badge badge-active';
}

function buildRow(task) {
  const tr = document.createElement('tr');
  tr.dataset.taskId = task.id;
  tr.innerHTML = `
    <td class="source">
      <div class="source-name"></div>
      <div class="source-url"></div>
    </td>
    <td class="size-cell">
      <select class="size-select" aria-label="选择输出尺寸"></select>
    </td>
    <td class="stage-cell">
      <span class="badge"></span>
      <div class="error-text" hidden></div>
    </td>
    <td class="meta-cell"></td>
    <td class="preview"><span class="preview-placeholder">—</span></td>
    <td class="actions">
      <button type="button" class="cancel-btn danger">取消</button>
      <button type="button" class="retry-btn">重试</button>
    </td>
    <td class="compare-cell">
      <input type="checkbox" class="compare-check" aria-label="加入对比" />
    </td>
  `;

  const sizeSelect = tr.querySelector('.size-select');
  for (const preset of SizeOrder) {
    const option = document.createElement('option');
    option.value = preset;
    option.textContent = SizeLabel[preset];
    sizeSelect.append(option);
  }
  sizeSelect.addEventListener('change', () => {
    controller.setSize(task.id, sizeSelect.value);
  });

  tr.querySelector('.cancel-btn').addEventListener('click', () => {
    controller.cancel(task.id);
  });
  tr.querySelector('.retry-btn').addEventListener('click', () => {
    controller.retry(task.id);
  });
  tr.querySelector('.compare-check').addEventListener('change', (event) => {
    if (event.target.checked) {
      compareSelection.add(task.id);
      if (compareSelection.size > 2) {
        const oldest = compareSelection.values().next().value;
        if (oldest !== task.id) {
          compareSelection.delete(oldest);
          const oldCheck = rowRefs.get(oldest)?.querySelector('.compare-check');
          if (oldCheck) {
            oldCheck.checked = false;
          }
        }
      }
    } else {
      compareSelection.delete(task.id);
    }
    renderComparison();
  });

  rowRefs.set(task.id, tr);
  return tr;
}

// 字段级更新：只触碰发生变化的单元格，避免整表重渲染。
function updateRow(task) {
  const tr = rowRefs.get(task.id);
  if (!tr) {
    return;
  }

  const badge = tr.querySelector('.badge');
  badge.className = badgeClass(task.stage);
  badge.textContent = StageLabel[task.stage];

  const errorText = tr.querySelector('.error-text');
  if (task.errorMessage) {
    errorText.hidden = false;
    errorText.textContent = task.errorMessage;
  } else {
    errorText.hidden = true;
    errorText.textContent = '';
  }

  const sizeSelect = tr.querySelector('.size-select');
  if (sizeSelect.value !== task.sizePreset) {
    sizeSelect.value = task.sizePreset;
  }
  sizeSelect.disabled = isActive(task.stage);

  tr.querySelector('.cancel-btn').disabled = !isActive(task.stage);
  tr.querySelector('.retry-btn').disabled =
    task.stage !== Stage.FAILED && task.stage !== Stage.CANCELED;

  const meta = tr.querySelector('.meta-cell');
  if (task.stage === Stage.SUCCEEDED) {
    meta.textContent =
      `${task.engine} · ${task.outputWidth}×${task.outputHeight} · 第 ${task.attempts} 次`;
  } else {
    meta.textContent = task.attempts > 0 ? `已尝试 ${task.attempts} 次` : '—';
  }

  const preview = tr.querySelector('.preview');
  if (task.previewUrl && preview.querySelector('img') === null) {
    preview.innerHTML = '';
    const img = document.createElement('img');
    img.alt = task.source.name;
    img.src = task.previewUrl;
    preview.append(img);
  } else if (!task.previewUrl && preview.querySelector('img') !== null) {
    preview.innerHTML = '<span class="preview-placeholder">—</span>';
  }

  const check = tr.querySelector('.compare-check');
  check.disabled = !canCompare(task);
  if (!canCompare(task) && check.checked) {
    check.checked = false;
    compareSelection.delete(task.id);
    renderComparison();
  }
}

function renderTable(tasks) {
  rowRefs.clear();
  els.tbody.innerHTML = '';
  const fragment = document.createDocumentFragment();
  for (const task of tasks) {
    const tr = buildRow(task);
    fragment.append(tr);
  }
  els.tbody.append(fragment);
  for (const task of tasks) {
    updateRow(task);
  }
}

function renderComparison() {
  const ids = [...compareSelection].slice(0, 2);
  if (ids.length < 2) {
    els.compareEmpty.hidden = false;
    els.comparePanel.hidden = true;
    els.comparePanel.innerHTML = '';
    return;
  }
  const taskA = controller.getTask(ids[0]);
  const taskB = controller.getTask(ids[1]);
  if (!canCompare(taskA) || !canCompare(taskB)) {
    return;
  }
  const comparison = buildComparison(taskA, taskB);
  els.compareEmpty.hidden = true;
  els.comparePanel.hidden = false;

  const rowsHtml = comparison.rows
    .map(
      (row) => `
        <tr>
          <td>${row.label}</td>
          <td class="${row.equal ? '' : 'diff'}">${row.a}</td>
          <td class="${row.equal ? '' : 'diff'}">${row.b}</td>
        </tr>`,
    )
    .join('');

  els.comparePanel.innerHTML = `
    <div class="compare-grid">
      <div class="compare-side">
        <strong>${taskA.source.name}</strong>
        <img src="${taskA.previewUrl}" alt="${taskA.source.name}" />
      </div>
      <div class="compare-side">
        <strong>${taskB.source.name}</strong>
        <img src="${taskB.previewUrl}" alt="${taskB.source.name}" />
      </div>
    </div>
    <table class="compare-table">
      <thead><tr><th>字段</th><th>${taskA.source.name}</th><th>${taskB.source.name}</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <p>差异字段数：${comparison.differing}</p>
  `;
}

async function loadBatch(batchId) {
  els.manifestError.hidden = true;
  let manifest;
  try {
    manifest = await api.fetchManifest(batchId);
  } catch (error) {
    // 失败必须显式呈现，不能把任务台误显示为空列表。
    els.manifestErrorText.textContent = error.message;
    els.manifestError.hidden = false;
    els.tbody.innerHTML = '';
    rowRefs.clear();
    return;
  }
  compareSelection.clear();
  els.batchMeta.textContent =
    `批次 ${manifest.batchId} · ${manifest.sources.length} 个来源 · 生成于 ${manifest.generatedAt}`;
  controller.loadBatch(manifest);
  renderComparison();
}

controller.addEventListener('batch', () => {
  renderTable(controller.getTasks());
});

controller.addEventListener('task', (event) => {
  const task = controller.getTask(event.detail.taskId);
  if (task) {
    updateRow(task);
  }
});

els.batchSelect.addEventListener('change', () => {
  loadBatch(els.batchSelect.value);
});
els.reload.addEventListener('click', () => loadBatch(els.batchSelect.value));
els.manifestRetry.addEventListener('click', () => loadBatch(els.batchSelect.value));

globalThis.addEventListener('beforeunload', () => {
  controller.dispose();
});

loadBatch(els.batchSelect.value);
