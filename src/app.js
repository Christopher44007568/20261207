// 布局稳定性回归器前端应用：场景切换、真实 DOM 采集、Go 并发结果渲染、
// 阈值/可接受标记、重跑稳定性对比、冲突定位、历史证据与界面生命周期销毁。
import { RunController, RUN_STATUS, makeRunId } from './run-controller.js';
import { compareSnapshots, compareAttempts, metricsFromSnapshots, suggestedTolerance, STATUS } from './layout-diff.js';
import { captureSnapshot, preloadPinnedFonts, waitForLayoutSettle, locateElement, clearHighlights } from './snapshot.js';
import { baselineHTML, renderBaseline, clearStage, applyMutation } from './fixtures.js';
import {
  fetchScenarios, fetchEvidence, fetchEvidenceRun, cleanScenario as cleanScenarioAPI, dispatchStream, ApiError,
} from './api-client.js';

const STATUS_META = {
  moved: { label: '真实位移', badge: 's-moved' },
  hidden: { label: '隐藏忽略', badge: 's-hidden' },
  'within-threshold': { label: '阈值内', badge: 's-within-threshold' },
  accepted: { label: '已接受', badge: 's-accepted' },
  stable: { label: '位置稳定', badge: 's-stable' },
  added: { label: '新增元素', badge: 's-added' },
  removed: { label: '移除元素', badge: 's-removed' },
};

