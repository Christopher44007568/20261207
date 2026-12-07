// MultiDensityStage orchestrates the "多密度排期网格" stage:
//   * three density presets (presentation only; times are immutable)
//   * per-density scroll anchors, stable-id selection and persistent filters
//   * stage (re)entry whose source / version / failureNode triple is mandatory
//   * source removal archives the current response into the stage history
//   * a request guard that rejects stale and late-after-confirm responses
// The module is DOM-free so the whole workflow is unit-testable in Node.

import { AnchorBook, layoutGrid } from './grid-core.js';
import { densitySpec, normalizeDensity } from './density.js';
import { StageGuard, HistoryStore } from './guard.js';

export const PRIMARY_SOURCE_ID = 'src-sched-fixture';
export const PREFS_KEY = 'sched-grid-prefs-v1';

export function validateStageDescriptor(desc) {
  const missing = [];
  const hasSource = desc && desc.source && (desc.source.id || desc.source.uri || desc.source.label);
  if (!hasSource) missing.push('source');
  if (!desc || typeof desc.version !== 'string' || desc.version.trim() === '') missing.push('version');
  if (!desc || typeof desc.failureNode !== 'string' || desc.failureNode.trim() === '') {
    missing.push('failureNode');
  }
  return missing;
}

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

export class MultiDensityStage {
  constructor({ api, storage = null, now = () => new Date() } = {}) {
    if (!api) throw new Error('MultiDensityStage requires an api client');
    this.api = api;
    this.storage = storage || memoryStorage();
    this.now = now;
    this.guard = new StageGuard();
    this.history = new HistoryStore(this.storage, 'sched-grid-stage-history-v1');
    this.anchors = new AnchorBook();

    const prefs = this._loadPrefs();
    this.density = normalizeDensity(prefs.density || 'standard');
    this.selectedId = typeof prefs.selectedId === 'string' ? prefs.selectedId : null;
    this.filters = {
      category: 'all',
      resourceId: 'all',
      status: 'all',
      query: '',
      ...(prefs.filters || {}),
    };

    this.open = false;
    this.entering = false;
    this.loading = false;
    this.descriptor = null;
    this.envelope = null;
    this.events = [];
    this.resources = [];
    this.layout = null;
    this.confirmation = null;
    this.sourceRemoved = false;
    this.error = null;
    this.notice = null;
    this.lastToken = null;
    this.scroll = { scrollLeft: 0, scrollTop: 0 };
    this.viewport = { clientWidth: 900, clientHeight: 600 };
    this.scrollRequest = null;
    this._listeners = new Set();

    this.recomputeLayout();
  }

  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  emit(extra = {}) {
    for (const listener of Array.from(this._listeners)) {
      try {
        listener(this, extra);
      } catch (err) {
        // A rendering listener must not break the stage state machine.
        console.error('stage listener failed', err);
      }
    }
  }

  _loadPrefs() {
    try {
      return JSON.parse(this.storage.getItem(PREFS_KEY) || '{}');
    } catch {
      return {};
    }
  }

  persistPrefs() {
    try {
      this.storage.setItem(PREFS_KEY, JSON.stringify({
        density: this.density,
        selectedId: this.selectedId,
        filters: this.filters,
      }));
    } catch {
      // Persistence is best-effort.
    }
  }

  setViewport(viewport) {
    this.viewport = { ...this.viewport, ...viewport };
  }

  setNotice(notice) {
    this.notice = notice || null;
    this.emit();
  }

