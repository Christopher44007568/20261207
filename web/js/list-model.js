const SORT_KEYS = new Set(["manual", "title", "status", "updated"]);
const FILTER_KEYS = new Set(["all", "available", "review", "archived", "selected"]);

export const STATUS_LABELS = Object.freeze({
  all: "全部状态",
  available: "可用",
  review: "待复核",
  archived: "已归档",
  selected: "仅已选择",
});

export function normalizeItems(items) {
  return items.map((item, index) => ({
    id: String(item.id),
    title: String(item.title ?? item.id),
    status: String(item.status ?? "available"),
    group: String(item.group ?? "未分组"),
    updated: String(item.updated ?? ""),
    selected: Boolean(item.selected),
    rank: Number.isFinite(Number(item.rank)) ? Number(item.rank) : index + 1,
  }));
}

export function filterVisibleItems(items, filter, search, selectedIds = new Set()) {
  const needle = String(search ?? "").trim().toLocaleLowerCase();
  return items.filter((item) => {
    if (filter === "selected" && !selectedIds.has(item.id)) {
      return false;
    }
    if (filter !== "all" && filter !== "selected" && item.status !== filter) {
      return false;
    }
    if (!needle) {
      return true;
    }
    return `${item.title} ${item.status} ${item.group}`.toLocaleLowerCase().includes(needle);
  });
}

export function sortVisibleItems(items, sort, direction, manualOrder = []) {
  const manualIndex = new Map(manualOrder.map((id, index) => [id, index]));
  const directionFactor = direction === "desc" ? -1 : 1;
  const compare = (left, right) => {
    let primary = 0;
    if (sort === "title") {
      primary = left.title.toLocaleLowerCase().localeCompare(right.title.toLocaleLowerCase());
    } else if (sort === "status") {
      primary = left.status.localeCompare(right.status);
    } else if (sort === "updated") {
      primary = left.updated.localeCompare(right.updated);
    } else {
      primary = (manualIndex.get(left.id) ?? left.rank) - (manualIndex.get(right.id) ?? right.rank);
    }
    if (primary !== 0) {
      return primary * directionFactor;
    }
    return (manualIndex.get(left.id) ?? left.rank) - (manualIndex.get(right.id) ?? right.rank);
  };
  return [...items].sort(compare);
}

export function contiguousGroups(items) {
  const groups = [];
  items.forEach((item, index) => {
    const last = groups.at(-1);
    if (last?.key === item.group) {
      last.end = index + 1;
      last.count += 1;
      return;
    }
    groups.push({
      key: item.group,
      label: `${item.group} 组`,
      start: index + 1,
      end: index + 1,
      count: 1,
    });
  });
  return groups;
}

export function groupText(groups) {
  if (!groups.length) {
    return "无分组";
  }
  return groups
    .map((group) => `${group.label}：第 ${group.start}–${group.end} 项，共 ${group.count} 项`)
    .join("；");
}

export class SortableFilterModel {
  constructor(items, options = {}) {
    this.items = normalizeItems(items);
    this.manualOrder = [...this.items]
      .sort((left, right) => left.rank - right.rank)
      .map((item) => item.id);
    this.selectedIds = new Set(
      options.selectedIds ?? this.items.filter((item) => item.selected).map((item) => item.id),
    );
    this.filter = "all";
    this.search = "";
    this.sort = "manual";
    this.direction = "asc";
    this.revision = 0;
    this.lastFocusIndex = 0;
    this.focusId = options.focusId ?? this.manualOrder[0] ?? null;
    this.view = this.#buildView("initial");
  }

  setFilter(filter, search = this.search) {
    if (!FILTER_KEYS.has(filter)) {
      throw new RangeError(`unsupported filter: ${filter}`);
    }
    this.filter = filter;
    this.search = String(search ?? "");
    return this.#commit("filter");
  }

  setSort(sort, direction = this.direction) {
    if (!SORT_KEYS.has(sort) || !["asc", "desc"].includes(direction)) {
      throw new RangeError(`unsupported sort: ${sort} ${direction}`);
    }
    this.sort = sort;
    this.direction = direction;
    return this.#commit("sort");
  }

  cancelSort() {
    this.sort = "manual";
    this.direction = "asc";
    return this.#commit("sort-cancelled");
  }

  restoreFilter() {
    this.filter = "all";
    this.search = "";
    return this.#commit("filter-restored");
  }

  setFocus(id) {
    if (id && this.view.results.some((item) => item.id === id)) {
      this.focusId = id;
      this.lastFocusIndex = this.view.results.findIndex((item) => item.id === id);
      this.view = this.#buildView(this.view.reason);
    }
    return this.view;
  }

