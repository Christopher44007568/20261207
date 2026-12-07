/*
 * VirtualTable: a fixed-height virtualized grid that mounts only the rows in
 * the visible window plus a small overscan. It owns scroll window math,
 * row rendering, click/keyboard selection and anchor/keyboard restoration.
 */
(function (root) {
  "use strict";

  const Core = root.GuardCore;

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function sparkline(index) {
    const points = [];
    for (let x = 0; x < 24; x += 1) {
      const y = 14 - ((index * (x + 3) + x * 17) % 22);
      points.push(`${x * 4},${y}`);
    }
    return `<svg class="spark" width="96" height="20" viewBox="0 0 96 20" aria-hidden="true">` +
      `<polyline points="${points.join(" ")}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
  }

  class VirtualTable {
    constructor(options) {
      this.scrollEl = options.scrollEl;
      this.spacerEl = options.spacerEl;
      this.windowEl = options.windowEl;
      this.rows = options.rows || [];
      this.rowHeight = options.rowHeight || 34;
      this.overscan = options.overscan == null ? 6 : options.overscan;
      this.onScroll = options.onScroll || function () {};
      this.onSelectionChange = options.onSelectionChange || function () {};
      this.onFocusChange = options.onFocusChange || function () {};

      this.selected = new Set(options.initialSelection || []);
      this.focusedRow = options.initialFocus == null ? -1 : options.initialFocus;
      this.activeCell = "name";

      this.renderPasses = 0;
      this.cumulativeRowPaints = 0;
      this.visibleNodeCount = 0;
      this.lastWindow = null;
      this._raf = 0;
      this._onScroll = this._handleScroll.bind(this);
      this._onClick = this._handleClick.bind(this);
      this._onKeyDown = this._handleKeyDown.bind(this);
      this.scrollEl.addEventListener("scroll", this._onScroll, { passive: true });
      this.windowEl.addEventListener("click", this._onClick);
      this.scrollEl.addEventListener("keydown", this._onKeyDown);
      this.render();
    }

    setRows(rows) {
      this.rows = rows;
      this.render();
    }

    anchor() {
      return {
        firstVisibleIndex: this.currentFirstVisible(),
        scrollTop: this.scrollEl.scrollTop,
        viewportHeight: this.scrollEl.clientHeight,
        rowHeight: this.rowHeight,
      };
    }

    keyboardPos() {
      return { focusedRow: this.focusedRow, activeCell: this.activeCell };
    }

    selectedArray() {
      return Array.from(this.selected).sort((a, b) => a - b);
    }

    stats() {
      return {
        renderPasses: this.renderPasses,
        renderCalls: this.cumulativeRowPaints,
        visibleNodes: this.visibleNodeCount,
        focusedRow: this.focusedRow,
        selectedCount: this.selected.size,
      };
    }

    currentFirstVisible() {
      return Math.min(this.rows.length - 1, Math.floor(this.scrollEl.scrollTop / this.rowHeight));
    }

    render() {
      this.spacerEl.style.height = `${this.rows.length * this.rowHeight}px`;
      this.update(true);
    }

    _handleScroll(event) {
      if (this._raf) {
        cancelAnimationFrame(this._raf);
      }
      this._raf = requestAnimationFrame(() => {
        this._raf = 0;
        this.update(false);
      });
      this.onScroll({ scrollTop: this.scrollEl.scrollTop, timeStamp: event.timeStamp });
    }

    update(force) {
      const window = Core.computeVisibleWindow({
        total: this.rows.length,
        scrollTop: this.scrollEl.scrollTop,
        viewportHeight: this.scrollEl.clientHeight || 560,
        rowHeight: this.rowHeight,
        overscan: this.overscan,
      });
      const key = `${window.startIndex}:${window.endIndex}`;
      if (!force && this.lastWindow && this.lastWindow.key === key) {
        return window;
      }
      window.key = key;
      this.lastWindow = window;
      this.paint(window);
      return window;
    }

    paint(window) {
      const parts = [];
      for (let index = window.startIndex; index < window.endIndex; index += 1) {
        const row = this.rows[index];
        if (!row) continue;
        const selected = this.selected.has(index) ? " is-selected" : "";
        const focused = this.focusedRow === index ? " is-focused" : "";
        const stripe = index % 2 === 1 ? " is-stripe" : "";
        const checked = this.selected.has(index) ? "checked" : "";
        parts.push(
          `<div class="row${selected}${focused}${stripe}" role="row" data-index="${index}" aria-selected="${this.selected.has(index)}">` +
            `<div class="cell cell-check" role="gridcell"><input type="checkbox" tabindex="-1" ${checked} aria-label="选择第 ${index + 1} 行"></div>` +
            `<div class="cell cell-index" role="gridcell">${index + 1}</div>` +
            `<div class="cell cell-id" role="gridcell">${escapeHtml(row.id)}</div>` +
            `<div class="cell cell-name" role="gridcell"><span class="avatar draw-rich">${escapeHtml(row.name.charAt(0))}</span><span class="name-text">${escapeHtml(row.name)}</span></div>` +
            `<div class="cell cell-dept" role="gridcell">${escapeHtml(row.department)}</div>` +
            `<div class="cell cell-score" role="gridcell"><span class="score-bar"><span class="score-fill" style="width:${row.score}%"></span></span><span class="score-num">${row.score}</span></div>` +
            `<div class="cell cell-status" role="gridcell"><span class="status-pill status-${escapeHtml(row.statusKey || row.status)}">${escapeHtml(row.status)}</span></div>` +
            `<div class="cell cell-rich" role="gridcell"><span class="rich-inner draw-rich">${sparkline(index)}</span></div>` +
            `</div>`,
        );
      }
      this.windowEl.style.transform = `translateY(${window.topOffset}px)`;
      this.windowEl.innerHTML = parts.join("");
      this.renderPasses += 1;
      this.cumulativeRowPaints += window.renderCount;
      this.visibleNodeCount = this.windowEl.children.length;
      this.onFocusChange(this.focusedRow);
    }

    _handleClick(event) {
      const rowEl = event.target.closest(".row");
      if (!rowEl || !this.windowEl.contains(rowEl)) return;
      const index = Number(rowEl.dataset.index);
      if (Number.isNaN(index)) return;
      this.focusedRow = index;
      if (event.target.closest("input[type=checkbox]")) {
        this.toggleSelection(index);
      } else {
        this.setSelection([index]);
      }
      this.paint(this.lastWindow || this.update(true));
      this.scrollEl.focus({ preventScroll: true });
    }

    toggleSelection(index) {
      if (this.selected.has(index)) {
        this.selected.delete(index);
      } else {
        this.selected.add(index);
      }
      this.onSelectionChange(this.selectedArray());
    }

    setSelection(indices) {
      this.selected = new Set((indices || []).filter((i) => Number.isInteger(i) && i >= 0 && i < this.rows.length));
      this.onSelectionChange(this.selectedArray());
    }

    focusRow(index, ensureVisible) {
      this.focusedRow = Math.max(-1, Math.min(this.rows.length - 1, index));
      if (ensureVisible !== false) {
        const rowTop = this.focusedRow * this.rowHeight;
        const viewport = this.scrollEl.clientHeight || 560;
        if (rowTop < this.scrollEl.scrollTop) {
          this.scrollEl.scrollTop = rowTop;
        } else if (rowTop + this.rowHeight > this.scrollEl.scrollTop + viewport) {
          this.scrollEl.scrollTop = rowTop + this.rowHeight - viewport;
        }
      }
      this.update(true);
      const focusedEl = this.windowEl.querySelector(`.row[data-index="${this.focusedRow}"]`);
      if (focusedEl) {
        this.scrollEl.setAttribute("aria-activedescendant", `row-${this.focusedRow}`);
        focusedEl.id = `row-${this.focusedRow}`;
      }
      this.onFocusChange(this.focusedRow);
    }

    _handleKeyDown(event) {
      const viewportRows = Math.max(1, Math.floor((this.scrollEl.clientHeight || 560) / this.rowHeight));
      let selectionChanged = false;
      switch (event.key) {
        case "ArrowDown":
          this.focusRow(this.focusedRow < 0 ? 0 : this.focusedRow + 1);
          break;
        case "ArrowUp":
          this.focusRow(this.focusedRow <= 0 ? 0 : this.focusedRow - 1);
          break;
        case "PageDown":
          this.focusRow((this.focusedRow < 0 ? 0 : this.focusedRow) + viewportRows);
          break;
        case "PageUp":
          this.focusRow((this.focusedRow < 0 ? 0 : this.focusedRow) - viewportRows);
          break;
        case "Home":
          this.focusRow(0);
          break;
        case "End":
          this.focusRow(this.rows.length - 1);
          break;
        case " ":
        case "Spacebar":
          if (this.focusedRow >= 0) {
            this.toggleSelection(this.focusedRow);
            selectionChanged = true;
          }
          break;
        case "Enter":
          if (this.focusedRow >= 0) {
            this.setSelection([this.focusedRow]);
            selectionChanged = true;
          }
          break;
        default:
          return;
      }
      event.preventDefault();
      if (selectionChanged) {
        this.paint(this.lastWindow || this.update(true));
      }
    }

    restorePosition(anchor, keyboard, selection) {
      if (anchor) {
        if (typeof anchor.scrollTop === "number" && anchor.scrollTop > 0) {
          this.scrollEl.scrollTop = anchor.scrollTop;
        } else if (typeof anchor.firstVisibleIndex === "number") {
          this.scrollEl.scrollTop = anchor.firstVisibleIndex * this.rowHeight;
        }
      }
      if (Array.isArray(selection)) {
        this.selected = new Set(selection.filter((i) => Number.isInteger(i) && i >= 0 && i < this.rows.length));
      }
      if (keyboard && typeof keyboard.focusedRow === "number" && keyboard.focusedRow >= 0) {
        this.focusedRow = Math.min(this.rows.length - 1, keyboard.focusedRow);
      }
      this.update(true);
      const focusedEl = this.windowEl.querySelector(`.row[data-index="${this.focusedRow}"]`);
      if (focusedEl) focusedEl.id = `row-${this.focusedRow}`;
    }

    destroy() {
      this.scrollEl.removeEventListener("scroll", this._onScroll);
      this.windowEl.removeEventListener("click", this._onClick);
      this.scrollEl.removeEventListener("keydown", this._onKeyDown);
      if (this._raf) cancelAnimationFrame(this._raf);
    }
  }

  root.VirtualTable = VirtualTable;
})(typeof window !== "undefined" ? window : globalThis);
