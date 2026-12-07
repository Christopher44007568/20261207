// Pure virtual-scroll windowing math. DOM recycling reuses element
// instances, but every rendered cell keeps a stable row/column identity
// derived from these positions, so announcements never key off nodes.

export const DEFAULT_ROW_HEIGHT = 36;
export const DEFAULT_OVERSCAN = 2;

export function computeWindow(options) {
  const {
	totalRows,
	scrollTop,
	viewportHeight,
	rowHeight = DEFAULT_ROW_HEIGHT,
	overscan = DEFAULT_OVERSCAN,
  } = options;

  if (totalRows <= 0) {
	return { start: 0, end: 0, offsetY: 0, visibleCount: 0 };
  }
  const safeScroll = Math.max(0, scrollTop || 0);
  const firstVisible = Math.floor(safeScroll / rowHeight);
  const visibleCount = Math.ceil(viewportHeight / rowHeight);

  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(
	totalRows - 1,
	firstVisible + visibleCount + overscan - 1,
  );
  return {
	start,
	end,
	offsetY: start * rowHeight,
	visibleCount: end - start + 1,
  };
}

// rowAtPosition maps a 1-based logical row position to the visible row id
// inside a sorted window payload.
export function rowAtPosition(rows, position) {
  return rows.find((row) => row.index === position) ?? null;
}

export function cellIdentity(rowPosition, columnKey) {
  return `r${rowPosition}:c${columnKey}`;
}

// selectionBounds normalizes an arbitrary row id list into the inclusive
// span shape the summary API expects.
export function selectionBounds(rowIds) {
  if (!rowIds || rowIds.length === 0) {
	return { start: 0, end: 0 };
  }
  const sorted = [...rowIds].sort((a, b) => a - b);
  return { start: sorted[0], end: sorted[sorted.length - 1] };
}
