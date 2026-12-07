// Density presets for the multi-density scheduling grid.
//
// A density only tunes presentation: row height, the time scale (pixels per
// hour and tick intervals) and event-block density (padding / font / lanes).
// Event start/end instants are never changed here; grid-core maps real times
// through the active scale. The values mirror internal/schedule/density.go so
// the Go proxy layout and the browser layout agree.

export const DENSITY_IDS = ['compact', 'standard', 'loose'];

export const DENSITIES = Object.freeze({
  compact: Object.freeze({
    id: 'compact',
    label: '紧凑',
    hint: '行高 44 · 2 小时刻度 · 高密度块',
    rowHeight: 44,
    headerHeight: 40,
    gutterWidth: 128,
    pxPerHour: 46,
    majorMinutes: 120,
    minorMinutes: 60,
    blockPadding: 2,
    blockFontSize: 11,
    laneGap: 2,
    showSubtitle: false,
    compactLabels: true,
  }),
  standard: Object.freeze({
    id: 'standard',
    label: '标准',
    hint: '行高 72 · 1 小时主刻度 · 常规块',
    rowHeight: 72,
    headerHeight: 44,
    gutterWidth: 140,
    pxPerHour: 76,
    majorMinutes: 60,
    minorMinutes: 30,
    blockPadding: 4,
    blockFontSize: 12,
    laneGap: 3,
    showSubtitle: true,
    compactLabels: false,
  }),
  loose: Object.freeze({
    id: 'loose',
    label: '宽松',
    hint: '行高 104 · 30 分钟刻度 · 宽松块',
    rowHeight: 104,
    headerHeight: 52,
    gutterWidth: 156,
    pxPerHour: 118,
    majorMinutes: 30,
    minorMinutes: 15,
    blockPadding: 6,
    blockFontSize: 13,
    laneGap: 4,
    showSubtitle: true,
    compactLabels: false,
  }),
});

export function normalizeDensity(value) {
  return Object.prototype.hasOwnProperty.call(DENSITIES, value) ? value : 'standard';
}

export function densitySpec(value) {
  return DENSITIES[normalizeDensity(value)];
}

// CSS custom properties consumed by styles.css for row/header/block density.
export function densityCssVars(spec) {
  return {
    '--row-height': `${spec.rowHeight}px`,
    '--header-height': `${spec.headerHeight}px`,
    '--gutter-width': `${spec.gutterWidth}px`,
    '--block-padding': `${spec.blockPadding}px`,
    '--block-font-size': `${spec.blockFontSize}px`,
    '--lane-gap': `${spec.laneGap}px`,
  };
}
