// dom.js — 极简 DOM 助手与队列行的按稳定 ID 增量协调。
// 队列节点以样本 ID 为键复用；单项状态变化只更新对应行节点，不重建整队。

export function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "dataset") {
      for (const [dk, dv] of Object.entries(value)) node.dataset[dk] = dv;
    } else if (key === "text") {
      node.textContent = value;
    } else if (key === "html") {
      node.innerHTML = value;
    } else if (key.startsWith("aria-") || key.startsWith("data-") || key === "role" || key === "for" || key === "type" || key === "id" || key === "href" || key === "hidden" && value === true) {
      if (key === "hidden") node.hidden = true;
      else node.setAttribute(key, value === true ? "" : String(value));
    } else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else {
      node[key] = value;
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function badge(text, testid, extraClass = "") {
  return h("span", { class: `badge ${extraClass}`, dataset: { testid }, text, hidden: true });
}

// 构建一条队列行；所有动态字段在 updateRow 中按视图模型刷新。
export function createRowNode(vm, handlers) {
  const checkbox = h("input", {
    type: "checkbox",
    class: "row-check",
    id: `check-${vm.id}`,
    dataset: { testid: `row-check-${vm.id}`, id: vm.id },
    "aria-label": `选择样本 ${vm.id} 加入批量范围`,
    onChange: (event) => handlers.onToggleCheck(vm.id, event.target.checked),
    onClick: (event) => event.stopPropagation(),
  });
  const row = h("li", {
    class: "queue-row",
    dataset: { testid: `queue-row-${vm.id}`, id: vm.id },
    role: "option",
    tabindex: "-1",
    "aria-selected": "false",
    onClick: () => handlers.onRowClick(vm.id),
    onKeyDown: (event) => handlers.onRowKeyDown(event, vm.id),
  }, [
    h("label", { class: "row-check-cell", for: `check-${vm.id}` }, [checkbox]),
    h("span", { class: "row-pos", dataset: { testid: `row-pos-${vm.id}` } }),
    h("span", { class: "row-id", dataset: { testid: `row-id-${vm.id}` }, text: vm.id }),
    h("span", { class: "row-channel", text: vm.channel }),
    h("span", { class: "row-text", dataset: { testid: `row-text-${vm.id}` } }),
    h("span", { class: "row-label-chip", dataset: { testid: `row-label-${vm.id}` } }, [
      h("span", { class: "chip-dot", dataset: { testid: `row-label-dot-${vm.id}` } }),
      h("span", { class: "chip-name", dataset: { testid: `row-label-name-${vm.id}` } }),
    ]),
    h("span", { class: "row-badges" }, [
      badge("草稿", `row-draft-${vm.id}`, "badge-draft"),
      badge("成功", `row-ok-${vm.id}`, "badge-ok"),
      badge("失败", `row-fail-${vm.id}`, "badge-fail"),
    ]),
  ]);
  row.__id = vm.id;
  updateRowNode(row, vm);
  return row;
}

// 只刷新单行内的动态内容与状态类，不重建节点、不触碰其他行。
export function updateRowNode(row, vm, position = null) {
  row.classList.toggle("is-current", vm.current);
  row.classList.toggle("is-selected", vm.selected);
  row.setAttribute("aria-selected", vm.selected ? "true" : "false");
  const check = row.querySelector(".row-check");
  if (check && check.checked !== vm.selected) check.checked = vm.selected;
  if (position !== null) {
    const pos = row.querySelector(".row-pos");
    if (pos) pos.textContent = String(position);
  }
  const text = row.querySelector(".row-text");
  if (text && text.textContent !== vm.text) text.textContent = vm.text;
  const chip = row.querySelector(".row-label-chip");
  const dot = row.querySelector(".chip-dot");
  const name = row.querySelector(".chip-name");
  if (chip) chip.dataset.labelId = vm.labelId || "";
  if (dot) {
    dot.style.background = vm.labelColor || "transparent";
    dot.hidden = !vm.labelId;
  }
  if (name) name.textContent = vm.labelName || "未标注";
  const draft = row.querySelector(`[data-testid="row-draft-${vm.id}"]`);
  const ok = row.querySelector(`[data-testid="row-ok-${vm.id}"]`);
  const fail = row.querySelector(`[data-testid="row-fail-${vm.id}"]`);
  if (draft) draft.hidden = !vm.draftBadge;
  if (ok) ok.hidden = vm.submitStatus !== "success";
  if (fail) {
    fail.hidden = vm.submitStatus !== "failed";
    fail.textContent = vm.submitCode ? `失败·${vm.submitCode}` : "失败";
  }
}

// QueueView 维护 id -> 行节点 的缓存，并按可见 ID 顺序做最小移动/增删。
export class QueueView {
  constructor(container, model, handlers) {
    this.container = container;
    this.model = model;
    this.handlers = handlers;
    this.nodes = new Map();
    this.vms = new Map();
    this.lastIds = [];
  }

  // 全量协调（筛选/排序/查询变化或首次加载）。
  sync() {
    const ids = this.model.computeView();
    this.lastIds = ids;
    const alive = new Set(ids);
    ids.forEach((id, index) => {
      let node = this.nodes.get(id);
      let vm = this.vms.get(id);
      if (!vm) {
        vm = this.model.rowModel(id);
        this.vms.set(id, vm);
      }
      if (!node) {
        node = createRowNode(vm, this.handlers);
        this.nodes.set(id, node);
      }
      updateRowNode(node, vm, index + 1);
      const expected = this.container.children[index] || null;
      if (expected !== node) this.container.insertBefore(node, expected);
    });
    for (const [id, node] of this.nodes) {
      if (!alive.has(id)) {
        node.remove();
        this.nodes.delete(id);
        this.vms.delete(id);
      }
    }
    return ids;
  }

  // 作用域补丁：仅重算并更新一个样本行（单项标注/撤销/提交/选择）。
  patchRow(id) {
    const vm = this.model.rowModel(id);
    this.vms.set(id, vm);
    let node = this.nodes.get(id);
    if (!node) {
      // 该行可能因筛选条件变化而不在当前 DOM 中；交由 reconcileMembership 处理。
      return { vm, node: null };
    }
    const position = this.lastIds.indexOf(id) + 1;
    updateRowNode(node, vm, position > 0 ? position : null);
    return { vm, node };
  }

  // 单项更新后检查可见成员/顺序是否变化；未变化时绝不重建或重算其他行。
  reconcileMembership() {
    const ids = this.model.computeView();
    const same =
      ids.length === this.lastIds.length && ids.every((id, i) => id === this.lastIds[i]);
    if (same) return { changed: false, ids };
    this.sync();
    return { changed: true, ids };
  }

  focusRow(id) {
    const node = this.nodes.get(id);
    if (node) node.focus();
  }

  scrollToCurrent() {
    const id = this.model.cursorId;
    const node = this.nodes.get(id);
    if (node) node.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}
