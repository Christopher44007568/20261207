// Application bootstrap: wires the Go proxy client, the DOM adapter and the
// static controls. All state logic lives in stage.js / grid-core.js and is
// covered by Node tests; this file only connects the browser surface.

import { SchedProxyClient } from './api.js';
import { MultiDensityStage } from './stage.js';
import { GridDomAdapter } from './dom-adapter.js';

const $ = (id) => document.getElementById(id);

function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function addOption(select, value, label) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  select.appendChild(option);
}

function syncFilterOptions(stage) {
  const categorySelect = $('filterCategory');
  const resourceSelect = $('filterResource');
  if (categorySelect) {
    const current = stage.filters.category || 'all';
    categorySelect.replaceChildren();
    addOption(categorySelect, 'all', '全部分类');
    for (const category of stage.categories()) addOption(categorySelect, category, category);
    categorySelect.value = [...categorySelect.options].some((o) => o.value === current) ? current : 'all';
  }
  if (resourceSelect) {
    const current = stage.filters.resourceId || 'all';
    resourceSelect.replaceChildren();
    addOption(resourceSelect, 'all', '全部资源');
    for (const resource of stage.resources) {
      addOption(resourceSelect, resource.id, resource.name);
    }
    resourceSelect.value = [...resourceSelect.options].some((o) => o.value === current) ? current : 'all';
  }
  const statusSelect = $('filterStatus');
  if (statusSelect) statusSelect.value = stage.filters.status || 'all';
  const queryInput = $('filterQuery');
  if (queryInput && document.activeElement !== queryInput) queryInput.value = stage.filters.query || '';
}

function syncFilterControls(stage) {
  const categorySelect = $('filterCategory');
  const resourceSelect = $('filterResource');
  const statusSelect = $('filterStatus');
  const queryInput = $('filterQuery');
  if (categorySelect) categorySelect.value = stage.filters.category || 'all';
  if (resourceSelect) resourceSelect.value = stage.filters.resourceId || 'all';
  if (statusSelect) statusSelect.value = stage.filters.status || 'all';
  if (queryInput) queryInput.value = stage.filters.query || '';
}

function boot() {
  const api = new SchedProxyClient('');
  const stage = new MultiDensityStage({ api, storage: safeStorage() });
  const adapter = new GridDomAdapter(stage, document);

  window.__sched = { stage, adapter, api };

  syncFilterOptions(stage);
  syncFilterControls(stage);

  $('filterCategory')?.addEventListener('change', (event) => {
    stage.setFilters({ category: event.target.value });
  });
  $('filterResource')?.addEventListener('change', (event) => {
    stage.setFilters({ resourceId: event.target.value });
  });
  $('filterStatus')?.addEventListener('change', (event) => {
    stage.setFilters({ status: event.target.value });
  });
  $('filterQuery')?.addEventListener('input', (event) => {
    stage.setFilters({ query: event.target.value });
  });
  $('resetFiltersBtn')?.addEventListener('click', () => {
    stage.resetFilters();
    syncFilterControls(stage);
  });

  const guarded = (handler) => (...args) => {
    try {
      const result = handler(...args);
      if (result && typeof result.then === 'function') {
        result.catch((error) => {
          console.error('stage action failed', error);
          stage.setNotice({ kind: 'error', text: error?.message || String(error) });
        });
      }
    } catch (error) {
      console.error('stage action failed', error);
      stage.setNotice({ kind: 'error', text: error?.message || String(error) });
    }
  };

  $('enterStageBtn')?.addEventListener('click', guarded(() => stage.enter()));
  $('closeStageBtn')?.addEventListener('click', () => stage.close());
  $('confirmBtn')?.addEventListener('click', () => stage.confirmSelection());
  $('clearConfirmBtn')?.addEventListener('click', () => stage.clearConfirmation());
  $('lateBtn')?.addEventListener('click', guarded(() => stage.simulateLateResponse()));
  $('removeSourceBtn')?.addEventListener('click', guarded(() => stage.removeSource()));
  $('resetProxyBtn')?.addEventListener('click', guarded(async () => {
    await stage.resetProxy();
    syncFilterOptions(stage);
    syncFilterControls(stage);
  }));
  $('injectFailBtn')?.addEventListener('click', guarded(() => {
    const node = $('failNodeSelect')?.value || 'build-layout';
    return stage.injectFailure(node);
  }));
  $('reenterFaultBtn')?.addEventListener('click', guarded(async () => {
    const omit = $('descFaultSelect')?.value || '';
    const result = await stage.enter({ omit });
    if (result.ok) syncFilterOptions(stage);
  }));

  window.addEventListener('resize', () => adapter.measure());
  window.addEventListener('load', () => adapter.measure());
  requestAnimationFrame(() => adapter.measure());

  const badge = $('healthBadge');
  api.health()
    .then((result) => {
      if (!badge) return;
      badge.dataset.state = 'ok';
      badge.textContent = `Go 请求代理在线 · ${result.data.version}`;
    })
    .catch((error) => {
      if (!badge) return;
      badge.dataset.state = 'bad';
      badge.textContent = `Go 代理离线：${error?.message || '未启动'}`;
    });

  stage.enter().then((result) => {
    syncFilterOptions(stage);
    syncFilterControls(stage);
    if (!result.ok) console.warn('initial stage enter did not complete', result);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