  // Enter (or re-enter after close): the stage identity triple is mandatory.
  async enter({ omit = '' } = {}) {
    this.entering = true;
    this.error = null;
    this.emit();
    try {
      const result = await this.api.fetchDescriptor({ omit });
      const descriptor = result.data;
      const missing = validateStageDescriptor(descriptor);
      if (missing.length > 0) {
        this.open = false;
        this.descriptor = descriptor || null;
        this.error = {
          kind: 'descriptor-incomplete',
          missing,
          message: `多密度环节描述缺少必需字段：${missing.join('、')}（来源 / 版本 / 失败节点缺一不可）`,
          failureNode: descriptor?.failureNode || '',
        };
        this.history.add({
          kind: 'stage-enter-rejected',
          reason: 'descriptor-incomplete',
          detail: this.error.message,
          source: descriptor?.source?.uri || '',
          version: descriptor?.version || '',
        });
        this.entering = false;
        this.emit();
        return { ok: false, missing };
      }
      this.descriptor = descriptor;
      this.sourceRemoved = descriptor.source?.removed === true;
      this.open = true;
      this.history.add({
        kind: 'stage-enter',
        reason: omit ? `enter-with-omit:${omit}` : 'enter',
        detail: `进入多密度环节：来源 ${descriptor.source.id || descriptor.source.uri} · 版本 ${descriptor.version} · 失败节点 ${descriptor.failureNode}`,
        source: descriptor.source?.uri || '',
        version: descriptor.version,
        failureNode: descriptor.failureNode,
      });
      await this.loadGrid({ reason: 'enter' });
      this.entering = false;
      this.emit();
      return { ok: true };
    } catch (err) {
      this.entering = false;
      this.open = false;
      this.error = this._errorFrom(err, 'load-descriptor');
      this.history.add({
        kind: 'stage-enter-failed',
        reason: this.error.code,
        detail: this.error.message,
        failureNode: this.error.failureNode,
        source: this.error.dataSource,
      });
      this.emit();
      return { ok: false, error: this.error };
    }
  }

  close() {
    this.open = false;
    this.scrollRequest = null;
    this.history.add({
      kind: 'stage-close',
      reason: 'user-close',
      detail: '关闭多密度环节；密度、选中事件与筛选条件保留在本地状态中',
      source: this.descriptor?.source?.uri || '',
      version: this.descriptor?.version || '',
    });
    this.emit();
  }

  _errorFrom(err, fallbackStep) {
    return {
      kind: 'request',
      code: err?.code || 'ERROR',
      message: err?.message || String(err),
      failureNode: err?.failureNode || err?.atStep || fallbackStep,
      atStep: err?.atStep || fallbackStep,
      dataSource: err?.dataSource || '',
      status: err?.status || 0,
    };
  }

  recomputeLayout() {
    this.layout = layoutGrid(this.events, this.resources, this.density, this.filters);
  }

  categories() {
    return [...new Set(this.events.map((event) => event.category).filter(Boolean))].sort();
  }

  selectedEvent() {
    return this.events.find((event) => event.id === this.selectedId) || null;
  }

  selectedVisible() {
    if (!this.selectedId) return false;
    return this.layout.blocks.some((block) => block.eventId === this.selectedId);
  }

  async loadGrid({ delay = 0, fail = '', reason = 'reload' } = {}) {
    this.loading = true;
    this.error = null;
    this.emit();
    const token = this.guard.begin('grid', { reason });
    try {
      const result = await this.api.fetchGrid({
        density: this.density,
        delay,
        fail,
        token,
      });
      const outcome = this.applyIncoming(token, result);
      this.loading = false;
      this.emit();
      return outcome;
    } catch (err) {
      this.loading = false;
      this.error = this._errorFrom(err, 'load-grid');
      this.history.add({
        kind: 'request-failed',
        reason: fail ? 'injected-failure' : reason,
        detail: this.error.message,
        failureNode: this.error.failureNode,
        source: this.error.dataSource,
      });
      this.emit();
      return { applied: false, reason: 'error', error: this.error };
    }
  }

