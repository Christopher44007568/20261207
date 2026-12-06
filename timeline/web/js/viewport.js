const MIN_SPAN_MS = 60 * 60 * 1000; // 1 小时
const MAX_SPAN_MS = 365 * 24 * 60 * 60 * 1000;

function clampSpan(span) {
  return Math.min(MAX_SPAN_MS, Math.max(MIN_SPAN_MS, span));
}

// Viewport 维护 [start, end] 时间窗口、px/ms 比例与可见事件，
// 所有缩放/拖动/筛选操作都以“保持当前时间窗口”为约束。
export class Viewport {
  constructor(scrollEl, canvasEl, initial) {
    this.scrollEl = scrollEl;
    this.canvasEl = canvasEl;
    this.defaultStart = initial.defaultStart;
    this.defaultEnd = initial.defaultEnd;
    this.start = initial.windowStart;
    this.end = initial.windowEnd;
    this.events = initial.visibleEvents ?? [];
    this.orderedIds = initial.orderedIds ?? [];
    this.revision = initial.revision;
    this.selectedId = null;
    this.pxPerMs = 0;
    this.measure();
  }

  measure() {
    this.width = this.scrollEl.clientWidth || 800;
    const span = clampSpan(this.end - this.start);
    this.pxPerMs = this.width / span;
  }

  get span() {
    return this.end - this.start;
  }

  xOf(timestamp) {
    return Math.round((timestamp - this.start) * this.pxPerMs);
  }

  // 画布内容坐标（相对窗口起点），不包含 scrollLeft。
  contentXOf(timestamp) {
    return (timestamp - this.start) * this.pxPerMs;
  }

  timeAt(clientX) {
    const rect = this.scrollEl.getBoundingClientRect();
    const x = clientX - rect.left + this.scrollEl.scrollLeft;
    return this.start + x / this.pxPerMs;
  }

  // 以光标处时间为锚点缩放：锚点对应的时间在缩放前后保持不动。
  zoomAt(factor, clientX) {
    const anchor = this.timeAt(clientX);
    const oldStart = this.start;
    const oldEnd = this.end;
    const newSpan = clampSpan((oldEnd - oldStart) * factor);
    const ratio = (anchor - oldStart) / (oldEnd - oldStart);
    this.start = Math.round(anchor - ratio * newSpan);
    this.end = this.start + newSpan;
  }

  // 拖动平移：按容器滚动量换算为窗口平移，窗口跨度保持不变。
  panByScroll(scrollLeft) {
    const deltaMs = Math.round(scrollLeft / this.pxPerMs);
    this.start += deltaMs;
    this.end += deltaMs;
  }

  // 筛选只替换事件集合，窗口参数原样保留。
  applyResponse(resp) {
    const sameWindow =
      resp.windowStart === this.start && resp.windowEnd === this.end;
    this.events = resp.visibleEvents ?? [];
    this.orderedIds = resp.orderedIds ?? [];
    this.revision = resp.revision;
    // 服务端回显默认范围时（如非法窗口），以服务端为准。
    this.start = resp.windowStart;
    this.end = resp.windowEnd;
    this.defaultStart = resp.defaultStart ?? this.defaultStart;
    this.defaultEnd = resp.defaultEnd ?? this.defaultEnd;
    return sameWindow;
  }

  // 事件更新后按稳定 ID 重新定位选中项；若已被筛选/移出视口则取消选中。
  relocateSelection() {
    if (this.selectedId && !this.orderedIds.includes(this.selectedId)) {
      this.selectedId = null;
    }
  }

  eventById(id) {
    return this.events.find((ev) => ev.id === id) ?? null;
  }

  // 键盘移动：跳过被裁剪事件，只在完整可见事件之间循环。
  moveSelection(direction) {
    const selectable = this.orderedIds
      .map((id) => this.eventById(id))
      .filter((ev) => ev && !ev.clipped);
    if (selectable.length === 0) {
      this.selectedId = null;
      return null;
    }
    const currentIndex = selectable.findIndex((ev) => ev.id === this.selectedId);
    let nextIndex;
    if (currentIndex === -1) {
      nextIndex = direction > 0 ? 0 : selectable.length - 1;
    } else {
      nextIndex =
        (currentIndex + direction + selectable.length) % selectable.length;
    }
    this.selectedId = selectable[nextIndex].id;
    return selectable[nextIndex];
  }

  // 重置视口：恢复初始时间范围与选中事件（清空选中）。
  reset() {
    this.start = this.defaultStart;
    this.end = this.defaultEnd;
    this.selectedId = null;
  }

  snapshot() {
    return { start: this.start, end: this.end, selectedId: this.selectedId };
  }

  restore(snap) {
    if (!snap) return;
    this.start = snap.start;
    this.end = snap.end;
    this.selectedId = snap.selectedId;
  }
}
