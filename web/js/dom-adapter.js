// DOM adapter for the scheduling grid. All DOM access is concentrated here;
// the stage state machine in stage.js stays DOM-free and unit-testable.
// Rendering is a pure projection of stage state: density changes only write
// presentation geometry/CSS variables; event times come from data attributes.

import { densityCssVars, densitySpec } from './density.js';
import { clampScrollLeft, clampScrollTop } from './grid-core.js';

const HISTORY_KIND_LABELS = {
  'stage-enter': '进入环节',
  'stage-close': '关闭环节',
  'stage-enter-rejected': '进入被拒',
  'stage-enter-failed': '进入失败',
  'response-archived': '响应归档',
  'source-removed': '来源移除',
  'response-rejected': '响应拒收',
  'request-failed': '请求失败',
  confirmation: '完成确认',
  'late-response-failed': '迟到请求失败',
};

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function shortTime(iso) {
  if (!iso) return '';
  return String(iso).replace('T', ' ').slice(5, 16);
}

function clockTime(iso) {
  if (!iso) return '';
  return String(iso).slice(11, 19);
}

export class GridDomAdapter {
  constructor(stage, doc = globalThis.document) {
    this.stage = stage;
    this.doc = doc;
    this.$ = (id) => doc.getElementById(id);
    this.scrollEl = this.$('gridScroll');
    this.canvas = this.$('gridCanvas');
    this.densityButtons = Array.from(doc.querySelectorAll('.density-btn[data-density]'));
    this._onScroll = () => this._handleScroll();
    this._onCanvasClick = (event) => this._handleCanvasClick(event);
    this._onCanvasKey = (event) => this._handleCanvasKey(event);
    this._onDensityClick = (event) => {
      const button = event.target.closest?.('[data-density]') || event.target;
      const density = button?.dataset?.density;
      if (density) {
        this.measure();
        this.stage.setDensity(density);
      }
    };
    this._onDismissError = () => this.stage.clearError();

    this.scrollEl?.addEventListener('scroll', this._onScroll);
    this.canvas?.addEventListener('click', this._onCanvasClick);
    this.canvas?.addEventListener('keydown', this._onCanvasKey);
    for (const button of this.densityButtons) {
      button.addEventListener('click', this._onDensityClick);
    }
    this.$('dismissErrorBtn')?.addEventListener('click', this._onDismissError);

    this.stage.setViewport({
      clientWidth: this.scrollEl?.clientWidth || 900,
      clientHeight: this.scrollEl?.clientHeight || 600,
    });
    this.unsubscribe = stage.subscribe(() => this.render());
    this.render();
  }

  destroy() {
    this.unsubscribe?.();
    this.scrollEl?.removeEventListener('scroll', this._onScroll);
    this.canvas?.removeEventListener('click', this._onCanvasClick);
    this.canvas?.removeEventListener('keydown', this._onCanvasKey);
    for (const button of this.densityButtons) {
      button.removeEventListener('click', this._onDensityClick);
    }
    this.$('dismissErrorBtn')?.removeEventListener('click', this._onDismissError);
  }

  measure() {
    this.stage.setViewport({
      clientWidth: this.scrollEl?.clientWidth || 900,
      clientHeight: this.scrollEl?.clientHeight || 600,
    });
  }

  _handleScroll() {
    if (!this.scrollEl) return;
    this.stage.recordScroll({
      scrollLeft: this.scrollEl.scrollLeft,
      scrollTop: this.scrollEl.scrollTop,
    });
  }

  _blockFromEventTarget(target) {
    if (!target) return null;
    if (typeof target.closest === 'function') return target.closest('.event-block');
    let current = target;
    while (current) {
      if (current.classList?.contains?.('event-block')) return current;
      current = current.parentNode;
    }
    return null;
  }

  _handleCanvasClick(event) {
    const block = this._blockFromEventTarget(event.target);
    if (block?.dataset?.eventId) this.stage.select(block.dataset.eventId);
  }

  _handleCanvasKey(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const block = this._blockFromEventTarget(event.target);
    if (block?.dataset?.eventId) {
      event.preventDefault?.();
      this.stage.select(block.dataset.eventId);
    }
  }

  render() {
    this._renderDensityButtons();
    this._renderGrid();
    this._renderStageStatus();
    this._renderDetail();
    this._renderHistory();
    this._renderNotice();
    this._renderError();
    this._applyScrollRequest();
  }

