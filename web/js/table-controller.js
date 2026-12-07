// TableController orchestrates virtual scrolling, keyboard navigation,
// batched announcements and the summary service.
//
// Navigation within one task is coalesced: moving across many rows in quick
// succession triggers one summary fetch and one final-position utterance.
// All event listeners and temporary handles it creates are removed by
// destroy(); leaving the table cancels every pending announcement.

import { Announcer } from "./announcer.js";
import { TableError, TableStore, clamp } from "./store.js";
import { computeWindow } from "./windowing.js";

const NAV_DEBOUNCE_MS = 90;

export class TableController {
  constructor(root, options = {}) {
	this.root = root;
	this.rowHeight = options.rowHeight ?? 36;
	this.pageSize = options.pageSize ?? 50;
	this.navDebounce = options.navDebounce ?? NAV_DEBOUNCE_MS;

	this.store = options.store ?? new TableStore(options);
	this.announcer = options.announcer ?? new Announcer(options);
	this.setTimeoutFn = options.setTimeout ?? globalThis.setTimeout;
	this.clearTimeoutFn = options.clearTimeout ?? globalThis.clearTimeout;

	this.navTimer = null;
	this.navSequence = 0;
	this.active = false;
	this._bound = null;
	this.selectedIds = new Set();
	this._unsubscribe = null;
  }

  async init() {
	this.announcer.attach(this.root);
	this.active = true;
	this._bindListeners();
	this._unsubscribe = this.store.subscribe(() => this.render());
	try {
	  await this.store.fetchWindow(1, this.pageSize);
	  this.render();
	  await this.refreshSummary({ force: true });
	} catch (error) {
	  this._handleFailure(error);
	}
  }

  _bindListeners() {
	this._bound = {
	  keydown: (event) => this._onKeyDown(event),
	  focusin: (event) => this._onFocusIn(event),
	  focusout: (event) => this._onFocusOut(event),
	  scroll: (event) => this._onScroll(event),
	  click: (event) => this._onClick(event),
	};
	this.root.addEventListener("keydown", this._bound.keydown);
	this.root.addEventListener("focusin", this._bound.focusin);
	this.root.addEventListener("focusout", this._bound.focusout);
	this.root.addEventListener("scroll", this._bound.scroll, { passive: true });
	this.root.addEventListener("click", this._bound.click);
  }

  _onKeyDown(event) {
	const state = this.store.getState();
	let handled = true;
	switch (event.key) {
	  case "ArrowDown":
		this.moveFocus(state.currentRow + 1, state.currentColumn);
		break;
	  case "ArrowUp":
		this.moveFocus(state.currentRow - 1, state.currentColumn);
		break;
	  case "ArrowRight":
		this.moveFocus(state.currentRow, this._adjacentColumn(1));
		break;
	  case "ArrowLeft":
		this.moveFocus(state.currentRow, this._adjacentColumn(-1));
		break;
	  case "Home":
		this.moveFocus(1, state.currentColumn);
		break;
	  case "End":
		this.moveFocus(state.totalRows, state.currentColumn);
		break;
	  case "PageDown":
		this.moveFocus(state.currentRow + this.pageSize, state.currentColumn);
		break;
	  case "PageUp":
		this.moveFocus(state.currentRow - this.pageSize, state.currentColumn);
		break;
	  case " ":
		this.toggleRowSelection(state.currentRow);
		break;
	  default:
		handled = false;
	}
	if (handled) {
	  event.preventDefault();
	}
  }

  _adjacentColumn(direction) {
	const { columns, currentColumn } = this.store.getState();
	const index = columns.findIndex((col) => col.key === currentColumn);
	const next = clamp(index + direction, 0, columns.length - 1);
	return columns[next]?.key ?? currentColumn;
  }

  _onFocusIn(event) {
	const cell = event.target.closest?.("[data-row]");
	if (!cell || !this.root.contains(cell)) {
	  return;
	}
	this.active = true;
	const row = Number(cell.dataset.row);
	const column = cell.dataset.column;
	this.moveFocus(row, column);
  }

  _onFocusOut(event) {
	// Leaving the table entirely (not just moving between cells) stops all
	// follow-up announcements.
	if (event.relatedTarget && this.root.contains(event.relatedTarget)) {
	  return;
	}
	this.leaveTable();
  }

  _onScroll(event) {
	const viewport = event.target;
	const state = this.store.getState();
	const window = computeWindow({
	  totalRows: state.totalRows,
	  scrollTop: viewport.scrollTop,
	  viewportHeight: viewport.clientHeight,
	  rowHeight: this.rowHeight,
	});
	this.store.applyWindow(window.start + 1, window.end + 1);
	this._scheduleNavigation();
  }

  _onClick(event) {
	const sortButton = event.target.closest?.("[data-sort]");
	if (sortButton) {
	  const column = sortButton.dataset.sort;
	  const current = this.store.getState().sort.find(
		(rule) => rule.column === column,
	  );
	  const order = current?.order === "asc" ? "desc" : "asc";
	  this.applySort([{ column, order }]);
	  return;
	}
	const selectToggle = event.target.closest?.("[data-select-row]");
	if (selectToggle) {
	  this.toggleRowSelection(Number(selectToggle.dataset.selectRow));
	}
  }