const SEVERITY_RANK = { moved: 0, removed: 1, accepted: 2, 'within-threshold': 3, added: 4, stable: 5, hidden: 6 };

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function fmtDelta(value) {
  const n = Number(value) || 0;
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}`;
}

function shortRunId(runId) {
  return runId ? runId.replace(/^lr-/, '').slice(0, 12) : '';
}

export class LayoutRegressorApp {
  constructor() {
    this.root = document.getElementById('lr-shell');
    this.launch = document.getElementById('lr-launch');
    this.stage = document.getElementById('lr-stage');
    this.stageEmpty = document.getElementById('stage-empty');
    this.el = (id) => document.getElementById(id);

    this.catalog = [];
    this.catalogById = new Map();
    this.activeId = 'font-replacement';
    this.resultTabId = null;
    this.policies = {};
    this.snapshots = {};
    this.localResults = {};
    this.stability = {};
    this.attemptMetrics = {};
    this.history = [];
    this.evidenceView = null;
    this.selectedFinding = null;
    this.conflictView = null;
    this.faultInjection = false;
    this.phase = { key: 'idle', text: '未运行' };

    this.controller = new RunController();
    this.unsubscribe = this.controller.subscribe(() => {
      this.renderScenarioList();
      this.renderResults();
    });

    this.runGeneration = 0;
    this.runAbort = null;
    this.stageAbort = null;
    this.toastTimer = null;
    this.cleanConfirmTimer = null;
    this.cleanConfirmId = null;
    this.destroyed = false;
    this.listenSignal = new AbortController();

    this.cacheDom();
    this.bindEvents();
    this.resetDynamicDom();
  }

  // 重新进入界面时复用同一静态 DOM，新实例先清掉上一轮残留的动态结果，
  // 保证“每轮操作销毁专属状态”在视图层同样可观察。
  resetDynamicDom() {
    this.dom.resultBody.innerHTML = '<div class="lr-empty-hint">正在初始化布局稳定性回归器…</div>';
    this.dom.runBanner.innerHTML = '';
    this.dom.summaryChips.innerHTML = '';
    this.dom.stabilityBadge.innerHTML = '';
    this.dom.resultTabs.innerHTML = '';
    this.dom.resultTabs.hidden = true;
    this.dom.runIdBadge.textContent = '未运行';
    this.dom.conflictCard.hidden = true;
    this.dom.conflictBody.innerHTML = '';
    this.dom.rerunBtn.hidden = true;
    this.dom.runBtn.disabled = false;
    this.dom.runBtn.textContent = '运行回归';
    this.dom.thresholdInput.value = '2';
  }

  cacheDom() {
    this.dom = {
      scenarioList: this.el('scenario-list'),
      historyList: this.el('history-list'),
      evidenceCount: this.el('evidence-count'),
      assetChips: this.el('asset-chips'),
      activeTitle: this.el('active-scenario-title'),
      activeCause: this.el('active-scenario-cause'),
      phaseBadge: this.el('phase-badge'),
      conflictCard: this.el('conflict-card'),
      conflictBody: this.el('conflict-body'),
      runIdBadge: this.el('run-id-badge'),
      runBanner: this.el('run-banner'),
      thresholdInput: this.el('threshold-input'),
      runBtn: this.el('run-active-btn'),
      rerunBtn: this.el('rerun-btn'),
      summaryChips: this.el('summary-chips'),
      stabilityBadge: this.el('stability-badge'),
      resultTabs: this.el('result-tabs'),
      resultBody: this.el('result-body'),
      toast: this.el('toast'),
      faultToggle: this.el('fault-toggle'),
      cleanBtn: document.querySelector('[data-action="clean-scenario"]'),
    };
  }

  async init() {
    preloadPinnedFonts();
    try {
      const data = await fetchScenarios();
      this.catalog = data.scenarios ?? [];
      for (const sc of this.catalog) {
        this.catalogById.set(sc.id, sc);
        this.policies[sc.id] = { thresholdPx: sc.defaultThresholdPx ?? 2, acceptances: [] };
      }
      if (!this.catalogById.has(this.activeId) && this.catalog.length) this.activeId = this.catalog[0].id;
    } catch (err) {
      this.toast(`无法连接 Go 请求处理器：${err.message}`, 'error');
    }
    this.dom.thresholdInput.value = String(this.policyFor(this.activeId).thresholdPx);
    this.renderAll();
    this.loadStageBaseline(this.activeId);
    this.refreshHistory().catch(() => undefined);
  }

  policyFor(id) {
    return this.policies[id] ?? { thresholdPx: 2, acceptances: [] };
  }

  metaFor(id) {
    const sc = this.catalogById.get(id);
    if (!sc) return null;
    const assets = sc.assets ?? [];
    let sourceAsset = assets[0];
    if (id === 'font-replacement') sourceAsset = assets.find((a) => a.key === 'font:lr-alt') ?? sourceAsset;
    if (id === 'async-block') sourceAsset = assets.find((a) => a.kind === 'endpoint') ?? sourceAsset;
    let source = `${sc.causeCode}`;
    if (sourceAsset) {
      source = `${sourceAsset.name} ${sourceAsset.version}`;
      if (sourceAsset.sha256) source += ` sha256:${String(sourceAsset.sha256).slice(0, 12)}`;
      else if (sourceAsset.path) source += ` (${sourceAsset.path})`;
    }
    return {
      scenarioId: sc.id,
      causeCode: sc.causeCode,
      source,
      triggerId: sc.triggerId ?? '',
      message: sc.description ?? '',
    };
  }

  manifestFor(id) {
    return this.catalogById.get(id)?.manifest ?? {};
  }

  toast(message, kind = '') {
    clearTimeout(this.toastTimer);
    this.dom.toast.textContent = message;
    this.dom.toast.className = `lr-toast is-show${kind ? ` is-${kind}` : ''}`;
    this.toastTimer = setTimeout(() => {
      this.dom.toast.className = 'lr-toast';
    }, 3600);
  }

  async refreshHistory() {
    try {
      const data = await fetchEvidence();
      this.history = data.evidence ?? [];
    } catch {
      this.history = [];
    }
    this.renderHistory();
  }

  // 关闭界面：销毁本轮全部专属状态、计时器、监听器与进行中的请求。
  destroy() {
    this.destroyed = true;
    clearTimeout(this.toastTimer);
    clearTimeout(this.cleanConfirmTimer);
    this.runGeneration += 1;
    this.runAbort?.abort();
    this.stageAbort?.abort();
    this.listenSignal.abort();
    this.unsubscribe?.();
    this.controller.destroy();
    clearHighlights(this.stage);
    clearStage(this.stage);
    this.evidenceView = null;
    this.snapshots = {};
    this.localResults = {};
    this.policies = {};
    this.history = [];
    this.conflictView = null;
    this.selectedFinding = null;
  }

  close() {
    this.destroy();
    this.root.hidden = true;
    this.launch.hidden = false;
    currentApp = null;
  }

  open() {
    this.launch.hidden = true;
    this.root.hidden = false;
    const next = new LayoutRegressorApp();
    currentApp = next;
    next.init();
    return next;
  }

  bindEvents() {
    const signal = this.listenSignal.signal;
    this.root.addEventListener('click', (event) => this.onShellClick(event), { signal });
    this.stage.addEventListener('click', (event) => this.onStageClick(event), { signal });
    this.dom.thresholdInput.addEventListener('input', () => this.onThresholdChange(), { signal });
    this.dom.faultToggle.addEventListener('change', () => {
      this.faultInjection = this.dom.faultToggle.checked;
      this.toast(this.faultInjection ? '故障注入已开启：下一次运行将整体失败' : '故障注入已关闭');
    }, { signal });
    this.root.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[role="button"][data-action]')) {
        event.preventDefault();
        event.target.click();
      }
    }, { signal });
  }

  onShellClick(event) {
    const actionEl = event.target.closest?.('[data-action]');
    if (!actionEl || !this.root.contains(actionEl)) return;
    const action = actionEl.getAttribute('data-action');
    const id = actionEl.getAttribute('data-id');
    switch (action) {
      case 'close-app': this.close(); break;
      case 'run-active': this.startRun([this.activeId]); break;
      case 'rerun-active': this.startRun([this.activeId]); break;
      case 'run-all': this.startRun(['font-replacement', 'image-insertion', 'async-block']); break;
      case 'select-scenario': this.selectScenario(id); break;
      case 'select-result-tab': this.resultTabId = id; this.renderResults(); break;
      case 'reset-stage': this.loadStageBaseline(this.activeId); this.toast('舞台已重置为场景基线'); break;
      case 'clean-scenario': this.requestCleanScenario(); break;
      case 'refresh-history': this.refreshHistory().then(() => this.toast('历史证据已刷新')); break;
      case 'open-evidence': this.openEvidence(id); break;
      case 'locate': this.locateFinding(id, actionEl.getAttribute('data-scenario') || this.activeId); break;
      case 'accept': this.markAccept(id); break;
      case 'unaccept': this.unmarkAccept(id); break;
      case 'close-conflict': this.hideConflict(); break;
      case 'retry-last': {
        const plan = this.controller.getState().plan;
        if (plan) this.startRun(plan.scenarioIds);
        break;
      }
      default: break;
    }
  }

  onStageClick(event) {
    const tracked = event.target.closest?.('[data-lr-id]');
    if (!tracked || !this.stage.contains(tracked)) return;
    const id = tracked.getAttribute('data-lr-id');
    this.selectedFinding = { scenarioId: this.activeId, elementId: id };
    this.renderResults();
    this.showConflictForElement(this.activeId, id);
  }

  renderAll() {
    this.renderAssetChips();
    this.renderScenarioList();
    this.renderHistory();
    this.renderStageHeader();
    this.renderResults();
    const policy = this.policyFor(this.activeId);
    if (document.activeElement !== this.dom.thresholdInput) {
      this.dom.thresholdInput.value = String(policy.thresholdPx);
    }
    const hasRun = Boolean(this.controller.getState().runId);
    this.dom.rerunBtn.hidden = !hasRun;
    const running = this.controller.getState().status === RUN_STATUS.RUNNING;
    this.dom.runBtn.disabled = running;
    this.dom.runBtn.textContent = running ? '正在回归…' : (hasRun ? '再次运行' : '运行回归');
    this.dom.rerunBtn.disabled = running;
    this.dom.runAllBtn?.setAttribute('disabled', running ? 'true' : 'false');
  }

  renderAssetChips() {
    const seen = new Set();
    const chips = [];
    for (const sc of this.catalog) {
      for (const asset of sc.assets ?? []) {
        const key = `${asset.kind}:${asset.name}:${asset.version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        chips.push(`<span class="lr-asset-chip" title="${escapeHtml(asset.path)}${asset.sha256 ? ` sha256:${escapeHtml(asset.sha256)}` : ''}">${escapeHtml(asset.name)} ${escapeHtml(asset.version)}</span>`);
      }
    }
    this.dom.assetChips.innerHTML = chips.join('');
  }

  scenarioDotClass(id) {
    const state = this.controller.getState();
    if (state.status === RUN_STATUS.RUNNING && state.plan?.scenarioIds.includes(id)) {
      const item = this.controller.getItem(id);
      if (!item) return 'is-running';
      if (item.kind === 'error') return 'is-fail';
      return item.result?.verdict === 'fail' ? 'is-fail' : 'is-done';
    }
    const item = this.controller.getItem(id);
    if (item) return item.kind === 'error' ? 'is-fail' : (item.result?.verdict === 'fail' ? 'is-fail' : 'is-done');
    return '';
  }

  renderScenarioList() {
    const running = this.controller.getState().status === RUN_STATUS.RUNNING;
    this.dom.scenarioList.innerHTML = this.catalog.map((sc) => {
      const active = sc.id === this.activeId ? ' is-active' : '';
      const disabled = running ? ' is-disabled' : '';
      const dot = this.scenarioDotClass(sc.id);
      return `<button type="button" class="lr-scenario-card${active}${disabled}" data-action="select-scenario" data-id="${escapeHtml(sc.id)}" role="listitem">
        <span class="lr-scenario-card-top">
          <span class="lr-scenario-card-title">${escapeHtml(sc.title)}</span>
          <span class="lr-scenario-dot ${dot}" aria-hidden="true"></span>
        </span>
        <span class="lr-scenario-card-sub">${escapeHtml(sc.short)}</span>
        <span class="lr-scenario-card-desc">${escapeHtml(sc.description)}</span>
      </button>`;
    }).join('');
    const runAll = this.el('run-all-btn') ?? document.querySelector('[data-action="run-all"]');
    if (runAll) runAll.disabled = running;
  }

  renderHistory() {
    this.dom.evidenceCount.textContent = String(this.history.length);
    if (!this.history.length) {
      this.dom.historyList.innerHTML = '<div class="lr-history-empty">暂无历史证据，运行一次回归后自动追加</div>';
      return;
    }
    this.dom.historyList.innerHTML = this.history.slice(0, 30).map((meta) => {
      const verdictText = meta.status === 'error' ? '场景失败'
        : meta.verdict === 'pass' ? '通过'
          : meta.verdict === 'asset-conflict' ? '版本冲突' : '发现位移';
      const time = new Date(meta.createdAt).toLocaleString('zh-CN', { hour12: false });
      return `<button type="button" class="lr-history-item" data-action="open-evidence" data-run="${escapeHtml(meta.runId)}">
        <span class="lr-history-row1">
          <span>${escapeHtml(meta.title || meta.scenarioId)}</span>
          <span class="lr-status-badge ${meta.verdict === 'pass' ? 's-accepted' : 's-moved'}">${escapeHtml(verdictText)}</span>
        </span>
        <span class="lr-history-row2">${escapeHtml(shortRunId(meta.runId))} · ${escapeHtml(time)} · 位移${meta.moved ?? 0} 隐藏${meta.hidden ?? 0}</span>
      </button>`;
    }).join('');
  }

  renderStageHeader() {
    const sc = this.catalogById.get(this.activeId);
    this.dom.activeTitle.textContent = sc ? `${sc.title} · ${sc.short}` : '加载场景中…';
    this.dom.activeCause.textContent = sc ? sc.causeTag : '';
    this.dom.phaseBadge.textContent = this.phase.text;
    this.dom.phaseBadge.className = `lr-phase-badge lr-phase-${this.phase.key}`;
  }

  setPhase(key, text) {
    this.phase = { key, text };
    this.renderStageHeader();
  }

  resultForGroup(id) {
    if (this.evidenceView) {
      return this.evidenceView.items.find((item) => item.scenarioId === id)?.result ?? null;
    }
    return this.localResults[id] ?? this.controller.getItem(id)?.result ?? null;
  }

  currentGroups() {
    if (this.evidenceView) {
      return this.evidenceView.items.map((item) => ({
        id: item.scenarioId,
        title: this.catalogById.get(item.scenarioId)?.title ?? item.scenarioId,
        result: item.result ?? null,
        error: item.error ? { message: item.error, code: 'EVIDENCE_ERROR' } : null,
        source: 'evidence',
      }));
    }
    const state = this.controller.getState();
    if (!state.plan) return [];
    return state.plan.scenarioIds.map((id) => {
      const item = this.controller.getItem(id);
      return {
        id,
        title: this.catalogById.get(id)?.title ?? id,
        pending: !item,
        error: item?.kind === 'error' ? item.error : null,
        result: this.localResults[id] ?? item?.result ?? null,
        source: 'run',
      };
    });
  }

  renderResults() {
    const state = this.controller.getState();
    const groups = this.currentGroups();

    this.dom.runIdBadge.textContent = this.evidenceView
      ? `证据 ${shortRunId(this.evidenceView.runId)}`
      : state.runId ? `run ${shortRunId(state.runId)}` : '未运行';

    this.dom.runBanner.innerHTML = this.renderBanner(state, groups);
    this.renderSummaryChips(groups);

    if (groups.length > 1) {
      const selected = this.resultTabId && groups.some((g) => g.id === this.resultTabId)
        ? this.resultTabId
        : (groups.some((g) => g.id === this.activeId) ? this.activeId : groups[0].id);
      this.viewGroupId = selected;
      this.dom.resultTabs.hidden = false;
      this.dom.resultTabs.innerHTML = groups.map((g) => {
        const dotClass = g.error ? 'is-fail' : g.result?.verdict === 'fail' ? 'is-fail' : g.result ? 'is-done' : '';
        return `<button type="button" class="lr-result-tab${g.id === selected ? ' is-active' : ''}" data-action="select-result-tab" data-id="${escapeHtml(g.id)}">
          <span class="lr-tab-dot lr-scenario-dot ${dotClass}" style="position:static;width:7px;height:7px"></span>${escapeHtml(g.title)}
        </button>`;
      }).join('');
    } else {
      this.dom.resultTabs.hidden = true;
      this.dom.resultTabs.innerHTML = '';
      this.viewGroupId = groups[0]?.id ?? this.activeId;
    }

    this.dom.thresholdInput.value = String(this.policyFor(this.viewGroupId).thresholdPx);
    this.renderStability();
    this.renderResultBody(state, groups);
  }

  renderBanner(state, groups) {
    if (this.evidenceView) {
      const time = new Date(this.evidenceView.createdAt).toLocaleString('zh-CN', { hour12: false });
      return `<div class="lr-banner lr-banner-success">📁 正在查看历史证据 <b>${escapeHtml(shortRunId(this.evidenceView.runId))}</b> · ${escapeHtml(time)}；点击「运行回归」可按当前策略重跑同一场景。</div>`;
    }
    if (state.status === RUN_STATUS.RUNNING) {
      const n = state.plan?.scenarioIds.length ?? 0;
      return `<div class="lr-banner lr-banner-running"><span class="lr-spinner"></span> Go 处理器正在并发执行 ${n} 个场景并分别下发结果…</div>`;
    }
    if (state.status === RUN_STATUS.FAILED) {
      return `<div class="lr-banner lr-banner-error"><b>本轮回归失败：</b>${escapeHtml(state.error?.message ?? '未知错误')}
        <div class="lr-banner-actions"><button type="button" class="lr-btn lr-btn-sm" data-action="retry-last">重试本轮（全新代次）</button></div></div>`;
    }
    if (state.status === RUN_STATUS.PARTIAL) {
      const failed = groups.filter((g) => g.error).map((g) => escapeHtml(g.title)).join('、');
      return `<div class="lr-banner lr-banner-partial"><b>部分并发场景下发失败：</b>${failed}。成功场景的结果仍按场景分开展示，失败场景不与其他轮次混合。
        <div class="lr-banner-actions"><button type="button" class="lr-btn lr-btn-sm" data-action="retry-last">重试全部场景</button></div></div>`;
    }
    if (state.status === RUN_STATUS.SUCCEEDED) {
      const moved = groups.reduce((n, g) => n + (g.result?.summary?.moved ?? 0) + (g.result?.summary?.removed ?? 0), 0);
      const hidden = groups.reduce((n, g) => n + (g.result?.summary?.hidden ?? 0), 0);
      const cls = moved > 0 ? 'lr-banner-partial' : 'lr-banner-success';
      const text = moved > 0 ? `回归完成：发现 <b>${moved}</b> 个真实位移/移除元素` : '回归通过：所有参与布局的元素均在阈值或接受范围内';
      return `<div class="lr-banner ${cls}">${text}；${groups.length} 个场景结果已分别下发，<b>${hidden}</b> 个隐藏元素变化未计入。</div>`;
    }
    return '';
  }

  renderSummaryChips(groups) {
    const agg = { stable: 0, withinThreshold: 0, accepted: 0, moved: 0, hidden: 0, added: 0, removed: 0 };
    let hasResult = false;
    for (const g of groups) {
      const s = g.result?.summary;
      if (!s) continue;
      hasResult = true;
      for (const key of Object.keys(agg)) agg[key] += s[key] ?? 0;
    }
    if (!hasResult) { this.dom.summaryChips.innerHTML = ''; return; }
    const chips = [
      ['moved', agg.moved, '真实位移'],
      ['hidden', agg.hidden, '隐藏忽略'],
      ['accepted', agg.accepted, '已接受'],
      ['within', agg.withinThreshold, '阈值内'],
      ['added', agg.added + agg.removed, '新增/移除'],
      ['stable', agg.stable, '稳定'],
    ];
    this.dom.summaryChips.innerHTML = chips
      .filter(([, count]) => count > 0)
      .map(([cls, count, label]) => `<span class="lr-stat is-${cls}">${label} <b>${count}</b></span>`)
      .join('');
  }

  renderStability() {
    const report = this.stability[this.viewGroupId];
    if (!report) { this.dom.stabilityBadge.innerHTML = ''; return; }
    this.dom.stabilityBadge.innerHTML = report.stable
      ? `<div class="lr-stability ok">✓ 重跑稳定 · 最大偏差 <b>${report.maxDrift.toFixed(2)}px</b>（阈值 0.5px）</div>`
      : `<div class="lr-stability drift">⚠ 重跑偏差 <b>${report.maxDrift.toFixed(2)}px</b>，超过 0.5px，请检查字体/素材版本</div>`;
  }

  renderResultBody(state, groups) {
    if (state.status === RUN_STATUS.FAILED) {
      this.dom.resultBody.innerHTML = '<div class="lr-empty-hint">本轮结果已按代次隔离清空，请根据上方失败提示重试；不会展示无法辨认的混合结果。</div>';
      return;
    }
    if (!groups.length) {
      const hint = state.status === RUN_STATUS.CANCELLED
        ? '当前运行已取消，选择场景后重新运行即可'
        : '选择左侧场景，点击「运行回归」采集前后快照并下发并发比较结果';
      this.dom.resultBody.innerHTML = `<div class="lr-empty-hint">${hint}</div>`;
      return;
    }
    const group = groups.find((g) => g.id === this.viewGroupId) ?? groups[0];
    if (group.pending && state.status === RUN_STATUS.RUNNING) {
      this.dom.resultBody.innerHTML = `<div class="lr-pending-card"><span class="lr-spinner"></span> 正在测量并等待 Go 下发「${escapeHtml(group.title)}」结果…</div>`;
      return;
    }
    if (group.error) {
      this.dom.resultBody.innerHTML = `<div class="lr-banner lr-banner-error"><b>「${escapeHtml(group.title)}」结果失败：</b>${escapeHtml(group.error.message)}</div>`;
      return;
    }
    const result = group.result;
    if (!result) {
      this.dom.resultBody.innerHTML = '<div class="lr-empty-hint">暂无结果</div>';
      return;
    }
    this.dom.resultBody.innerHTML = this.renderFindings(group.id, result);
  }

  renderFindings(scenarioId, result) {
    const policy = this.policyFor(scenarioId);
    const sorted = [...result.findings].sort((a, b) =>
      (SEVERITY_RANK[a.status] ?? 9) - (SEVERITY_RANK[b.status] ?? 9) || a.elementId.localeCompare(b.elementId));
    const active = sorted.filter((f) => f.status !== STATUS.HIDDEN);
    const hidden = sorted.filter((f) => f.status === STATUS.HIDDEN);
    const selectedId = this.selectedFinding?.scenarioId === scenarioId ? this.selectedFinding.elementId : null;
    const row = (f) => {
      const meta = STATUS_META[f.status] ?? { label: f.status, badge: '' };
      const isSelected = f.elementId === selectedId ? ' is-selected' : '';
      const deltaClass = f.status === 'moved' ? 'lr-delta-bad' : (f.status === 'accepted' || f.status === 'within-threshold' ? 'lr-delta-ok' : '');
      let action = '';
      if (f.status === 'moved' || f.status === 'within-threshold') {
        const tol = suggestedTolerance(f, policy.thresholdPx);
        action = `<button type="button" class="lr-mini-btn is-accept" data-action="accept" data-id="${escapeHtml(f.elementId)}" data-scenario="${escapeHtml(scenarioId)}">标记可接受 ≤${tol.toFixed(1)}px</button>`;
      } else if (f.status === 'accepted') {
        action = `<button type="button" class="lr-mini-btn" data-action="unaccept" data-id="${escapeHtml(f.elementId)}" data-scenario="${escapeHtml(scenarioId)}">撤销标记（≤${Number(f.tolerancePx ?? 0).toFixed(1)}px）</button>`;
      }
      const conflictTag = f.conflict?.code
        ? `<span class="lr-conflict-tag" title="${escapeHtml(f.conflict.source ?? f.conflict.message ?? '')}">${escapeHtml(f.conflict.code)}</span>` : '';
      return `<div class="lr-finding is-${f.status}${isSelected}" role="button" tabindex="0"
          data-action="locate" data-id="${escapeHtml(f.elementId)}" data-scenario="${escapeHtml(scenarioId)}"
          data-finding-id="${escapeHtml(`${scenarioId}:${f.elementId}`)}">
        <div class="lr-finding-row1">
          <span class="lr-finding-id">${escapeHtml(f.elementId)}</span>
          <span class="lr-finding-label">${escapeHtml(f.label ?? '')}</span>
          <span class="lr-status-badge ${meta.badge}">${meta.label}</span>
        </div>
        <div class="lr-finding-row2">
          <span>Δx <b class="${deltaClass}">${fmtDelta(f.dx)}</b></span>
          <span>Δy <b class="${deltaClass}">${fmtDelta(f.dy)}</b></span>
          <span>距离 ${Number(f.distance).toFixed(2)}px</span>
          ${f.status === 'accepted' ? `<span>容差 ${Number(f.tolerancePx ?? 0).toFixed(1)}px</span>` : `<span>阈值 ${Number(f.thresholdPx ?? 0).toFixed(1)}px</span>`}
          ${conflictTag}
          <span class="lr-finding-actions">${action}<button type="button" class="lr-mini-btn" data-action="locate" data-id="${escapeHtml(f.elementId)}" data-scenario="${escapeHtml(scenarioId)}">定位</button></span>
        </div>
      </div>`;
    };
    let html = `<div class="lr-group-title"><span>${escapeHtml(this.catalogById.get(scenarioId)?.title ?? scenarioId)} · 判定 ${escapeHtml(result.verdict)}</span><span>${result.summary.moved} 真实位移 / ${result.summary.hidden} 隐藏</span></div>`;
    html += active.map(row).join('');
    if (hidden.length) {
      html += `<div class="lr-group-title" style="margin-top:10px"><span>已忽略的隐藏元素（不计入回归结果）</span><span>${hidden.length}</span></div>`;
      html += hidden.map(row).join('');
    }
    if (!result.assetVersionsOK) {
      html += `<div class="lr-banner lr-banner-partial" style="margin-top:8px">⚠ 快照素材版本不一致：${escapeHtml((result.warnings ?? []).join('；'))}</div>`;
    }
    return html;
  }

  onThresholdChange() {
    const id = this.viewGroupId ?? this.activeId;
    const value = Number(this.dom.thresholdInput.value);
    this.policies[id] = {
      ...this.policyFor(id),
      thresholdPx: Number.isFinite(value) ? Math.max(0, value) : 2,
    };
    this.reclassify(id);
    this.renderResults();
  }

  // 策略变化后用纯引擎基于已采集快照即时重判，无需重新测量或请求服务器。
  reclassify(id) {
    const bundle = this.snapshots[id];
    if (!bundle) return;
    this.localResults[id] = compareSnapshots(
      bundle.before, bundle.after, this.policyFor(id), this.metaFor(id),
      this.controller.getState().runId ?? '',
    );
  }

  markAccept(elementId) {
    const sid = this.viewGroupId ?? this.activeId;
    const result = this.resultForGroup(sid);
    const finding = result?.findings?.find((f) => f.elementId === elementId);
    if (!finding) return;
    const policy = this.policyFor(sid);
    const tolerance = suggestedTolerance(finding, policy.thresholdPx);
    policy.acceptances = policy.acceptances.filter((a) => a.elementId !== elementId);
    policy.acceptances.push({ elementId, tolerancePx: tolerance, axis: finding.axis ?? 'both', reason: '用户标出的可接受位移' });
    this.reclassify(sid);
    this.renderResults();
    this.toast(`已把 ${elementId} 的位移标记为可接受（≤${tolerance.toFixed(1)}px）；重跑同一场景将按该规则比较`, 'ok');
  }

  unmarkAccept(elementId) {
    const sid = this.viewGroupId ?? this.activeId;
    const policy = this.policyFor(sid);
    policy.acceptances = policy.acceptances.filter((a) => a.elementId !== elementId);
    delete this.localResults[sid];
    this.renderResults();
    this.toast(`已撤销 ${elementId} 的可接受标记`);
  }

  // 切换场景：作废正在进行的代次与舞台任务，装载该场景基线。
  async selectScenario(id) {
    if (!this.catalogById.has(id)) return;
    this.runGeneration += 1;
    this.runAbort?.abort();
    this.stageAbort?.abort();
    this.controller.cancel();
    this.evidenceView = null;
    this.resultTabId = null;
    this.selectedFinding = null;
    this.hideConflict(true);
    this.activeId = id;
    this.dom.thresholdInput.value = String(this.policyFor(id).thresholdPx);
    this.renderAll();
    await this.loadStageBaseline(id);
  }

  async loadStageBaseline(id) {
    const sc = this.catalogById.get(id);
    if (!sc) return;
    this.activeId = id;
    this.setPhase('idle', '基线装载中');
    renderBaseline(this.stage, id);
    this.stageEmpty.hidden = true;
    this.stageAbort?.abort();
    const ac = new AbortController();
    this.stageAbort = ac;
    try {
      await waitForLayoutSettle(this.stage);
      if (!ac.signal.aborted && !this.destroyed) this.setPhase('idle', '基线就绪');
    } catch {
      if (!ac.signal.aborted) this.setPhase('idle', '基线就绪');
    }
    this.renderStageHeader();
  }

  // 重新渲染某场景的“变更后”舞台（用于历史/其他分组的定位）。
  async showAfterState(id) {
    this.stageAbort?.abort();
    const ac = new AbortController();
    this.stageAbort = ac;
    renderBaseline(this.stage, id);
    await waitForLayoutSettle(this.stage);
    await applyMutation(id, this.stage, { signal: ac.signal });
    await waitForLayoutSettle(this.stage);
  }

  async locateFinding(elementId, scenarioId) {
    const sid = scenarioId || this.viewGroupId || this.activeId;
    this.activeId = sid;
    this.selectedFinding = { scenarioId: sid, elementId };
    const result = this.resultForGroup(sid);
    const finding = result?.findings?.find((f) => f.elementId === elementId) ?? null;
    try {
      await this.showAfterState(sid);
    } catch (err) {
      if (err?.name !== 'AbortError') this.toast(`舞台复现失败：${err.message}`, 'error');
    }
    const code = finding?.conflict?.code ?? this.metaFor(sid)?.causeCode ?? '';
    const located = locateElement(this.stage, elementId, code);
    if (!located) this.toast(`舞台中找不到元素 ${elementId}（可能属于历史证据）`, 'error');
    this.showConflict(sid, finding);
    this.renderScenarioList();
    this.renderStageHeader();
    this.renderResults();
    requestAnimationFrame(() => {
      const row = this.dom.resultBody.querySelector(`[data-finding-id="${CSS.escape(`${sid}:${elementId}`)}"]`);
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }

  showConflict(scenarioId, finding) {
    const meta = this.metaFor(scenarioId);
    const conflict = finding?.conflict ?? (meta ? {
      code: meta.causeCode, message: meta.message, source: meta.source, triggerId: meta.triggerId,
    } : null);
    if (!finding && !conflict) { this.hideConflict(); return; }
    this.dom.conflictBody.innerHTML = `
      <div class="lr-conflict-code">${escapeHtml(conflict?.code ?? 'UNKNOWN')}</div>
      <div>${escapeHtml(conflict?.message ?? STATUS_META[finding?.status]?.label ?? '冲突')}</div>
      <div class="lr-conflict-kv"><b>元素</b><span style="font-family:var(--mono)">${escapeHtml(finding?.elementId ?? '')}</span>${finding?.label ? ` · ${escapeHtml(finding.label)}` : ''}</div>
      ${finding ? `<div class="lr-conflict-kv"><b>位置变化</b><span>Δx ${fmtDelta(finding.dx)}px · Δy ${fmtDelta(finding.dy)}px · 距离 ${Number(finding.distance).toFixed(2)}px</span></div>` : ''}
      ${conflict?.source ? `<div class="lr-conflict-kv"><b>冲突来源</b><span>${escapeHtml(conflict.source)}</span></div>` : ''}
      ${conflict?.triggerId ? `<div class="lr-conflict-kv"><b>触发元素</b><button type="button" class="lr-mini-btn" data-action="locate" data-id="${escapeHtml(conflict.triggerId)}" data-scenario="${escapeHtml(scenarioId)}">定位 ${escapeHtml(conflict.triggerId)}</button></div>` : ''}`;
    this.dom.conflictCard.hidden = false;
  }

  hideConflict(silent = false) {
    this.dom.conflictCard.hidden = true;
    this.dom.conflictBody.innerHTML = '';
    this.selectedFinding = null;
    clearHighlights(this.stage);
    if (!silent) this.renderResults();
  }

  async openEvidence(runId) {
    try {
      const bundle = await fetchEvidenceRun(runId);
      this.evidenceView = bundle;
      this.resultTabId = null;
      const firstId = bundle.items?.[0]?.scenarioId;
      if (firstId) {
        this.activeId = firstId;
        await this.loadStageBaseline(firstId);
      }
      this.renderAll();
      this.toast(`已载入历史证据 ${shortRunId(runId)}`, 'ok');
    } catch (err) {
      this.toast(`载入证据失败：${err.message}`, 'error');
    }
  }

  requestCleanScenario() {
    const id = this.activeId;
    const button = this.dom.cleanBtn;
    if (this.cleanConfirmId !== id) {
      this.cleanConfirmId = id;
      button.textContent = '确认清理？';
      clearTimeout(this.cleanConfirmTimer);
      this.cleanConfirmTimer = setTimeout(() => {
        this.cleanConfirmId = null;
        button.textContent = '清理场景';
      }, 3000);
      return;
    }
    clearTimeout(this.cleanConfirmTimer);
    this.cleanConfirmId = null;
    button.textContent = '清理场景';
    this.doCleanScenario(id);
  }

  async doCleanScenario(id) {
    try {
      const result = await cleanScenarioAPI(id);
      const sc = this.catalogById.get(id);
      this.policies[id] = { thresholdPx: sc?.defaultThresholdPx ?? 2, acceptances: [] };
      delete this.snapshots[id];
      delete this.localResults[id];
      delete this.stability[id];
      delete this.attemptMetrics[id];
      this.evidenceView = null;
      this.resultTabId = null;
      this.controller.cancel();
      await this.loadStageBaseline(id);
      await this.refreshHistory();
      this.renderAll();
      this.toast(`场景「${sc?.title ?? id}」已清理，历史证据 ${result.preservedEvidence} 条全部保留`, 'ok');
    } catch (err) {
      this.toast(`清理场景失败：${err.message}`, 'error');
    }
  }

  isRunCurrent(runGeneration, token) {
    return !this.destroyed
      && this.runGeneration === runGeneration
      && this.controller.isCurrent(token);
  }

  // 运行回归：逐场景在真实舞台采集 before/after，再交给 Go 并发分发器分别下发。
  async startRun(scenarioIds) {
    if (this.destroyed || !this.catalog.length) {
      this.toast('场景目录尚未加载完成，请确认 Go 服务已启动', 'error');
      return;
    }
    const ids = scenarioIds.filter((id) => this.catalogById.has(id));
    if (!ids.length) return;

    this.runGeneration += 1;
    const runGeneration = this.runGeneration;
    this.runAbort?.abort();
    this.runAbort = new AbortController();
    const signal = this.runAbort.signal;

    this.evidenceView = null;
    this.localResults = {};
    this.stability = {};
    this.selectedFinding = null;
    this.hideConflict(true);
    this.resultTabId = null;

    const plan = { runId: makeRunId(), scenarioIds: ids, mode: ids.length > 1 ? 'batch' : 'single' };
    const token = this.controller.start(plan);
    this.renderAll();

    const items = [];
    try {
      for (const id of ids) {
        if (!this.isRunCurrent(runGeneration, token)) return;
        this.activeId = id;
        this.dom.thresholdInput.value = String(this.policyFor(id).thresholdPx);
        this.setPhase('before', '基线快照采集中');
        renderBaseline(this.stage, id);
        this.stageEmpty.hidden = true;
        await waitForLayoutSettle(this.stage);
        if (!this.isRunCurrent(runGeneration, token)) return;

        const before = captureSnapshot(this.stage, {
          scenarioId: id, phase: 'before', assetManifest: this.manifestFor(id),
        });
        this.setPhase('before', '基线快照已采集');

        this.setPhase('after', '应用变更并采集');
        await applyMutation(id, this.stage, { signal });
        if (!this.isRunCurrent(runGeneration, token)) return;
        await waitForLayoutSettle(this.stage);
        if (!this.isRunCurrent(runGeneration, token)) return;

        const after = captureSnapshot(this.stage, {
          scenarioId: id, phase: 'after', assetManifest: this.manifestFor(id),
        });
        this.setPhase('after', '变更后快照已采集');
        this.snapshots[id] = { before, after };
        items.push({ scenarioId: id, before, after, policy: this.policyFor(id) });
        this.renderAll();
      }

      await dispatchStream({
        runId: plan.runId,
        items,
        injectFault: this.faultInjection,
        signal,
        onEvent: (event) => this.controller.handleEvent(token, event),
      });
      if (!this.isRunCurrent(runGeneration, token)) return;
      this.controller.finish(token);

      for (const item of items) this.recordStability(item.scenarioId, item.before, item.after);
      await this.refreshHistory();
      this.renderAll();

      const state = this.controller.getState();
      if (state.status === RUN_STATUS.SUCCEEDED) {
        const moved = state.items.reduce((n, it) => n + (it.result?.summary?.moved ?? 0), 0);
        this.toast(moved > 0 ? `回归完成：${moved} 个真实位移待处理，可标记可接受后重跑` : '回归通过：所有元素位置稳定或在接受范围内', moved > 0 ? '' : 'ok');
      } else if (state.status === RUN_STATUS.PARTIAL) {
        this.toast('部分场景结果下发失败，请查看横幅后重试', 'error');
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal.aborted || !this.runAbort || this.runAbort.signal.aborted) {
        return; // 被更新的运行/切换取代：旧代次静默退出，不污染当前界面
      }
      if (this.controller.isCurrent(token)) {
        this.controller.fail(token, err instanceof ApiError ? { code: err.code, message: err.message } : err);
        this.toast(`回归失败：${err.message}`, 'error');
      }
    } finally {
      if (this.runGeneration === runGeneration) this.renderAll();
    }
  }

  recordStability(id, before, after) {
    const metrics = metricsFromSnapshots(before, after);
    const previous = this.attemptMetrics[id]?.last ?? null;
    if (previous) this.stability[id] = compareAttempts(previous, metrics);
    this.attemptMetrics[id] = { last: metrics };
  }
}

let currentApp = null;

window.LayoutRegression = {
  open() { return currentApp?.open?.() ?? bootApp(); },
  close() { currentApp?.close(); },
  get app() { return currentApp; },
  state() { return currentApp?.controller?.getState?.() ?? null; },
};

function bootApp() {
  currentApp = new LayoutRegressorApp();
  document.getElementById('lr-launch').hidden = true;
  document.getElementById('lr-shell').hidden = false;
  currentApp.init();
  return currentApp;
}

bootApp();

// 关闭界面后启动屏上的“打开”按钮由模块级监听处理（旧 App 的监听器已随 destroy 移除）。
document.addEventListener('click', (event) => {
  const opener = event.target.closest?.('[data-action="open-app"]');
  if (opener && !document.getElementById('lr-launch')?.hidden) {
    window.LayoutRegression.open();
  }
});
