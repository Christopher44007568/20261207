import { OnceBinder } from "./once-binder.js";

function queryRole(root, role) {
  const element = root.querySelector(`[data-role="${role}"]`);
  if (!element) {
    throw new Error(`Missing component state element: ${role}`);
  }
  return element;
}

export class ComponentStateView {
  #root;
  #store;
  #items;
  #binder = new OnceBinder();
  #attached = false;
  #onStatus;
  #suppressScroll = false;

  constructor({ root, store, items = [], onStatus = () => {} }) {
    if (!root || !store) {
      throw new TypeError("ComponentStateView requires a root and a store");
    }
    this.#root = root;
    this.#store = store;
    this.#items = items.map((item) => ({ ...item }));
    this.#onStatus = onStatus;
  }

  get attached() {
    return this.#attached;
  }

  get items() {
    return this.#items.map((item) => ({ ...item }));
  }

  attach() {
    if (this.#attached) {
      return false;
    }
    const list = queryRole(this.#root, "item-list");
    const details = queryRole(this.#root, "detail-scroll");
    const drafts = queryRole(this.#root, "draft-scroll");
    const filter = queryRole(this.#root, "filter");
    const notes = queryRole(this.#root, "workspace-notes");

    this.#binder.bind("item-list:click", list, "click", (event) => {
      const toggle = event.target.closest?.('[data-action="toggle"]');
      if (toggle?.dataset.itemId) {
        const id = toggle.dataset.itemId;
        this.#store.setExpanded(id, !this.#store.hasExpanded(id));
        this.render();
      }
    });
    this.#binder.bind("item-list:change", list, "change", (event) => {
      const checkbox = event.target.closest?.('[data-action="select"]');
      if (!checkbox?.dataset.itemId) {
        return;
      }
      this.#store.setSelected(checkbox.dataset.itemId, checkbox.checked);
      this.render();
    });
    this.#binder.bind("item-list:input", list, "input", (event) => {
      const draft = event.target.closest?.('[data-role="item-draft"]');
      if (draft?.dataset.draftKey) {
        this.#store.setDraft(draft.dataset.draftKey, draft.value);
      }
    });
    this.#binder.bind("item-list:scroll", list, "scroll", () => {
      if (!this.#suppressScroll) {
        this.#store.setScrollPosition("item-list", {
          top: list.scrollTop,
          left: list.scrollLeft,
        });
      }
    });
    this.#binder.bind("detail:scroll", details, "scroll", () => {
      if (!this.#suppressScroll) {
        this.#store.setScrollPosition("detail-scroll", {
          top: details.scrollTop,
          left: details.scrollLeft,
        });
      }
    });
    this.#binder.bind("draft:scroll", drafts, "scroll", () => {
      if (!this.#suppressScroll) {
        this.#store.setScrollPosition("draft-scroll", {
          top: drafts.scrollTop,
          left: drafts.scrollLeft,
        });
      }
    });
    this.#binder.bind("notes:input", notes, "input", () => {
      this.#store.setDraft("workspace-notes", notes.value);
    });
    this.#binder.bind("filter:change", filter, "change", () => {
      this.#store.setFilter("item-list", filter.value);
      this.render();
    });

    this.#attached = true;
    this.render();
    return true;
  }

  dispose() {
    this.#binder.dispose();
    this.#attached = false;
  }

  captureScrollPositions() {
    const list = queryRole(this.#root, "item-list");
    const details = queryRole(this.#root, "detail-scroll");
    const drafts = queryRole(this.#root, "draft-scroll");
    this.#store.setScrollPosition("item-list", {
      top: list.scrollTop,
      left: list.scrollLeft,
    });
    this.#store.setScrollPosition("detail-scroll", {
      top: details.scrollTop,
      left: details.scrollLeft,
    });
    this.#store.setScrollPosition("draft-scroll", {
      top: drafts.scrollTop,
      left: drafts.scrollLeft,
    });
  }

  saveSnapshot() {
    this.captureScrollPositions();
    return this.#store.serialize();
  }

  restoreSnapshot(snapshot) {
    const restored = this.#store.restore(snapshot);
    this.render();
    const warningText =
      restored.warnings.length > 0
        ? `；保留未知属性 ${restored.warnings.length} 项`
        : "";
    this.#notify(
      `已恢复 v${this.#store.componentVersion} 快照${warningText}`,
    );
    return restored;
  }

  replaceItem(oldId, replacement) {
    const index = this.#items.findIndex((item) => item.id === oldId);
    if (index === -1 || !replacement?.id) {
      return false;
    }
    const next = { ...replacement, id: String(replacement.id) };
    if (next.id !== oldId) {
      this.#store.replaceId(oldId, next.id);
    }
    this.#items[index] = next;
    this.render();
    return true;
  }

  setFilter(value) {
    this.#store.setFilter("item-list", String(value));
    this.render();
  }

  setItems(items) {
    if (!Array.isArray(items)) {
      return false;
    }
    this.#items = items.map((item) => ({ ...item }));
    this.render();
    return true;
  }

  visibleItems() {
    const filter = this.#store.getFilter("item-list") || "all";
    return this.#items.filter((item) => {
      if (filter === "selected") {
        return this.#store.hasSelected(item.id);
      }
      if (filter === "expanded") {
        return this.#store.hasExpanded(item.id);
      }
      if (filter === "draft") {
        return this.#store.getDraft(`item:${item.id}`).length > 0;
      }
      return true;
    });
  }

  render() {
    if (!this.#attached) {
      return;
    }
    const document = this.#root.ownerDocument;
    const list = queryRole(this.#root, "item-list");
    const details = queryRole(this.#root, "detail-scroll");
    const drafts = queryRole(this.#root, "draft-scroll");
    const filter = queryRole(this.#root, "filter");
    const notes = queryRole(this.#root, "workspace-notes");

    filter.value = this.#store.getFilter("item-list") || "all";
    notes.value = this.#store.getDraft("workspace-notes");
    list.replaceChildren();

    for (const item of this.visibleItems()) {
      const card = document.createElement("article");
      card.className = "card";
      card.dataset.itemId = item.id;

      const header = document.createElement("div");
      header.className = "card-header";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.dataset.action = "toggle";
      toggle.dataset.itemId = item.id;
      toggle.textContent = this.#store.hasExpanded(item.id) ? "▾" : "▸";
      toggle.title = "展开或收起";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.action = "select";
      checkbox.dataset.itemId = item.id;
      checkbox.checked = this.#store.hasSelected(item.id);
      const title = document.createElement("strong");
      title.textContent = item.title;
      header.append(toggle, checkbox, title);

      const body = document.createElement("div");
      body.className = "card-body";
      body.hidden = !this.#store.hasExpanded(item.id);
      const description = document.createElement("p");
      description.textContent = item.description ?? "";
      const draft = document.createElement("textarea");
      draft.rows = 2;
      draft.placeholder = "局部输入草稿";
      draft.dataset.role = "item-draft";
      draft.dataset.draftKey = `item:${item.id}`;
      draft.value = this.#store.getDraft(`item:${item.id}`);
      body.append(description, draft);

      card.append(header, body);
      list.append(card);
    }

    const selected = this.#items.filter((item) =>
      this.#store.hasSelected(item.id),
    );
    details.textContent =
      selected.length === 0
        ? "尚未选择组件条目"
        : selected.map((item) => `${item.id}: ${item.title}`).join("\n");

    const draftEntries = [...this.#items]
      .map((item) => [item.id, this.#store.getDraft(`item:${item.id}`)])
      .filter(([, value]) => value.length > 0);
    drafts.textContent =
      draftEntries.length === 0
        ? "暂无输入草稿"
        : draftEntries.map(([id, value]) => `${id}: ${value}`).join("\n");

    this.#suppressScroll = true;
    const listScroll = this.#store.getScrollPosition("item-list");
    const detailScroll = this.#store.getScrollPosition("detail-scroll");
    const draftScroll = this.#store.getScrollPosition("draft-scroll");
    list.scrollTop = listScroll.top;
    list.scrollLeft = listScroll.left;
    details.scrollTop = detailScroll.top;
    details.scrollLeft = detailScroll.left;
    drafts.scrollTop = draftScroll.top;
    drafts.scrollLeft = draftScroll.left;
    this.#suppressScroll = false;
  }

  #notify(message) {
    this.#onStatus(message);
  }
}
