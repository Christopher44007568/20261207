const DAY_MS = 24 * 60 * 60 * 1000;

function dayStart(ts) {
  const d = new Date(ts);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

function formatDay(ts) {
  const d = new Date(ts);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

function formatDateTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

// Renderer 负责把 Viewport 状态画到 DOM 上。
export class Renderer {
  constructor(canvasEl, rulerEl, trackEl, readoutEl) {
    this.canvasEl = canvasEl;
    this.rulerEl = rulerEl;
    this.trackEl = trackEl;
    this.readoutEl = readoutEl;
  }

  render(vp, onSelect) {
    this.onSelect = onSelect;
    vp.measure();
    const span = vp.span;
    const windowPx = Math.ceil(span * vp.pxPerMs);
    // 两侧各留一屏缓冲，保证拖动到窗口边缘时仍有内容可滚动。
    this.bufferPx = vp.width;
    const widthPx = windowPx + this.bufferPx * 2;
    this.canvasEl.style.width = `${widthPx}px`;

    this.trackEl
      .querySelectorAll(".grid-line")
      .forEach((el) => el.remove());
    this.renderRuler(vp, widthPx, windowPx);
    this.renderEvents(vp);
    this.renderReadout(vp);
  }

  renderRuler(vp, widthPx, windowPx) {
    this.rulerEl.innerHTML = "";
    const firstDay = dayStart(vp.start);
    const tickStep = this.tickStep(vp.span);
    for (let t = firstDay; t <= vp.end; t += tickStep) {
      if (t < vp.start) continue;
      const x = this.bufferPx + vp.xOf(t);
      const tick = document.createElement("div");
      tick.className = "tick";
      tick.style.left = `${x}px`;
      tick.textContent = formatDay(t);
      this.rulerEl.appendChild(tick);

      const grid = document.createElement("div");
      grid.className = "grid-line";
      grid.style.left = `${x}px`;
      this.trackEl.appendChild(grid);
    }
    this.rulerEl.style.width = `${widthPx}px`;
    this.windowPx = windowPx;
  }

  tickStep(spanMs) {
    const days = spanMs / DAY_MS;
    if (days <= 2) return 6 * 60 * 60 * 1000;
    if (days <= 14) return DAY_MS;
    if (days <= 60) return 7 * DAY_MS;
    return 30 * DAY_MS;
  }

  renderEvents(vp) {
    this.trackEl.querySelectorAll(".event-bar").forEach((el) => el.remove());
    const laneHeight = 54;
    const lanes = []; // 每条轨道记录当前最后一个事件的结束时间
    vp.events.forEach((ev) => {
      let lane = lanes.findIndex((laneEnd) => ev.startAt >= laneEnd);
      if (lane === -1) {
        lane = lanes.length;
        lanes.push(ev.endAt);
      } else {
        lanes[lane] = ev.endAt;
      }
      const bar = document.createElement("div");
      bar.className = `event-bar kind-${ev.kind}`;
      if (ev.clipped) bar.classList.add("clipped");
      if (ev.id === vp.selectedId) bar.classList.add("selected");

      const left = Math.max(
        this.bufferPx,
        this.bufferPx + vp.xOf(ev.startAt)
      );
      const right = Math.min(
        this.bufferPx + this.windowPx,
        this.bufferPx + vp.xOf(ev.endAt)
      );
      bar.style.left = `${left}px`;
      bar.style.width = `${Math.max(36, right - left)}px`;
      bar.style.top = `${10 + lane * laneHeight}px`;
      bar.dataset.id = ev.id;
      bar.title = `${ev.title}（${ev.status}）${
        ev.clipped ? " · 视口裁剪: " + ev.clippedSide : ""
      }`;

      const label = document.createElement("span");
      label.textContent = ev.title;
      bar.appendChild(label);
      if (ev.clipped) {
        const tag = document.createElement("span");
        tag.className = "clip-tag";
        tag.textContent = `裁剪:${ev.clippedSide}`;
        bar.appendChild(tag);
      }
      bar.addEventListener("click", () => this.onSelect?.(ev.id));
      this.trackEl.appendChild(bar);
    });
  }

  renderReadout(vp) {
    const sel = vp.selectedId ? vp.eventById(vp.selectedId) : null;
    const parts = [
      `窗口 ${formatDateTime(vp.start)} → ${formatDateTime(vp.end)}`,
      `可见 ${vp.events.length} 项 / 有序 ID ${vp.orderedIds.length} 个`,
      `revision ${vp.revision}`,
    ];
    if (sel) {
      parts.push(
        `选中 ${sel.id} · ${sel.title}${sel.clipped ? "（被裁剪，键盘不会停留）" : ""}`
      );
    }
    this.readoutEl.textContent = parts.join("　｜　");
  }
}