  // moveFocus updates local focus immediately but coalesces the service
  // round trip, so only the final position of a rapid move is spoken.
  moveFocus(row, column) {
	const state = this.store.getState();
	this.store.moveFocus(
	  clamp(row, 1, Math.max(1, state.totalRows)),
	  column,
	);
	this._scheduleNavigation();
  }

  _scheduleNavigation() {
	this.navSequence += 1;
	if (this.navTimer !== null) {
	  this.clearTimeoutFn(this.navTimer);
	}
	const sequence = this.navSequence;
	this.navTimer = this.setTimeoutFn(() => {
	  this.navTimer = null;
	  this._runNavigation(sequence);
	}, this.navDebounce);
  }

  async _runNavigation(sequence) {
	if (!this.active) {
	  return;
	}
	try {
	  const { summary } = await this.store.fetchSummary();
	  // A newer navigation superseded this one: its request was aborted and
	  // this stale result must never reach the announcer.
	  if (sequence !== this.navSequence || !this.active) {
		return;
	  }
	  if (!summary) {
		return;
	  }
	  this.announcer.schedule(summary);
	  this.announcer.flush();
	} catch (error) {
	  if (error.code === "aborted") {
		return;
	  }
	  this._handleFailure(error);
	}
  }

  async applySort(rules) {
	try {
	  await this.store.setSort(rules);
	  await this.refreshSummary({ force: true });
	} catch (error) {
	  this._handleFailure(error);
	}
  }

  async toggleRowSelection(rowPosition) {
	const state = this.store.getState();
	const row = state.rows.find((entry) => entry.index === rowPosition);
	if (!row) {
	  return;
	}
	if (this.selectedIds.has(row.id)) {
	  this.selectedIds.delete(row.id);
	} else {
	  this.selectedIds.add(row.id);
	}
	try {
	  const summary = await this.store.setSelection([...this.selectedIds]);
	  // One final summary for the whole batch, not per-row chatter.
	  this.announcer.schedule(summary, { force: true });
	  this.announcer.flush();
	} catch (error) {
	  this._handleFailure(error);
	}
  }

  async refreshSummary({ force = false } = {}) {
	try {
	  const { summary } = await this.store.fetchSummary();
	  this.announcer.schedule(summary, { force });
	  this.announcer.flush();
	  return summary;
	} catch (error) {
	  if (error.code === "aborted") {
		return null;
	  }
	  this._handleFailure(error);
	  throw error;
	}
  }

  _handleFailure(error) {
	const normalized =
	  error instanceof TableError
		? error
		: new TableError(error?.message ?? "未知错误");
	// The failure gets its own explicit utterance; stale success text is
	// never presented as the current complete result.
	this.announcer.announceFailure(normalized);
  }

  leaveTable() {
	this.active = false;
	if (this.navTimer !== null) {
	  this.clearTimeoutFn(this.navTimer);
	  this.navTimer = null;
	}
	this.announcer.leaveTable();
  }

  enterTable() {
	this.active = true;
	this.announcer.attach(this.root);
	this.announcer.reenter();
  }

  // render draws only the rows in the current window. Cell elements are
  // recycled, but data-row/data-column carry the stable identities.
  render() {
	const state = this.store.getState();
	const body = this.root.querySelector("[data-table-body]");
	if (!body) {
	  return;
	}
	const fragment = body.ownerDocument.createDocumentFragment();
	for (const row of state.rows) {
	  const tr = body.ownerDocument.createElement("tr");
	  tr.dataset.row = String(row.index);
	  if (row.index === state.currentRow) {
		tr.setAttribute("aria-current", "true");
	  }
	  for (const column of state.columns) {
		const td = body.ownerDocument.createElement("td");
		td.dataset.row = String(row.index);
		td.dataset.column = column.key;
		td.setAttribute("role", "gridcell");
		td.tabIndex = row.index === state.currentRow &&
		  column.key === state.currentColumn
		  ? 0
		  : -1;
		td.textContent = row.cells[column.key] ?? "";
		tr.appendChild(td);
	  }
	  fragment.appendChild(tr);
	}
	body.replaceChildren(fragment);
  }

  // destroy releases every listener, timer, observer and network handle.
  destroy() {
	this.leaveTable();
	if (this._bound) {
	  this.root.removeEventListener("keydown", this._bound.keydown);
	  this.root.removeEventListener("focusin", this._bound.focusin);
	  this.root.removeEventListener("focusout", this._bound.focusout);
	  this.root.removeEventListener("scroll", this._bound.scroll);
	  this.root.removeEventListener("click", this._bound.click);
	  this._bound = null;
	}
	if (this._unsubscribe) {
	  this._unsubscribe();
	  this._unsubscribe = null;
	}
	this.announcer.destroy();
	this.store.destroy();
  }
}
