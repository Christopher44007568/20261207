// 拖拽控制：鼠标、触摸（Pointer Events）与键盘三种方式共用同一套
// 事务、合法位置计算与取消恢复逻辑。

export class DragController {
  // adapter: { board, getSelection(), setSelection(ids), focusItem(id), focusedItemId() }
  constructor(model, adapter, announcer) {
    this.model = model;
    this.adapter = adapter;
    this.announcer = announcer;
    this.drag = null;
    this.indicator = document.createElement("li");
    this.indicator.className = "drop-indicator";
    this.indicator.setAttribute("aria-hidden", "true");
    this.bind();
  }

  get board() {
    return this.adapter.board;
  }

  bind() {
    this.board.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    this.board.addEventListener("keydown", (e) => this.onKeyDown(e));
  }

  // ---- 通用生命周期 ----

  startDrag(anchorId) {
    const selection = this.adapter.getSelection();
    const ids = selection.includes(anchorId) ? [...selection] : [anchorId];
    this.drag = {
      ids,
      anchorId,
      savedSelection: [...selection],
      savedFocusId: this.adapter.focusedItemId(),
      hover: null,
    };
    this.model.begin();
    this.adapter.setSelection(ids);
    for (const id of ids) {
      const el = this.board.querySelector(`[data-item-id="${id}"]`);
      if (el) el.classList.add("dragging");
    }
  }

  // 取消拖拽：恢复原顺序、选择与焦点。
  cancelDrag() {
    if (!this.drag) return;
    const { anchorId, savedSelection, savedFocusId } = this.drag;
    this.model.rollback();
    this.cleanupDrag();
    this.adapter.setSelection(savedSelection);
    this.adapter.focusItem(savedFocusId || anchorId);
    const it = this.model.items.get(anchorId);
    this.announcer.canceled(it ? it.label : anchorId);
  }

  dropDrag() {
    if (!this.drag) return;
    const { ids, anchorId, hover } = this.drag;
    const it = this.model.items.get(anchorId);
    if (hover && this.model.canDrop(ids, hover.groupId)) {
      this.model.move(ids, hover.groupId, hover.index);
      this.model.commit(`移动 ${ids.length} 个条目`);
      const siblings = this.model.itemsOf(hover.groupId);
      const index = siblings.findIndex((s) => s.id === anchorId);
      const group = this.model.groupOf(hover.groupId);
      this.announcer.final(it.label, index, siblings.length, group.title);
    } else {
      this.model.rollback();
    }
    this.cleanupDrag();
    this.adapter.focusItem(anchorId);
  }

  cleanupDrag() {
    this.clearHighlights();
    this.drag = null;
  }

  clearHighlights() {
    this.indicator.remove();
    for (const el of this.board.querySelectorAll(".drop-legal, .drop-illegal, .dragging")) {
      el.classList.remove("drop-legal", "drop-illegal", "dragging");
    }
  }

  // 跨分组拖动时只高亮合法位置。
  showHover(groupId, index) {
    if (!this.model.canDrop(this.drag.ids, groupId)) {
      this.hideHover();
      return false;
    }
    this.drag.hover = { groupId, index };
    this.clearHighlights();
    for (const id of this.drag.ids) {
      const el = this.board.querySelector(`[data-item-id="${id}"]`);
      if (el) el.classList.add("dragging");
    }
    for (const g of this.model.groups) {
      const el = this.board.querySelector(`[data-group-id="${g.id}"]`);
      if (!el) continue;
      el.classList.add(this.model.canDrop(this.drag.ids, g.id) ? "drop-legal" : "drop-illegal");
    }
    const list = this.board.querySelector(`[data-group-id="${groupId}"] ul`);
    const children = [...list.children].filter((c) => c !== this.indicator);
    list.insertBefore(this.indicator, children[index] || null);
    const anchor = this.model.items.get(this.drag.anchorId);
    const group = this.model.groupOf(groupId);
    const total =
      this.model.itemsOf(groupId).filter((it) => !this.drag.ids.includes(it.id)).length +
      this.drag.ids.length;
    this.announcer.tentative(anchor.label, index, total, group.title);
    return true;
  }

  hideHover() {
    if (this.drag) this.drag.hover = null;
    this.indicator.remove();
  }

  // ---- 鼠标 / 触摸（Pointer Events 统一处理） ----

  onPointerDown(e) {
    const handle = e.target.closest(".handle");
    if (!handle || this.drag) return;
    const itemEl = handle.closest("[data-item-id]");
    if (!itemEl) return;
    e.preventDefault();
    this.startDrag(itemEl.dataset.itemId);
    const onMove = (ev) => this.onPointerMove(ev);
    const onUp = (ev) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (this.drag) this.onPointerUp(ev);
    };
    const onCancel = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      this.cancelDrag();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  }

  onPointerMove(e) {
    if (!this.drag) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const list = el && el.closest("[data-group-id] ul");
    if (!list || !this.board.contains(list)) {
      this.hideHover();
      return;
    }
    const groupId = list.closest("[data-group-id]").dataset.groupId;
    const index = this.insertionIndex(list, e.clientY);
    this.showHover(groupId, index);
  }

  onPointerUp() {
    this.dropDrag();
  }

  insertionIndex(list, clientY) {
    const items = [...list.querySelectorAll("[data-item-id]")].filter(
      (el) => !this.drag.ids.includes(el.dataset.itemId)
    );
    for (let i = 0; i < items.length; i++) {
      const rect = items[i].getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) return i;
    }
    return items.length;
  }

  // ---- 键盘 ----

  onKeyDown(e) {
    const itemEl = e.target.closest("[data-item-id]");
    if (!this.drag) {
      if (itemEl && (e.key === " " || e.key === "Enter") && e.target === itemEl) {
        e.preventDefault();
        this.startDrag(itemEl.dataset.itemId);
        const it = this.model.items.get(itemEl.dataset.itemId);
        this.announcer.say(`已拾起「${it.label}」，方向键移动，回车放置，Esc 取消`);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      this.cancelDrag();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      this.dropDrag();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      this.moveHover(e.key === "ArrowDown" ? 1 : -1);
    }
  }

  // 键盘移动：在全部合法放置槽位中按 DOM 顺序步进。
  moveHover(delta) {
    const slots = this.legalSlots();
    if (slots.length === 0) return;
    const cur = this.drag.hover;
    let i = cur ? slots.findIndex((s) => s.groupId === cur.groupId && s.index === cur.index) : -1;
    if (i === -1) {
      const anchor = this.model.items.get(this.drag.anchorId);
      i = slots.findIndex((s) => s.groupId === anchor.groupId);
      if (i === -1) i = 0;
    } else {
      i = (i + delta + slots.length) % slots.length;
    }
    this.showHover(slots[i].groupId, slots[i].index);
  }

  legalSlots() {
    const slots = [];
    for (const g of this.model.groups) {
      if (!this.model.canDrop(this.drag.ids, g.id)) continue;
      const count = this.model.itemsOf(g.id).filter((it) => !this.drag.ids.includes(it.id)).length;
      for (let i = 0; i <= count; i++) slots.push({ groupId: g.id, index: i });
    }
    return slots;
  }
}
