import assert from "node:assert/strict";
import { test } from "node:test";
import { Viewport } from "../js/viewport.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

function makeViewport(events) {
  const start = Date.UTC(2026, 0, 1);
  const end = start + 32 * DAY;
  const scrollEl = {
    clientWidth: 1000,
    scrollLeft: 0,
    getBoundingClientRect: () => ({ left: 0, width: 1000 }),
  };
  const canvasEl = {};
  const vp = new Viewport(scrollEl, canvasEl, {
    windowStart: start,
    windowEnd: end,
    defaultStart: start,
    defaultEnd: end,
    visibleEvents: events,
    orderedIds: events.map((e) => e.id),
    revision: 1,
  });
  return { vp, scrollEl, start, end };
}

function ev(id, startOffsetHours, durHours, clipped = false, side = "") {
  const base = Date.UTC(2026, 0, 1);
  return {
    id,
    startAt: base + startOffsetHours * HOUR,
    endAt: base + (startOffsetHours + durHours) * HOUR,
    clipped,
    clippedSide: side,
  };
}

test("缩放以光标时间为锚点：锚点时间在缩放前后保持不动", () => {
  const { vp, scrollEl } = makeViewport([]);
  const clientX = 250; // 相对容器左侧 1/4 处，scrollLeft=0
  const anchorBefore = vp.timeAt(clientX);
  const spanBefore = vp.span;

  vp.zoomAt(0.5, clientX); // 放大一倍

  const spanAfter = vp.span;
  assert.equal(Math.round(spanAfter), Math.round(spanBefore * 0.5));
  // 重渲染并把锚点重新放到同一屏幕位置后，时间必须一致。
  vp.measure();
  scrollEl.scrollLeft = vp.xOf(anchorBefore) - clientX;
  const anchorAfter = vp.timeAt(clientX);
  assert.equal(Math.round(anchorAfter), Math.round(anchorBefore));
});

test("筛选只替换事件集合，窗口时间范围保持不变", () => {
  const { vp, start, end } = makeViewport([ev("a", 1, 2), ev("b", 5, 2)]);
  const filtered = {
    windowStart: start,
    windowEnd: end,
    defaultStart: start,
    defaultEnd: end,
    visibleEvents: [ev("a", 1, 2)],
    orderedIds: ["a"],
    revision: 2,
  };
  const sameWindow = vp.applyResponse(filtered);
  assert.equal(sameWindow, true);
  assert.equal(vp.start, start);
  assert.equal(vp.end, end);
  assert.deepEqual(vp.orderedIds, ["a"]);
});

test("键盘移动跳过被裁剪事件，只在完整可见事件间循环", () => {
  const events = [
    ev("full-1", 1, 2),
    ev("clip-1", 2, 48, true, "right"),
    ev("full-2", 10, 2),
    ev("clip-2", 12, 48, true, "left"),
  ];
  const { vp } = makeViewport(events);

  let next = vp.moveSelection(1);
  assert.equal(next.id, "full-1");
  next = vp.moveSelection(1);
  assert.equal(next.id, "full-2", "必须跳过 clip-1");
  next = vp.moveSelection(1);
  assert.equal(next.id, "full-1", "循环回首项，跳过 clip-2");
  next = vp.moveSelection(-1);
  assert.equal(next.id, "full-2", "反向同样跳过裁剪项");
});

test("事件更新后按稳定 ID 重新定位，消失则清空选中", () => {
  const { vp } = makeViewport([ev("keep", 1, 2), ev("gone", 5, 2)]);
  vp.selectedId = "gone";
  vp.applyResponse({
    windowStart: vp.start,
    windowEnd: vp.end,
    defaultStart: vp.defaultStart,
    defaultEnd: vp.defaultEnd,
    visibleEvents: [ev("keep", 1, 2)],
    orderedIds: ["keep"],
    revision: 3,
  });
  vp.relocateSelection();
  assert.equal(vp.selectedId, null);

  vp.selectedId = "keep";
  vp.relocateSelection();
  assert.equal(vp.selectedId, "keep", "稳定 ID 仍在时选中保留");
});

test("重置视口恢复初始范围并清空选中事件", () => {
  const { vp, start, end } = makeViewport([ev("a", 1, 2)]);
  vp.zoomAt(0.5, 500);
  vp.selectedId = "a";
  assert.notEqual(vp.start, start);
  vp.reset();
  assert.equal(vp.start, start);
  assert.equal(vp.end, end);
  assert.equal(vp.selectedId, null);
});

test("详情往返快照可恢复到同一时间点与选中项", () => {
  const { vp } = makeViewport([ev("a", 1, 2)]);
  vp.zoomAt(0.7, 300);
  vp.selectedId = "a";
  const snap = vp.snapshot();

  // 模拟详情期间其它操作改动了视口对象状态。
  vp.reset();
  assert.equal(vp.selectedId, null);

  vp.restore(snap);
  assert.equal(vp.start, snap.start);
  assert.equal(vp.end, snap.end);
  assert.equal(vp.selectedId, "a");
});

test("拖动平移保持窗口跨度不变", () => {
  const { vp } = makeViewport([]);
  const spanBefore = vp.span;
  vp.panByScroll(250); // 容器向右滚动 250px
  assert.equal(vp.span, spanBefore);
  assert.ok(vp.start > Date.UTC(2026, 0, 1));
});
