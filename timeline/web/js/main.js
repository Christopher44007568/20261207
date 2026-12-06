import * as api from "./api.js";
import { Viewport } from "./viewport.js";
import { Renderer } from "./render.js";
import { DetailPanel } from "./detail.js";

const $ = (id) => document.getElementById(id);

const els = {
  scroll: $("timeline-scroll"),
  canvas: $("timeline-canvas"),
  ruler: $("ruler"),
  track: $("track"),
  readout: $("selection-readout"),
  kind: $("filter-kind"),
  status: $("filter-status"),
  owner: $("filter-owner"),
  filterState: $("filter-state"),
  panel: $("detail-panel"),
  back: $("detail-back"),
  title: $("detail-title"),
  body: $("detail-body"),
  statusSelect: $("detail-status"),
  save: $("detail-save"),
  confirm: $("detail-confirm"),
  state: $("detail-session-state"),
};

const filters = { kinds: [], statuses: [], owner: "" };
let vp;
let renderer;
let detail;
let refetchTimer = null;
let refreshTimer = null;

function currentQuery() {
  return {
    windowStart: vp.start,
    windowEnd: vp.end,
    kinds: filters.kinds,
    statuses: filters.statuses,
    owner: filters.owner,
  };
}

async function loadViewport(preserveScroll = true) {
  const previousScroll = preserveScroll ? els.scroll.scrollLeft : 0;
  const resp = await api.getViewport(currentQuery());
  vp.applyResponse(resp);
  vp.relocateSelection();
  renderer.render(vp, openDetail);
  els.scroll.scrollLeft = preserveScroll
    ? previousScroll
    : renderer.bufferPx;
}

function scheduleRefetch() {
  clearTimeout(refetchTimer);
  refetchTimer = setTimeout(() => loadViewport(true), 180);
}

function fillSelect(selectEl, values, withAll) {
  selectEl.innerHTML = "";
  if (withAll) {
    const all = document.createElement("option");
    all.value = "";
    all.textContent = "全部";
    selectEl.appendChild(all);
  }
  for (const v of values) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = v;
    selectEl.appendChild(opt);
  }
}

function readFilters() {
  filters.kinds = els.kind.value ? [els.kind.value] : [];
  filters.statuses = els.status.value ? [els.status.value] : [];
  filters.owner = els.owner.value;
  const active = [
    filters.kinds.join(","),
    filters.statuses.join(","),
    filters.owner,
  ]
    .filter(Boolean)
    .join(" / ");
  els.filterState.textContent = active ? `筛选中：${active}（时间窗口不变）` : "";
}

function bindZoomAndPan() {
  els.scroll.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = els.scroll.getBoundingClientRect();
      const anchorOffset = e.clientX - rect.left;
      const anchorTime = vp.timeAt(e.clientX);
      const factor = e.deltaY < 0 ? 0.7 : 1 / 0.7;
      vp.zoomAt(factor, e.clientX);
      renderer.render(vp, openDetail);
      els.scroll.scrollLeft =
        renderer.bufferPx + vp.xOf(anchorTime) - anchorOffset;
      scheduleRefetch();
    },
    { passive: false }
  );

  // 拖动：期间依赖容器原生滚动保持流畅，松手时把滚动量换算成新的
  // 时间窗口并重渲染，保证窗口跨度不变、内容与时间点对齐。
  let pressX = 0;
  let pressScrollLeft = 0;
  let moved = 0;
  let suppressClick = false;

  els.scroll.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    pressX = e.clientX;
    pressScrollLeft = els.scroll.scrollLeft;
    moved = 0;
    els.scroll.classList.add("dragging");
  });

  els.scroll.addEventListener("mousemove", (e) => {
    if (e.buttons !== 1) return;
    moved = Math.max(moved, Math.abs(e.clientX - pressX));
    const dx = e.clientX - pressX;
    els.scroll.scrollLeft = pressScrollLeft - dx;
    suppressClick = moved > 4;
  });

  window.addEventListener("mouseup", async () => {
    if (!els.scroll.classList.contains("dragging")) return;
    els.scroll.classList.remove("dragging");
    if (moved <= 4) {
      suppressClick = false;
      return; // 视为点击，交给事件条处理
    }
    vp.panByScroll(els.scroll.scrollLeft - pressScrollLeft);
    await loadViewport(false);
    els.scroll.scrollLeft = renderer.bufferPx;
    setTimeout(() => {
      suppressClick = false;
    }, 0);
  });

  els.scroll.addEventListener(
    "click",
    (e) => {
      if (suppressClick) {
        e.stopPropagation();
        e.preventDefault();
        suppressClick = false;
      }
    },
    true
  );
}

