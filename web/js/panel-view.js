import { PANEL_IDS, PANEL_TITLES, headingId } from './layout-core.js';

const PANEL_INFO = {
  sources: { code: 'SRC', kicker: 'REFERENCES', badge: '4' },
  outline: { code: 'OUT', kicker: 'DOCUMENT MAP', badge: '7' },
  canvas: { code: 'CVS', kicker: 'WORKING SURFACE', badge: '1' },
  inspector: { code: 'INS', kicker: 'PROPERTIES', badge: '3' },
  activity: { code: 'ACT', kicker: 'LIVE FEED', badge: '5' },
};

export function escapeHTML(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function panelContent(panelId) {
  if (panelId === 'sources') {
    return `
      <p class="panel-kicker">${PANEL_INFO.sources.kicker}</p>
      <div class="panel-items" data-items-for="sources"></div>
      <div class="outline-row"><span class="caret">＋</span><strong>添加参考来源</strong><span>⌘K</span></div>
      <div class="outline-row"><span class="caret">◌</span>本地文件<span>3</span></div>
      <div class="outline-row"><span class="caret">◌</span>团队模板<span>1</span></div>`;
  }
  if (panelId === 'outline') {
    return `
      <p class="panel-kicker">${PANEL_INFO.outline.kicker}</p>
      <div class="outline-row"><span class="caret">⌄</span><strong>工作区方案</strong><span>12</span></div>
      <div class="outline-row"><span class="caret">·</span>断点与尺寸记忆<span>3</span></div>
      <div class="outline-row"><span class="caret">·</span>滚动与焦点恢复<span>2</span></div>
      <div class="outline-row"><span class="caret">·</span>并发写入保护<span>1</span></div>
      <div class="outline-row"><span class="caret">⌄</span><strong>多面板环节</strong><span>4</span></div>
      <div class="panel-items" data-items-for="outline"></div>`;
  }
  if (panelId === 'canvas') {
    return `
      <p class="panel-kicker">${PANEL_INFO.canvas.kicker}</p>
      <div class="panel-items" data-items-for="canvas"></div>
      <textarea class="canvas-note" id="canvas-note" aria-labelledby="canvas-heading">多面板工作区草稿

• 每个设备 / 任务模式 / 断点使用独立配置键。
• 折叠面板时保留原尺寸与滚动位置，焦点回到标题。
• 宽度不足时由工作区整体滚动，不覆盖相邻面板。
• 旧尝试的迟到数据只进入拒收审计。</textarea>
      <div class="canvas-meta"><span>Local draft · auto-saved</span><span id="char-count">128 chars</span></div>`;
  }
  if (panelId === 'inspector') {
    return `
      <p class="panel-kicker">${PANEL_INFO.inspector.kicker}</p>
      <div class="field"><label for="gap-input">面板间距</label><input id="gap-input" value="10 px" readonly></div>
      <div class="field"><label for="fit-input">容纳策略</label><input id="fit-input" value="整体滚动" readonly></div>
      <div class="field"><label for="focus-input">焦点目标</label><input id="focus-input" value="当前面板标题" readonly></div>
      <p class="panel-kicker">FILTERED NOTES</p>
      <div class="panel-items" data-items-for="inspector"></div>`;
  }
  return `
    <p class="panel-kicker">${PANEL_INFO.activity.kicker}</p>
    <div class="panel-items" data-items-for="activity"></div>
    <div class="log-entry alert"><time>09:25</time><br>拒绝旧 attempt 的迟到数据</div>
    <div class="log-entry compact"><time>09:21</time><br>布局 revision 3 已写入</div>
    <div class="log-entry"><time>09:18</time><br>滚动位置恢复到画布面板</div>`;
}

function panelMarkup(panelId) {
  const info = PANEL_INFO[panelId];
  return `
    <section class="panel" data-panel-id="${panelId}" aria-labelledby="${headingId(panelId)}">
      <header class="panel-header">
        <button class="collapse-button" type="button" data-action="collapse"
          data-panel="${panelId}" aria-controls="${panelId}-body"
          aria-expanded="true" aria-label="折叠${PANEL_TITLES[panelId]}">▾</button>
        <h2 class="panel-heading" id="${headingId(panelId)}" tabindex="-1">${PANEL_TITLES[panelId]}</h2>
        <span class="panel-badge">${info.badge}</span>
        <span class="panel-meta">${info.code}</span>
      </header>
      <div class="panel-body" id="${panelId}-body">
        <div class="panel-scroll" id="${panelId}-scroll" tabindex="-1" aria-label="${PANEL_TITLES[panelId]}内容">
          ${panelContent(panelId)}
        </div>
      </div>
    </section>`;
}

function resizerMarkup(first, second, direction) {
  const orientation = direction === 'vertical' ? 'horizontal' : 'vertical';
  return `
    <button class="resizer" type="button" role="separator"
      aria-orientation="${orientation}" aria-label="调整${PANEL_TITLES[first]}与${PANEL_TITLES[second]}"
      tabindex="0" data-before="${first}" data-after="${second}"></button>`;
}

export function buildPanels(container, direction = 'horizontal') {
  container.dataset.direction = direction;
  container.innerHTML = PANEL_IDS.map((id, index) => {
    const panel = panelMarkup(id);
    if (index === PANEL_IDS.length - 1) return panel;
    return panel + resizerMarkup(id, PANEL_IDS[index + 1], direction);
  }).join('');
}

export function updatePanelLayout(container, layout) {
  container.dataset.direction = layout.direction;
  for (const id of PANEL_IDS) {
    const panel = container.querySelector(`[data-panel-id="${id}"]`);
    if (!panel) continue;
    const state = layout.panels[id];
    panel.style.setProperty('--panel-size', `${state.size}px`);
    panel.classList.toggle('collapsed', state.collapsed);
    panel.classList.toggle('active', layout.activePanel === id);
    const collapse = panel.querySelector('[data-action="collapse"]');
    collapse.setAttribute('aria-expanded', String(!state.collapsed));
    collapse.setAttribute('aria-label', `${state.collapsed ? '展开' : '折叠'}${PANEL_TITLES[id]}`);
    collapse.textContent = state.collapsed ? '▸' : '▾';
    panel.querySelector('.panel-meta').textContent = `${state.size}px`;
    panel.querySelector('.panel-body').setAttribute('aria-hidden', String(state.collapsed));
  }
  for (const resizer of container.querySelectorAll('.resizer')) {
    resizer.setAttribute('aria-orientation', layout.direction === 'vertical' ? 'horizontal' : 'vertical');
  }
}

export function updateDirectionChrome(container, layout) {
  container.dataset.direction = layout.direction;
}

function itemMarkup(item) {
  return `
    <button class="list-item" type="button" id="${escapeHTML(item.id)}" data-status="${escapeHTML(item.status)}">
      <span class="dot" aria-hidden="true"></span>
      <div><b>${escapeHTML(item.title)}</b><small>${escapeHTML(item.status)} · ${escapeHTML(item.updated)}</small></div>
    </button>`;
}

export function updatePanelItems(container, items) {
  for (const target of container.querySelectorAll('.panel-items')) {
    const panelId = target.dataset.itemsFor;
    const matching = items.filter((item) => item.panel === panelId);
    target.innerHTML = matching.length
      ? matching.map(itemMarkup).join('')
      : '<div class="empty-state">当前过滤下没有匹配项</div>';
  }
}

export function restorePanelScroll(container, layout) {
  for (const id of PANEL_IDS) {
    const scroll = container.querySelector(`#${id}-scroll`);
    if (!scroll) continue;
    const value = layout.panels[id].scroll;
    scroll.scrollTop = Math.min(value, Math.max(0, scroll.scrollHeight - scroll.clientHeight));
  }
}

export function readPanelScroll(container, layout) {
  const next = { ...layout, panels: { ...layout.panels } };
  for (const id of PANEL_IDS) {
    const scroll = container.querySelector(`#${id}-scroll`);
    next.panels[id] = { ...layout.panels[id], scroll: scroll?.scrollTop || 0 };
  }
  return next;
}

export function focusPanelHeading(container, panelId) {
  container.querySelector(`#${headingId(panelId)}`)?.focus();
}

export function panelIdForNode(node, container) {
  if (!node || !container.contains(node)) return null;
  return node.closest?.('[data-panel-id]')?.dataset.panelId || null;
}
