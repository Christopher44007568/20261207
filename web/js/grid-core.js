// Pure scheduling-grid geometry, filtering and scroll-anchor logic.
// No DOM globals are touched so this module is fully unit-testable in Node.
// The algorithm mirrors internal/schedule/density.go: horizontal positions
// are a pure function of real event times and the active density scale.

import { densitySpec, normalizeDensity } from './density.js';

export const FIXTURE_DAY_START_MS = Date.parse('2026-12-07T00:00:00+08:00');
export const WINDOW_START_MS = Date.parse('2026-12-07T08:00:00+08:00');
export const WINDOW_END_MS = Date.parse('2026-12-07T20:00:00+08:00');

export function toMs(value) {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  return Date.parse(String(value));
}

export function minutesFromStart(ms, windowStartMs = WINDOW_START_MS) {
  return (ms - windowStartMs) / 60000;
}

export function xAtMinutes(spec, minutes) {
  return (minutes / 60) * spec.pxPerHour;
}

export function timeAtX(spec, x, windowStartMs = WINDOW_START_MS) {
  return windowStartMs + (x / spec.pxPerHour) * 60 * 60000;
}

export function round2(value) {
  return Math.round(value * 100) / 100;
}

function formatHM(offsetMinutesFromMidnight) {
  const total = ((offsetMinutesFromMidnight % 1440) + 1440) % 1440;
  const hour = Math.floor(total / 60);
  const minute = total % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function buildTicks(spec, windowStartMs = WINDOW_START_MS, windowEndMs = WINDOW_END_MS) {
  const totalMinutes = Math.round((windowEndMs - windowStartMs) / 60000);
  const dayStartOffset = Math.round((windowStartMs - FIXTURE_DAY_START_MS) / 60000);
  const ticks = [];
  for (let offset = 0; offset <= totalMinutes; offset += spec.minorMinutes) {
    ticks.push({
      minutes: offset,
      label: formatHM(dayStartOffset + offset),
      x: round2(xAtMinutes(spec, offset)),
      major: offset % spec.majorMinutes === 0,
    });
  }
  return ticks;
}

// Filter conditions never touch times or the selected stable id.
export function filterEvents(events, filters = {}) {
  const category = filters.category || 'all';
  const resourceId = filters.resourceId || 'all';
  const status = filters.status || 'all';
  const query = String(filters.query || '').trim().toLowerCase();
  return events.filter((event) => {
    if (category !== 'all' && event.category !== category) return false;
    if (resourceId !== 'all' && event.resourceId !== resourceId) return false;
    if (status !== 'all' && event.status !== status) return false;
    if (query) {
      const haystack = `${event.id} ${event.title} ${event.resourceName} ${event.category}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

function sortEventsForLayout(events) {
  return [...events].sort((a, b) => {
    const startDiff = toMs(a.startAt) - toMs(b.startAt);
    if (startDiff !== 0) return startDiff;
    const endDiff = toMs(a.endAt) - toMs(b.endAt);
    if (endDiff !== 0) return endDiff;
    return String(a.id).localeCompare(String(b.id));
  });
}

// Groups transitively overlapping intervals. Half-open semantics: an event
// ending exactly when another starts does not overlap.
function overlapComponents(events) {
  const ordered = sortEventsForLayout(events);
  const components = [];
  let current = null;
  let componentEnd = 0;
  for (const event of ordered) {
    const start = toMs(event.startAt);
    const end = toMs(event.endAt);
    if (!current || start >= componentEnd) {
      current = { events: [] };
      components.push(current);
      componentEnd = end;
    } else if (end > componentEnd) {
      componentEnd = end;
    }
    current.events.push(event);
  }
  return components;
}

function assignLanes(component) {
  const laneEnds = [];
  const lanes = new Map();
  for (const event of sortEventsForLayout(component)) {
    const start = toMs(event.startAt);
    const end = toMs(event.endAt);
    let placed = false;
    for (let lane = 0; lane < laneEnds.length; lane += 1) {
      if (start >= laneEnds[lane]) {
        laneEnds[lane] = end;
        lanes.set(event.id, lane);
        placed = true;
        break;
      }
    }
    if (!placed) {
      laneEnds.push(end);
      lanes.set(event.id, laneEnds.length - 1);
    }
  }
  return { lanes, laneCount: laneEnds.length };
}

// layoutGrid produces positioned blocks. The returned geometry is
// deterministic: stable ids break ties and lane assignment is density
// independent, so returning to a density reproduces the same arrangement.
export function layoutGrid(events, resources, densityId, filters = {}) {
  const density = normalizeDensity(densityId);
  const spec = densitySpec(density);
  const visible = filterEvents(events, filters);
  const totalMinutes = Math.round((WINDOW_END_MS - WINDOW_START_MS) / 60000);
  const timeWidth = round2(xAtMinutes(spec, totalMinutes));
  const blocks = [];

  resources.forEach((resource, rowIndex) => {
    const rowEvents = visible.filter((event) => event.resourceId === resource.id);
    if (rowEvents.length === 0) return;
    const rowTop = spec.headerHeight + rowIndex * spec.rowHeight;
    const areaTop = rowTop + 6;
    const areaHeight = spec.rowHeight - 12;

    for (const component of overlapComponents(rowEvents)) {
      const { lanes, laneCount } = assignLanes(component.events);
      for (const event of component.events) {
        const lane = lanes.get(event.id);
        const startMs = toMs(event.startAt);
        const endMs = toMs(event.endAt);
        const startMinutes = minutesFromStart(startMs);
        const durationMinutes = (endMs - startMs) / 60000;
        const laneHeight = (areaHeight - (laneCount - 1) * spec.laneGap) / laneCount;
        blocks.push({
          eventId: event.id,
          resourceId: resource.id,
          rowIndex,
          lane,
          laneCount,
          left: round2(xAtMinutes(spec, startMinutes)),
          width: round2(xAtMinutes(spec, durationMinutes)),
          top: round2(areaTop + lane * (laneHeight + spec.laneGap)),
          height: round2(laneHeight),
          startMs,
          endMs,
        });
      }
    }
  });

  blocks.sort((a, b) => {
    if (a.rowIndex !== b.rowIndex) return a.rowIndex - b.rowIndex;
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    return a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0;
  });

  return {
    density,
    spec,
    windowStartMs: WINDOW_START_MS,
    windowEndMs: WINDOW_END_MS,
    timeWidth,
    canvasWidth: round2(spec.gutterWidth + timeWidth),
    canvasHeight: spec.headerHeight + resources.length * spec.rowHeight,
    ticks: buildTicks(spec),
    blocks,
  };
}

export function viewportTimeWidth(clientWidth, spec) {
  return Math.max(0, (clientWidth || 0) - spec.gutterWidth);
}

export function clampScrollLeft(scrollLeft, layout, clientWidth) {
  const spec = layout.spec;
  const visibleTime = viewportTimeWidth(clientWidth, spec);
  const max = Math.max(0, layout.timeWidth - visibleTime);
  return Math.min(Math.max(0, scrollLeft || 0), max);
}

export function clampScrollTop(scrollTop, layout, clientHeight) {
  const max = Math.max(0, layout.canvasHeight - (clientHeight || 0));
  return Math.min(Math.max(0, scrollTop || 0), max);
}

// AnchorBook remembers the exact scroll position per density plus the logical
// time anchor shared across densities. Returning to a previously visited
// density restores its exact pixels; first visits derive from the time anchor
// so the same instant stays at the left edge of the time viewport.
export class AnchorBook {
  constructor() {
    this.entries = new Map();
    this.anchorMs = WINDOW_START_MS;
  }

  recordScroll(densityId, spec, scroll) {
    const density = normalizeDensity(densityId);
    const scrollLeft = Math.max(0, scroll.scrollLeft || 0);
    const scrollTop = Math.max(0, scroll.scrollTop || 0);
    this.entries.set(density, { scrollLeft, scrollTop });
    this.anchorMs = timeAtX(spec, scrollLeft);
    return this.entries.get(density);
  }

  get(densityId) {
    return this.entries.get(normalizeDensity(densityId)) || null;
  }

  has(densityId) {
    return this.entries.has(normalizeDensity(densityId));
  }

  // resolveSwitch computes the scroll target for moving from fromDensity to
  // toDensity. The caller applies the returned value to the scroll container.
  resolveSwitch(fromDensity, toDensity, fromSpec, toSpec, currentScroll, viewport) {
    this.recordScroll(fromDensity, fromSpec, currentScroll);
    const target = normalizeDensity(toDensity);
    const remembered = this.get(target);
    if (remembered) {
      return { ...remembered, restored: true, anchorMs: this.anchorMs };
    }
    const scrollLeft = scrollForAnchor(toSpec, this.anchorMs, viewport.clientWidth);
    const ratio = fromSpec.rowHeight > 0 ? toSpec.rowHeight / fromSpec.rowHeight : 1;
    const scrollTop = Math.round((currentScroll.scrollTop || 0) * ratio);
    return { scrollLeft, scrollTop, restored: false, anchorMs: this.anchorMs };
  }
}

export function scrollForAnchor(spec, anchorMs, clientWidth) {
  const raw = (anchorMs - WINDOW_START_MS) / 60000 / 60 * spec.pxPerHour;
  const timeWidth = xAtMinutes(spec, (WINDOW_END_MS - WINDOW_START_MS) / 60000);
  const layoutLike = { spec, timeWidth };
  return clampScrollLeft(raw, layoutLike, clientWidth);
}

// centerScrollForEvent returns the scroll left that centers an event's time
// range in the time viewport (used by keyboard / selection reveal).
export function revealEventScroll(event, spec, clientWidth) {
  const startMs = toMs(event.startAt);
  const endMs = toMs(event.endAt);
  const centerMs = (startMs + endMs) / 2;
  const centerX = xAtMinutes(spec, minutesFromStart(centerMs));
  const visibleTime = viewportTimeWidth(clientWidth, spec);
  const timeWidth = xAtMinutes(spec, (WINDOW_END_MS - WINDOW_START_MS) / 60000);
  return clampScrollLeft(centerX - visibleTime / 2, { spec, timeWidth }, clientWidth);
}