  // Applies a grid response only when the guard accepts it. Rejected responses
  // are recorded in the history area and never mutate the rendered state.
  applyIncoming(token, result) {
    const decision = this.guard.classify(token);
    if (!decision.apply) {
      this.history.add({
        kind: 'response-rejected',
        reason: decision.reason,
        requestId: result?.requestId || '',
        source: result?.data?.source?.uri || this.descriptor?.source?.uri || '',
        version: result?.data?.version || this.descriptor?.version || '',
        detail: decision.reason === 'late-after-confirm'
          ? '迟到的多密度环节响应被拒收：已完成确认不可覆盖'
          : '过期代次的响应被拒收',
      });
      this.notice = {
        kind: 'warn',
        text: decision.reason === 'late-after-confirm'
          ? '迟到响应已拒收，已完成确认保持不变'
          : '过期响应已丢弃，当前网格保持不变',
      };
      return { applied: false, reason: decision.reason };
    }
    this.guard.markAccepted(token);
    this.lastToken = token;
    const data = result.data || {};
    this.envelope = data;
    this.events = Array.isArray(data.events) ? data.events : [];
    this.resources = Array.isArray(data.resources) ? data.resources : [];
    if (data.source && data.version && data.failureNode) {
      this.descriptor = {
        ...(this.descriptor || {}),
        stageId: data.stageId || StageID_FALLBACK,
        stageName: data.stageName || '多密度排期网格',
        source: data.source,
        version: data.version,
        failureNode: data.failureNode,
        fieldSet: data.fieldSet || [],
      };
      this.sourceRemoved = data.source?.removed === true;
    }
    this.error = null;
    this.recomputeLayout();
    return { applied: true, reason: 'ok' };
  }

  // Density switch: presentation only. Selection and filters are untouched;
  // the scroll target preserves the time anchor and per-density memory.
  setDensity(nextDensity) {
    const density = normalizeDensity(nextDensity);
    if (density === this.density) return { changed: false };
    const fromSpec = densitySpec(this.density);
    const toSpec = densitySpec(density);
    const scrollTarget = this.anchors.resolveSwitch(
      this.density, density, fromSpec, toSpec, this.scroll, this.viewport,
    );
    this.density = density;
    this.scrollRequest = scrollTarget;
    this.recomputeLayout();
    this.persistPrefs();
    this.emit({ densityChanged: true, scrollTarget });
    return { changed: true, scrollTarget };
  }

  recordScroll(scroll) {
    this.scroll = {
      scrollLeft: Number(scroll.scrollLeft) || 0,
      scrollTop: Number(scroll.scrollTop) || 0,
    };
    this.anchors.recordScroll(this.density, densitySpec(this.density), this.scroll);
  }

  setFilters(patch) {
    this.filters = { ...this.filters, ...patch };
    this.recomputeLayout();
    this.persistPrefs();
    this.emit({ filtersChanged: true });
    return this.filters;
  }

  resetFilters() {
    this.filters = { category: 'all', resourceId: 'all', status: 'all', query: '' };
    this.recomputeLayout();
    this.persistPrefs();
    this.emit({ filtersChanged: true });
  }

  // Selecting by stable id never depends on the current filter result, and
  // switching filters never clears an existing selection.
  select(eventId) {
    this.selectedId = eventId || null;
    this.persistPrefs();
    this.emit({ selectionChanged: true });
  }

  confirmSelection() {
    const event = this.selectedEvent();
    if (!event) {
      this.setNotice({ kind: 'error', text: '请先在网格中选择一个事件，再完成确认' });
      return null;
    }
    const confirmation = this.guard.markConfirmed(this.lastToken, {
      selectedId: event.id,
      source: this.descriptor?.source?.uri || this.envelope?.source?.uri || '',
      version: this.descriptor?.version || this.envelope?.version || '',
    });
    this.confirmation = { ...confirmation, title: event.title };
    this.history.add({
      kind: 'confirmation',
      reason: 'schedule-confirmed',
      requestId: this.envelope?.requestId || '',
      source: confirmation.source,
      version: confirmation.version,
      detail: `已确认选中事件 ${event.id}「${event.title}」；之后的迟到响应不得覆盖该确认`,
    });
    this.notice = { kind: 'success', text: `已完成确认 ${confirmation.id}（${event.id}）` };
    this.emit({ confirmed: this.confirmation });
    return this.confirmation;
  }