  _renderDensityButtons() {
    for (const button of this.densityButtons) {
      const active = button.dataset.density === this.stage.density;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (this.canvas) {
      this.canvas.dataset.density = this.stage.density;
      this.canvas.classList.toggle('density-compact', this.stage.density === 'compact');
      this.canvas.classList.toggle('density-standard', this.stage.density === 'standard');
      this.canvas.classList.toggle('density-loose', this.stage.density === 'loose');
      const vars = densityCssVars(densitySpec(this.stage.density));
      for (const [name, value] of Object.entries(vars)) this.canvas.style[name] = value;
    }
  }

  _applyScrollRequest() {
    const request = this.stage.scrollRequest;
    if (!request || !this.scrollEl || !this.stage.layout) return;
    const layout = this.stage.layout;
    const left = clampScrollLeft(request.scrollLeft, layout, this.scrollEl.clientWidth);
    const top = clampScrollTop(request.scrollTop, layout, this.scrollEl.clientHeight);
    if (typeof this.scrollEl.scrollTo === 'function') {
      this.scrollEl.scrollTo({ left, top });
    } else {
      this.scrollEl.scrollLeft = left;
      this.scrollEl.scrollTop = top;
    }
    this.stage.scrollRequest = null;
  }

  _renderGrid() {
    const canvas = this.canvas;
    if (!canvas) return;
    const layout = this.stage.layout;
    const spec = layout.spec;
    canvas.style.width = `${layout.canvasWidth}px`;
    canvas.style.height = `${layout.canvasHeight}px`;
    canvas.textContent = '';

    canvas.appendChild(this._buildTimeHeader(layout));
    canvas.appendChild(this._buildGridLines(layout));

    const resources = this.stage.resources.length
      ? this.stage.resources
      : Array.from({ length: Math.max(1, ...layout.blocks.map((b) => b.rowIndex + 1)) }, (_, i) => ({ id: `row-${i}`, name: `资源 ${i + 1}` }));

    resources.forEach((resource, rowIndex) => {
      const row = el(this.doc, 'div', 'grid-row');
      row.style.height = `${spec.rowHeight}px`;
      const label = el(this.doc, 'div', 'row-label', resource.name);
      label.style.width = `${spec.gutterWidth}px`;
      label.dataset.resourceId = resource.id;
      row.appendChild(label);

      const track = el(this.doc, 'div', 'row-track');
      track.style.width = `${layout.timeWidth}px`;
      for (const block of layout.blocks.filter((b) => b.rowIndex === rowIndex)) {
        track.appendChild(this._buildBlock(block, layout));
      }
      row.appendChild(track);
      canvas.appendChild(row);
    });

    const status = this.$('gridStatus');
    if (status) {
      status.textContent = this.stage.loading
        ? '正在加载固定字段…'
        : `${layout.blocks.length} 个事件块 · ${this.stage.density === 'compact' ? '紧凑' : this.stage.density === 'loose' ? '宽松' : '标准'}档`;
    }
  }

  _buildTimeHeader(layout) {
    const spec = layout.spec;
    const header = el(this.doc, 'div', 'time-header');
    header.style.height = `${spec.headerHeight}px`;
    const corner = el(this.doc, 'div', 'grid-corner', '资源 / 时间');
    corner.style.width = `${spec.gutterWidth}px`;
    header.appendChild(corner);
    const ticks = el(this.doc, 'div', 'time-ticks');
    ticks.style.width = `${layout.timeWidth}px`;
    for (const tick of layout.ticks) {
      const node = el(this.doc, 'div', `tick${tick.major ? ' major' : ' minor'}`);
      node.style.left = `${tick.x}px`;
      node.textContent = tick.label;
      node.dataset.minutes = String(tick.minutes);
      ticks.appendChild(node);
    }
    header.appendChild(ticks);
    return header;
  }

  _buildGridLines(layout) {
    const spec = layout.spec;
    const layer = el(this.doc, 'div', 'grid-lines');
    layer.style.left = `${spec.gutterWidth}px`;
    layer.style.width = `${layout.timeWidth}px`;
    layer.style.top = `${spec.headerHeight}px`;
    layer.style.height = `${layout.canvasHeight - spec.headerHeight}px`;
    for (const tick of layout.ticks.filter((t) => t.major)) {
      const line = el(this.doc, 'div', 'vline');
      line.style.left = `${tick.x}px`;
      layer.appendChild(line);
    }
    return layer;
  }

  _buildBlock(block, layout) {
    const event = this.stage.events.find((e) => e.id === block.eventId) || {};
    const spec = layout.spec;
    const node = el(this.doc, 'div', 'event-block');
    node.setAttribute('role', 'button');
    node.tabIndex = 0;
    node.dataset.eventId = block.eventId;
    node.dataset.startMs = String(block.startMs);
    node.dataset.endMs = String(block.endMs);
    if (event.category) node.dataset.category = event.category;
    if (event.status) node.dataset.status = event.status;
    node.classList.add(`cat-${event.category || 'unknown'}`);
    if (this.stage.selectedId === block.eventId) node.classList.add('selected');
    node.style.left = `${block.left}px`;
    node.style.width = `${Math.max(block.width, 18)}px`;
    node.style.top = `${block.top - (spec.headerHeight + block.rowIndex * spec.rowHeight)}px`;
    node.style.height = `${block.height}px`;
    node.style.fontSize = `${spec.blockFontSize}px`;
    node.style.padding = `${spec.blockPadding}px`;
    node.title = `${event.title || block.eventId}（${shortTime(event.startAt)}–${shortTime(event.endAt)}）`;

    const title = el(this.doc, 'span', 'block-title', event.title || block.eventId);
    node.appendChild(title);
    if (spec.showSubtitle) {
      const subtitle = el(this.doc, 'span', 'block-subtitle', `${shortTime(event.startAt)}–${shortTime(event.endAt)} · 车道 ${block.lane + 1}/${block.laneCount}`);
      node.appendChild(subtitle);
    }
    return node;
  }

  _renderStageStatus() {
    const desc = this.stage.descriptor;
    const sourceValue = this.$('stageSourceValue');
    const versionValue = this.$('stageVersionValue');
    const nodeValue = this.$('stageFailureNodeValue');
    if (sourceValue) sourceValue.textContent = desc?.source ? (desc.source.label || desc.source.id || desc.source.uri) : '—';
    if (versionValue) versionValue.textContent = desc?.version || '—';
    if (nodeValue) nodeValue.textContent = desc?.failureNode || '—';

    const badge = this.$('stageStateBadge');
    if (badge) {
      badge.textContent = this.stage.open ? (this.stage.sourceRemoved ? '来源已移除 · 历史快照' : '环节进行中') : '环节已关闭';
      badge.classList.toggle('is-closed', !this.stage.open);
      badge.classList.toggle('is-removed', this.stage.sourceRemoved);
    }
    const banner = this.$('sourceBanner');
    if (banner) banner.hidden = !this.stage.sourceRemoved;
  }

  _renderDetail() {
    const panel = this.$('eventDetail');
    if (!panel) return;
    panel.textContent = '';
    const event = this.stage.selectedEvent();
    if (!event) {
      panel.appendChild(el(this.doc, 'p', 'detail-empty', '点击网格中的事件块查看详情；切换密度或筛选不会清除当前选中。'));
      return;
    }
    const heading = el(this.doc, 'h3', 'detail-title', event.title);
    panel.appendChild(heading);
    const idLine = el(this.doc, 'p', 'detail-id', `稳定标识 ${event.id}`);
    panel.appendChild(idLine);
    const rows = [
      ['资源', event.resourceName],
      ['分类', event.category],
      ['状态', event.status],
      ['真实起止', `${event.startAt.replace('T', ' ').slice(0, 16)} → ${event.endAt.replace('T', ' ').slice(5, 16)}`],
      ['优先级', event.priority],
    ];
    for (const [label, value] of rows) {
      const row = el(this.doc, 'div', 'detail-row');
      row.appendChild(el(this.doc, 'span', 'detail-label', label));
      row.appendChild(el(this.doc, 'span', 'detail-value', String(value ?? '—')));
      panel.appendChild(row);
    }
    if (!this.stage.selectedVisible()) {
      panel.appendChild(el(this.doc, 'p', 'selection-hidden-hint', '该选中事件被当前筛选隐藏，但选中状态保留；重置筛选后可在网格中重新定位。'));
    }
    if (this.stage.confirmation?.selectedId === event.id) {
      panel.appendChild(el(this.doc, 'p', 'detail-confirmed', `已确认 ${this.stage.confirmation.id}`));
    }
  }

  _renderHistory() {
    const list = this.$('historyList');
    if (!list) return;
    list.textContent = '';
    const items = this.stage.history.list();
    if (items.length === 0) {
      list.appendChild(el(this.doc, 'li', 'history-empty', '暂无历史记录：移除来源对象或拒收迟到响应后，旧响应会归档到这里。'));
      return;
    }
    for (const item of items) {
      const li = el(this.doc, 'li', `history-item history-${item.kind}`);
      li.dataset.kind = item.kind;
      const head = el(this.doc, 'div', 'history-head');
      head.appendChild(el(this.doc, 'span', `history-badge badge-${item.kind}`, HISTORY_KIND_LABELS[item.kind] || item.kind));
      head.appendChild(el(this.doc, 'span', 'history-time', clockTime(item.at)));
      li.appendChild(head);
      if (item.detail) li.appendChild(el(this.doc, 'p', 'history-detail', item.detail));
      const meta = [item.reason, item.version, item.failureNode].filter(Boolean).join(' · ');
      if (meta) li.appendChild(el(this.doc, 'p', 'history-meta', meta));
      if (item.eventCount) li.appendChild(el(this.doc, 'p', 'history-count', `响应字段集合 · ${item.eventCount} 个事件`));
      list.appendChild(li);
    }
  }

  _renderNotice() {
    const bar = this.$('noticeBar');
    if (!bar) return;
    const notice = this.stage.notice;
    bar.hidden = !notice;
    if (notice) {
      bar.textContent = notice.text;
      bar.className = `notice notice-${notice.kind || 'info'}`;
    }
  }

  _renderError() {
    const panel = this.$('errorPanel');
    if (!panel) return;
    const error = this.stage.error;
    panel.hidden = !error;
    if (error) {
      const message = this.$('errorMessage');
      const node = this.$('errorNode');
      if (message) message.textContent = error.message;
      if (node) node.textContent = error.failureNode || error.atStep || '—';
    }
  }
}