function bindKeyboard() {
  els.scroll.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = vp.moveSelection(e.key === "ArrowRight" ? 1 : -1);
    renderer.render(vp, openDetail);
    if (next) {
      const bar = els.track.querySelector(`[data-id="${next.id}"]`);
      if (bar) {
        const barCenter = bar.offsetLeft + bar.offsetWidth / 2;
        els.scroll.scrollTo({
          left: barCenter - els.scroll.clientWidth / 2,
          behavior: "smooth",
        });
      }
    }
  });
}

function bindFilters() {
  $("apply-filter").addEventListener("click", async () => {
    readFilters();
    await loadViewport(true); // 筛选只换事件集合，窗口原样保留
  });
  $("clear-filter").addEventListener("click", async () => {
    els.kind.value = "";
    els.status.value = "";
    els.owner.value = "";
    readFilters();
    await loadViewport(true);
  });
}

function bindReset() {
  $("reset-view").addEventListener("click", async () => {
    vp.reset(); // 恢复初始时间范围并清空选中事件
    await loadViewport(false);
    els.scroll.scrollLeft = renderer.bufferPx;
  });
  $("zoom-in").addEventListener("click", () => zoomButton(0.7));
  $("zoom-out").addEventListener("click", () => zoomButton(1 / 0.7));
}

function zoomButton(factor) {
  const rect = els.scroll.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const anchorOffset = rect.width / 2;
  const anchorTime = vp.timeAt(centerX);
  vp.zoomAt(factor, centerX);
  renderer.render(vp, openDetail);
  els.scroll.scrollLeft =
    renderer.bufferPx + vp.xOf(anchorTime) - anchorOffset;
  scheduleRefetch();
}

// 详情往返：进入前快照时间点与选中项，返回后恢复到同一时间点。
let viewSnapshot = null;

async function openDetail(id) {
  if (detail.open) return;
  viewSnapshot = vp.snapshot();
  vp.selectedId = id;
  renderer.render(vp, openDetail);
  await detail.show(id, currentQuery());
}

async function onDetailClose() {
  const restoreScroll = els.scroll.scrollLeft;
  vp.restore(viewSnapshot);
  viewSnapshot = null;
  await loadViewport(true); // 数据可能已写回：按稳定 ID 重新定位
  els.scroll.scrollLeft = restoreScroll;
}

function bindAutoRefresh() {
  refreshTimer = setInterval(() => {
    if (detail.open) return;
    loadViewport(true);
  }, 15000);
}

async function init() {
  const facets = await api.getFacets();
  fillSelect(els.kind, facets.kinds, true);
  fillSelect(els.status, facets.statuses, true);
  fillSelect(els.owner, facets.owners, true);

  const initial = await api.getViewport({
    windowStart: 0,
    windowEnd: 0,
  });
  vp = new Viewport(els.scroll, els.canvas, initial);
  renderer = new Renderer(els.canvas, els.ruler, els.track, els.readout);
  renderer.render(vp, openDetail);
  els.scroll.scrollLeft = renderer.bufferPx;

  detail = new DetailPanel(els);
  detail.onClose = onDetailClose;

  bindZoomAndPan();
  bindKeyboard();
  bindFilters();
  bindReset();
  bindAutoRefresh();

  window.addEventListener("resize", () => {
    renderer.render(vp, openDetail);
  });
}

init().catch((err) => {
  els.readout.textContent = `初始化失败：${err.message}`;
});