  toggleSelection(id, selected = !this.selectedIds.has(id)) {
    if (selected) {
      this.selectedIds.add(id);
    } else {
      this.selectedIds.delete(id);
    }
    return this.#commit("selection");
  }

  snapshot() {
    return this.view;
  }

  applyIncrementalChanges(changes) {
    const byID = new Map(this.items.map((item) => [item.id, item]));
    let added = 0;
    let updated = 0;
    let removed = 0;
    let unchanged = 0;

    for (const change of changes ?? []) {
      const id = String(change.id ?? "");
      if (!id) {
        continue;
      }
      const existing = byID.get(id);
      if (change.removed === true) {
        if (existing) {
          this.items = this.items.filter((item) => item.id !== id);
          this.manualOrder = this.manualOrder.filter((manualId) => manualId !== id);
          this.selectedIds.delete(id);
          byID.delete(id);
          removed += 1;
        }
        continue;
      }
      const base = existing ?? {
        id,
        title: id,
        status: "available",
        group: "未分组",
        updated: "",
        selected: false,
        rank: this.manualOrder.length + 1,
      };
      const next = {
        ...base,
        title: change.title === undefined ? base.title : String(change.title),
        status: change.status === undefined ? base.status : String(change.status),
        group: change.group === undefined ? base.group : String(change.group),
        updated: change.updated === undefined ? base.updated : String(change.updated),
        selected: change.selected === undefined ? base.selected : Boolean(change.selected),
        rank: change.rank === undefined ? base.rank : Number(change.rank),
      };
      if (!existing) {
        this.items.push(next);
        this.manualOrder.push(id);
        byID.set(id, next);
        added += 1;
      } else if (JSON.stringify(existing) === JSON.stringify(next)) {
        unchanged += 1;
      } else {
        Object.assign(existing, next);
        updated += 1;
      }
    }

    this.revision += 1;
    this.view = this.#buildView("background");
    return {
      added,
      updated,
      removed,
      reused: unchanged,
      fullRefresh: false,
      snapshot: this.view,
    };
  }

  #commit(reason) {
    this.revision += 1;
    this.view = this.#buildView(reason);
    return this.view;
  }

  #buildView(reason) {
    const visible = filterVisibleItems(
      this.items,
      this.filter,
      this.search,
      this.selectedIds,
    );
    const results = sortVisibleItems(
      visible,
      this.sort,
      this.direction,
      this.manualOrder,
    );
    const groups = contiguousGroups(results);
    const focus = this.#resolveFocus(results);
    const selectedCount = results.filter((item) => this.selectedIds.has(item.id)).length;
    const resultText = `结果 ${results.length} 项`;
    const selectionText = `已选择 ${selectedCount} 项`;
    const groupsText = groupText(groups);
    const summary = this.#summary(reason, results.length, selectedCount, focus);
    return {
      revision: this.revision,
      reason,
      results,
      resultCount: results.length,
      selectedCount,
      groups,
      focus,
      resultText,
      selectionText,
      groupText: groupsText,
      summary,
      sort: this.sort,
      direction: this.direction,
      filter: this.filter,
      search: this.search,
      cancelled: reason === "sort-cancelled",
    };
  }

  #resolveFocus(results) {
    if (!results.length) {
      this.focusId = null;
      this.lastFocusIndex = 0;
      return null;
    }
    let index = results.findIndex((item) => item.id === this.focusId);
    if (index < 0) {
      index = Math.min(this.lastFocusIndex, results.length - 1);
      this.focusId = results[index].id;
    }
    this.lastFocusIndex = index;
    const item = results[index];
    return {
      id: item.id,
      title: item.title,
      index,
      position: index + 1,
      total: results.length,
      label: `第 ${index + 1} 项，共 ${results.length} 项：${item.title}`,
    };
  }

  #summary(reason, count, selectedCount, focus) {
    const prefixes = {
      initial: "列表已就绪",
      sort: "排序完成",
      filter: "筛选完成",
      "sort-cancelled": "已取消排序，恢复原顺序",
      "filter-restored": "已恢复筛选",
      selection: "选择已更新",
      background: "列表已更新",
    };
    const prefix = prefixes[reason] ?? "列表已更新";
    const focusText = focus ? `当前焦点：${focus.label}。` : "当前没有可播报的焦点。";
    return `${prefix}，共 ${count} 项，已选择 ${selectedCount} 项。${focusText}`;
  }
}
