import assert from "node:assert/strict";
import test from "node:test";

import { ComponentStateStore } from "../src/component-state.js";
import { ComponentStateView } from "../src/component-state-view.js";

class FakeElement {
  constructor() {
    this.dataset = {};
    this.listeners = [];
    this.children = [];
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.value = "";
    this.checked = false;
    this.hidden = false;
    this.textContent = "";
  }

  addEventListener(type, listener) {
    this.listeners.push({ type, listener });
  }

  removeEventListener(type, listener) {
    this.listeners = this.listeners.filter(
      (entry) => entry.type !== type || entry.listener !== listener,
    );
  }

  append(...children) {
    this.children.push(...children);
  }

  replaceChildren(...children) {
    this.children = children;
  }
}

function fakeDom() {
  const document = {
    createElement: () => new FakeElement(),
  };
  const roles = new Map();
  for (const role of [
    "item-list",
    "detail-scroll",
    "draft-scroll",
    "filter",
    "workspace-notes",
  ]) {
    roles.set(role, new FakeElement());
  }
  const root = {
    ownerDocument: document,
    querySelector(selector) {
      const match = /data-role="([^"]+)"/.exec(selector);
      return match ? roles.get(match[1]) : null;
    },
  };
  return { root, roles };
}

function listenerCount(roles) {
  return [...roles.values()].reduce(
    (total, element) => total + element.listeners.length,
    0,
  );
}

const items = [
  { id: "item-1", title: "一", description: "第一项" },
  { id: "item-2", title: "二", description: "第二项" },
  { id: "item-3", title: "三", description: "第三项" },
];

test("重复恢复快照不会重复绑定事件", () => {
  const { root, roles } = fakeDom();
  const store = new ComponentStateStore({ componentVersion: 2 });
  const view = new ComponentStateView({ root, store, items });
  assert.equal(view.attach(), true);
  assert.equal(view.attach(), false);
  const bound = listenerCount(roles);
  assert.equal(bound, 8);

  const snapshot = store.serialize();
  view.restoreSnapshot(snapshot);
  view.restoreSnapshot(snapshot);
  view.restoreSnapshot(snapshot);
  assert.equal(listenerCount(roles), bound);
});

test("替换对象并调整筛选后，恢复出的可见结果就是保存结果", () => {
  const first = fakeDom();
  const store = new ComponentStateStore({ componentVersion: 2 });
  const view = new ComponentStateView({
    root: first.root,
    store,
    items,
  });
  view.attach();
  store.setExpanded("item-1", true);
  store.setSelected("item-1", true);
  store.setDraft("item:item-1", "replacement draft");
  view.replaceItem("item-1", {
    id: "item-9",
    title: "替换后的对象",
    description: "新对象",
  });
  view.setFilter("selected");
  first.roles.get("item-list").scrollTop = 55;
  const saved = view.saveSnapshot();

  assert.deepEqual(saved.selectedItems, ["item-9"]);
  assert.deepEqual(saved.expandedItems, ["item-9"]);
  assert.equal(saved.drafts["item:item-9"], "replacement draft");
  assert.equal(saved.filters["item-list"], "selected");
  assert.deepEqual(
    view.visibleItems().map((item) => item.id),
    ["item-9"],
  );

  const second = fakeDom();
  const restoredStore = new ComponentStateStore({ componentVersion: 2 });
  const restoredView = new ComponentStateView({
    root: second.root,
    store: restoredStore,
    items: [
      { id: "item-9", title: "替换后的对象", description: "新对象" },
      ...items.slice(1),
    ],
  });
  restoredView.attach();
  restoredView.restoreSnapshot(saved);

  assert.equal(second.roles.get("filter").value, "selected");
  assert.deepEqual(
    restoredView.visibleItems().map((item) => item.id),
    ["item-9"],
  );
  assert.equal(second.roles.get("item-list").children.length, 1);
  assert.equal(second.roles.get("item-list").scrollTop, 55);
  assert.equal(
    second.roles.get("detail-scroll").textContent,
    "item-9: 替换后的对象",
  );
});