  clearConfirmation() {
    this.guard.clearConfirmation();
    this.confirmation = null;
    this.notice = { kind: 'info', text: '已撤销确认，可再次确认' };
    this.emit();
  }

  // Simulates a response from a request that was issued before the completed
  // confirmation (same token as the currently confirmed grid payload).
  async simulateLateResponse({ delay = 1200 } = {}) {
    const token = this.lastToken || this.guard.begin('grid', { reason: 'late-simulation' });
    this.notice = { kind: 'info', text: '正在等待迟到的多密度环节响应…' };
    this.emit();
    try {
      const result = await this.api.fetchGrid({
        density: this.density,
        delay,
        token,
      });
      const outcome = this.applyIncoming(token, result);
      this.emit({ lateResponse: outcome });
      return outcome;
    } catch (err) {
      this.history.add({
        kind: 'late-response-failed',
        reason: err?.code || 'error',
        detail: this._errorFrom(err, 'load-grid').message,
        failureNode: err?.failureNode || '',
      });
      this.notice = { kind: 'error', text: `迟到响应请求失败：${err?.message || err}` };
      this.emit();
      return { applied: false, reason: 'error' };
    }
  }

  // Removing the source object: archive the current accepted response into the
  // stage history, then invalidate the request generation so in-flight
  // responses from the old source can no longer apply.
  async removeSource(sourceId = PRIMARY_SOURCE_ID) {
    const archived = this.envelope
      ? this.history.add({
          kind: 'response-archived',
          reason: 'source-removed',
          requestId: this.envelope.requestId || '',
          source: this.descriptor?.source?.uri || this.envelope.source?.uri || '',
          version: this.envelope.version || this.descriptor?.version || '',
          eventCount: this.events.length,
          detail: `来源对象 ${sourceId} 已移除；移除前的固定字段响应归档到多密度环节历史区`,
          snapshot: {
            requestId: this.envelope.requestId,
            version: this.envelope.version,
            source: this.envelope.source,
            density: this.envelope.density,
            window: this.envelope.window,
            resources: this.envelope.resources,
            events: this.envelope.events,
          },
        })
      : null;

    let removalError = null;
    try {
      await this.api.removeSource(sourceId);
    } catch (err) {
      removalError = this._errorFrom(err, 'remove-source');
    }

    this.guard.invalidate('source-removed');
    this.sourceRemoved = true;
    if (this.descriptor?.source) {
      this.descriptor.source = { ...this.descriptor.source, removed: true };
    }
    this.history.add({
      kind: 'source-removed',
      reason: removalError ? 'remove-source-failed' : 'remove-source',
      detail: removalError
        ? `来源移除请求失败：${removalError.message}`
        : `来源对象 ${sourceId} 已移除，旧响应进入历史区，新代次请求已开启`,
      failureNode: removalError?.failureNode || 'resolve-source',
    });
    this.notice = {
      kind: removalError ? 'error' : 'warn',
      text: removalError
        ? `移除来源失败：${removalError.message}`
        : '来源对象已移除：旧响应已归档到历史区，迟到响应将被拒收',
    };
    this.emit({ sourceRemoved: true, archived });
    return { archived, removalError };
  }

  async resetProxy() {
    try {
      await this.api.reset();
    } catch (err) {
      this.notice = { kind: 'error', text: `重置代理失败：${err.message}` };
      this.emit();
      return;
    }
    this.guard.invalidate('proxy-reset');
    this.sourceRemoved = false;
    this.error = null;
    this.notice = { kind: 'success', text: 'Go 代理已重置为固定样例来源' };
    await this.enter({});
  }

  async injectFailure(node) {
    this.error = null;
    await this.loadGrid({ fail: node, reason: `inject:${node}` });
  }

  clearError() {
    this.error = null;
    this.emit();
  }

  dismissNotice() {
    this.notice = null;
    this.emit();
  }
}

const StageID_FALLBACK = 'multi-density-grid';

export { memoryStorage };
