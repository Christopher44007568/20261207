export const PANEL_IDS = ['sources', 'outline', 'canvas', 'inspector', 'activity'];
export const PANEL_TITLES = {
  sources: '来源面板',
  outline: '大纲面板',
  canvas: '画布面板',
  inspector: '检查器',
  activity: '活动面板',
};
export const DEVICES = ['desktop', 'tablet', 'phone'];
export const TASK_MODES = ['authoring', 'review', 'debug'];
export const BREAKPOINTS = ['compact', 'medium', 'wide'];
export const MIN_PANEL_SIZE = 140;
export const DEFAULT_SIZES = {
  sources: 236,
  outline: 244,
  canvas: 620,
  inspector: 328,
  activity: 280,
};

const PRESET_SIZES = {
  balanced: DEFAULT_SIZES,
  canvas: { sources: 196, outline: 212, canvas: 760, inspector: 286, activity: 240 },
  inspect: { sources: 188, outline: 204, canvas: 520, inspector: 500, activity: 268 },
};

function assertChoice(value, choices, label) {
  if (!choices.includes(value)) {
    throw new TypeError(`${label} must be one of ${choices.join(', ')}`);
  }
}

export function profileKey(scope) {
  assertChoice(scope.device, DEVICES, 'device');
  assertChoice(scope.taskMode, TASK_MODES, 'taskMode');
  assertChoice(scope.breakpoint, BREAKPOINTS, 'breakpoint');
  return `${scope.device}/${scope.taskMode}/${scope.breakpoint}`;
}

export function cloneLayout(source) {
  return {
    ...source,
    panels: Object.fromEntries(
      PANEL_IDS.map((id) => [id, { ...(source?.panels?.[id] || {}) }]),
    ),
  };
}

export function createDefaultLayout(filter = 'all') {
  return {
    direction: 'horizontal',
    preset: 'balanced',
    activePanel: 'canvas',
    focus: 'canvas-heading',
    filter,
    panels: Object.fromEntries(
      PANEL_IDS.map((id) => [
        id,
        { id, size: DEFAULT_SIZES[id], collapsed: false, scroll: 0 },
      ]),
    ),
  };
}

export function normalizeLayout(raw, filter = 'all') {
  const fallback = createDefaultLayout(filter);
  if (!raw || typeof raw !== 'object') return fallback;
  const direction = raw.direction === 'vertical' ? 'vertical' : 'horizontal';
  const preset = PRESET_SIZES[raw.preset] ? raw.preset : 'balanced';
  const activePanel = PANEL_IDS.includes(raw.activePanel) ? raw.activePanel : 'canvas';
  const panels = {};
  for (const id of PANEL_IDS) {
    const candidate = raw.panels?.[id] || {};
    const size = Number(candidate.size);
    panels[id] = {
      id,
      size: Number.isFinite(size) ? clamp(size, MIN_PANEL_SIZE, 1600) : DEFAULT_SIZES[id],
      collapsed: Boolean(candidate.collapsed),
      scroll: Math.max(0, Number(candidate.scroll) || 0),
    };
  }
  return {
    direction,
    preset,
    activePanel,
    focus: typeof raw.focus === 'string' ? raw.focus : `${activePanel}-heading`,
    filter: typeof raw.filter === 'string' ? raw.filter : filter,
    panels,
  };
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function layoutExtent(layout) {
  const panels = PANEL_IDS.reduce((total, id) => {
    const panel = layout.panels?.[id];
    return total + (panel?.collapsed ? 52 : panel?.size || DEFAULT_SIZES[id]);
  }, 0);
  return panels + (PANEL_IDS.length - 1) * 10;
}

export function fits(layout, available, orientation = layout.direction) {
  const axis = orientation === 'vertical' ? 'height' : 'width';
  return layoutExtent(layout) <= available[axis];
}

export function resizePair(layout, firstId, secondId, delta, min = MIN_PANEL_SIZE) {
  if (!layout.panels?.[firstId] || !layout.panels?.[secondId]) {
    throw new TypeError('resizePair requires two known panels');
  }
  const next = cloneLayout(layout);
  const combined = next.panels[firstId].size + next.panels[secondId].size;
  const first = clamp(next.panels[firstId].size + delta, min, combined - min);
  next.panels[firstId].size = first;
  next.panels[secondId].size = combined - first;
  return next;
}

export function setCollapsed(layout, panelId, collapsed) {
  if (!layout.panels?.[panelId]) throw new TypeError(`unknown panel: ${panelId}`);
  const next = cloneLayout(layout);
  next.panels[panelId].collapsed = Boolean(collapsed);
  if (collapsed) {
    next.activePanel = panelId;
    next.focus = `${panelId}-heading`;
  }
  return next;
}

export function applyPreset(layout, preset) {
  if (!PRESET_SIZES[preset]) throw new TypeError(`unknown preset: ${preset}`);
  const next = cloneLayout(layout);
  next.preset = preset;
  for (const id of PANEL_IDS) {
    if (!next.panels[id].collapsed) next.panels[id].size = PRESET_SIZES[preset][id];
  }
  return next;
}

export function rememberFocus(layout, panelId, focusId) {
  if (!PANEL_IDS.includes(panelId)) throw new TypeError(`unknown panel: ${panelId}`);
  const next = cloneLayout(layout);
  next.activePanel = panelId;
  next.focus = focusId || `${panelId}-heading`;
  return next;
}

export function rememberScroll(layout, panelId, scroll) {
  if (!layout.panels?.[panelId]) throw new TypeError(`unknown panel: ${panelId}`);
  const next = cloneLayout(layout);
  next.panels[panelId].scroll = Math.max(0, Number(scroll) || 0);
  return next;
}

export function restoreScroll(layout, panelId, maxScroll = Infinity) {
  const wanted = Math.max(0, Number(layout.panels?.[panelId]?.scroll) || 0);
  return Math.min(wanted, Math.max(0, maxScroll));
}

export function headingId(panelId) {
  return `${panelId}-heading`;
}

export function focusTargetFor(layout) {
  if (!PANEL_IDS.includes(layout.activePanel)) return headingId('canvas');
  return layout.focus || headingId(layout.activePanel);
}
