// model.js — 键盘数据标注器的纯状态引擎（不依赖 DOM，可在 Node 中直接测试）。
//
// 关键不变量：
// 1. 每个样本只有稳定 ID；筛选/排序只派生“可见 ID 顺序”，绝不改变 cursorId。
// 2. 标注草稿保存在 working[id] 上，跟随样本 ID，绝不按行号存储。
// 3. 单项更新只产出 changedIds:[id] 的作用域补丁；全量视图重算只发生在
//    筛选/排序/查询变化或整队同步时。

export const FILTER_OPTIONS = [
  { value: "all", label: "全部样本" },
  { value: "unlabeled", label: "未标注（无标签）" },
  { value: "draft", label: "有修改草稿" },
  { value: "confirmed", label: "本会话批量成功" },
];

export const SORT_OPTIONS = [
  { value: "seq", label: "按编号（稳定顺序）" },
  { value: "time-asc", label: "按接收时间 早→晚" },
  { value: "time-desc", label: "按接收时间 晚→早" },
  { value: "text", label: "按文本排序" },
  { value: "label", label: "按当前标签排序" },
];

export function filterOptionForLabel(label) {
  return { value: `label:${label.id}`, label: `标签：${label.name}` };
}

export class AnnotationModel {
  constructor({ labels, samples, now = () => Date.now() }) {
    this.labels = labels;
    this.samples = samples;
    this.byId = new Map(samples.map((sample) => [sample.id, sample]));
    this.now = now;

    // working[id] 是该样本当前的标注值（草稿），初始化为数据集原标签。
    // 键永远是稳定 ID，与任何行位置无关。
    this.working = {};
    this.revision = {};
    for (const sample of samples) {
      this.working[sample.id] = sample.baseLabel || null;
      this.revision[sample.id] = 0;
    }

    this.history = [];
    this.cursorId = samples.length > 0 ? samples[0].id : null;

    this.filter = "all";
    this.query = "";
    this.sort = "seq";

    // 选择范围是 ID 集合 + 范围锚点；批量只处理 scopeIds() 解析出的集合。
    this.selectedIds = new Set();
    this.anchorId = null;

    // 批量运行回写的提交状态：id -> { status, code, runId, at }
    this.submitState = {};

    this.listeners = new Set();

    // 重算范围计量：测试与渲染器据此证明“单项更新只缩小到单行重算”。
    this.recompute = { fullViews: 0, rowCalls: 0, rowIds: [] };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event) {
    for (const fn of this.listeners) fn(event);
  }

  labelByKey(key) {
    return this.labels.find((label) => label.key === String(key)) || null;
  }

  labelById(id) {
    return this.labels.find((label) => label.id === id) || null;
  }

  // ---- 筛选与排序（纯派生，不触碰草稿与光标）----

  matchesFilter(sample, query) {
    const q = query.trim().toLowerCase();
    if (q) {
      const label = this.working[sample.id]
        ? this.labelById(this.working[sample.id])
        : null;
      const haystack = [
        sample.id,
        sample.text,
        sample.channel,
        sample.receivedAt,
        label ? label.name : "",
        label ? label.short : "",
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    switch (this.filter) {
      case "all":
        return true;
      case "unlabeled":
        return (this.working[sample.id] ?? null) === null;
      case "draft":
        return this.working[sample.id] !== (sample.baseLabel || null);
      case "confirmed":
        return this.submitState[sample.id]?.status === "success";
      default:
        if (this.filter.startsWith("label:")) {
          return this.working[sample.id] === this.filter.slice(6);
        }
        return true;
    }
  }

  compare(a, b) {
    switch (this.sort) {
      case "time-asc":
        return a.receivedAt.localeCompare(b.receivedAt) || a.seq - b.seq;
      case "time-desc":
        return b.receivedAt.localeCompare(a.receivedAt) || a.seq - b.seq;
      case "text":
        return a.text.localeCompare(b.text, "zh-Hans-CN") || a.seq - b.seq;
      case "label": {
        const la = this.working[a.id] || "～";
        const lb = this.working[b.id] || "～";
        return la.localeCompare(lb) || a.seq - b.seq;
      }
      case "seq":
      default:
        return a.seq - b.seq;
    }
  }

  // 全量派生当前可见队列的稳定 ID 顺序。
  computeView() {
    this.recompute.fullViews += 1;
    return this.samples
      .filter((sample) => this.matchesFilter(sample, this.query))
      .sort((a, b) => this.compare(a, b))
      .map((sample) => sample.id);
  }

  // 单行视图模型：作用域化重算的最小单位。
  rowModel(id) {
    this.recompute.rowCalls += 1;
    this.recompute.rowIds.push(id);
    const sample = this.byId.get(id);
    const labelId = this.working[id] ?? null;
    const label = labelId ? this.labelById(labelId) : null;
    const baseLabel = sample.baseLabel || null;
    const submit = this.submitState[id] || null;
    return {
      id,
      seq: sample.seq,
      channel: sample.channel,
      text: sample.text,
      receivedAt: sample.receivedAt,
      labelId,
      labelName: label ? label.name : "",
      labelShort: label ? label.short : "",
      labelColor: label ? label.color : "",
      baseLabel,
      modified: labelId !== baseLabel,
      selected: this.selectedIds.has(id),
      current: this.cursorId === id,
      submitStatus: submit?.status || null,
      submitCode: submit?.code || null,
      draftBadge: labelId !== null && labelId !== baseLabel,
    };
  }

  counts() {
    let labeled = 0;
    let modified = 0;
    let confirmed = 0;
    let failed = 0;
    for (const sample of this.samples) {
      const value = this.working[sample.id] ?? null;
      if (value) labeled += 1;
      if (value !== (sample.baseLabel || null)) modified += 1;
      const status = this.submitState[sample.id]?.status;
      if (status === "success") confirmed += 1;
      if (status === "failed") failed += 1;
    }
    return {
      total: this.samples.length,
      labeled,
      unlabeled: this.samples.length - labeled,
      modified,
      confirmed,
      failed,
      selected: this.selectedIds.size,
    };
  }

  // ---- 筛选 / 排序 / 查询：只改派生条件，光标 ID 原样保留 ----

  setFilter(value) {
    if (this.filter === value) return null;
    this.filter = value;
    const event = { type: "view", reason: "filter", value };
    this.emit(event);
    return event;
  }

  setSort(value) {
    if (this.sort === value) return null;
    this.sort = value;
    const event = { type: "view", reason: "sort", value };
    this.emit(event);
    return event;
  }

  setQuery(value) {
    if (this.query === value) return null;
    this.query = value;
    const event = { type: "view", reason: "query", value };
    this.emit(event);
    return event;
  }

  // ---- 当前样本光标（按稳定 ID）----

  setCursor(id) {
    if (!this.byId.has(id) || this.cursorId === id) return null;
    this.cursorId = id;
    const event = { type: "cursor", id };
    this.emit(event);
    return event;
  }

  // 在当前可见队列中移动；光标若被筛选隐藏，则落到可见端，而不是按行号错位。
  moveCursor(delta) {
    const visible = this.computeView();
    if (visible.length === 0) return { moved: false, visible };
    const index = visible.indexOf(this.cursorId);
    let nextIndex;
    if (index === -1) {
      nextIndex = delta >= 0 ? 0 : visible.length - 1;
    } else {
      nextIndex = Math.min(visible.length - 1, Math.max(0, index + delta));
    }
    const nextId = visible[nextIndex];
    const moved = nextId !== this.cursorId;
    if (moved) this.cursorId = nextId;
    const boundary = moved ? null : delta > 0 ? "end" : "start";
    const event = { type: "cursor", id: this.cursorId, moved, boundary, visible };
    this.emit(event);
    return event;
  }

  // ---- 标注草稿（按 ID）+ 撤销 ----

  // 为指定样本设置标签草稿。返回作用域补丁描述：重算范围只有 changedIds。
  applyLabel(id, labelId) {
    if (!this.byId.has(id)) {
      return { changed: false, reason: "unknown-id", changedIds: [] };
    }
    if (labelId !== null && !this.labelById(labelId)) {
      return { changed: false, reason: "unknown-label", changedIds: [] };
    }
    const from = this.working[id] ?? null;
    const to = labelId ?? null;
    if (from === to) {
      return { changed: false, reason: "same-label", changedIds: [id] };
    }
    this.history.push({
      kind: "label",
      id,
      from,
      to,
      cursorId: this.cursorId,
      at: this.now(),
    });
    this.working[id] = to;
    this.revision[id] = (this.revision[id] || 0) + 1;
    const patch = {
      changed: true,
      type: "draft",
      changedIds: [id],
      rowIds: [id],
      recompute: { mode: "row", ids: [id] },
      historyDepth: this.history.length,
    };
    this.emit(patch);
    return patch;
  }

  // 撤销最近一次标签修改：恢复原标签，并把队列位置（光标）回到该样本 ID。
  undo() {
    const entry = this.history.pop();
    if (!entry) return null;
    this.working[entry.id] = entry.from;
    this.revision[entry.id] = (this.revision[entry.id] || 0) + 1;
    this.cursorId = entry.id;
    const event = {
      type: "undo",
      entry,
      changedIds: [entry.id],
      rowIds: [entry.id],
      recompute: { mode: "row", ids: [entry.id] },
      historyDepth: this.history.length,
    };
    this.emit(event);
    return event;
  }

  canUndo() {
    return this.history.length > 0;
  }

  // ---- 选择范围（ID 集合）----

  toggleSelect(id) {
    if (!this.byId.has(id)) return null;
    if (this.selectedIds.has(id)) {
      this.selectedIds.delete(id);
    } else {
      this.selectedIds.add(id);
      if (!this.anchorId) this.anchorId = id;
    }
    const event = { type: "selection", changedIds: [id] };
    this.emit(event);
    return event;
  }

  // 以 anchorId 为起点、当前光标为终点，按当前可见顺序扩展区间选择。
  extendRangeTo(id) {
    const visible = this.computeView();
    if (visible.indexOf(id) === -1) return null;
    if (!this.anchorId || visible.indexOf(this.anchorId) === -1) {
      this.anchorId = this.cursorId && visible.includes(this.cursorId) ? this.cursorId : id;
    }
    const a = visible.indexOf(this.anchorId);
    const b = visible.indexOf(id);
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const added = [];
    for (let i = lo; i <= hi; i += 1) {
      if (!this.selectedIds.has(visible[i])) added.push(visible[i]);
      this.selectedIds.add(visible[i]);
    }
    const event = { type: "selection", changedIds: visible.slice(lo, hi), added };
    this.emit(event);
    return event;
  }

  selectAllVisible() {
    const visible = this.computeView();
    for (const id of visible) this.selectedIds.add(id);
    if (!this.anchorId) this.anchorId = visible[0] || null;
    const event = { type: "selection", changedIds: visible, added: visible };
    this.emit(event);
    return event;
  }

  clearSelection() {
    if (this.selectedIds.size === 0 && !this.anchorId) return null;
    const ids = [...this.selectedIds];
    this.selectedIds.clear();
    this.anchorId = null;
    const event = { type: "selection", changedIds: ids };
    this.emit(event);
    return event;
  }

  // 批量确认的唯一作用域：当前可见顺序中属于选择集合的 ID。
  scopeIds() {
    return this.computeView().filter((id) => this.selectedIds.has(id));
  }

  // ---- 批量提交状态回写（单项，作用域同样缩小到该 ID）----

  setSubmitState(id, state) {
    this.submitState[id] = { ...this.submitState[id], ...state, at: this.now() };
    const event = { type: "submit", changedIds: [id], rowIds: [id] };
    this.emit(event);
    return event;
  }

  snapshot() {
    return {
      cursorId: this.cursorId,
      filter: this.filter,
      query: this.query,
      sort: this.sort,
      working: { ...this.working },
      revision: { ...this.revision },
      selectedIds: [...this.selectedIds],
      anchorId: this.anchorId,
      historyDepth: this.history.length,
      submitState: JSON.parse(JSON.stringify(this.submitState)),
      counts: this.counts(),
      recompute: { ...this.recompute, rowIds: [...this.recompute.rowIds] },
    };
  }
}

// planBatch 把选择范围拆成“待提交 / 跳过 / 复用已成功”三类。
// priorEntries 为上一轮运行的逐项结果；续跑时传入以复用成功项。
export function planBatch(scopeIds, model, priorEntries = null) {
  const items = [];
  const skipped = [];
  const reused = [];
  for (const id of scopeIds) {
    const prior = priorEntries ? priorEntries[id] : null;
    if (prior && prior.status === "success") {
      reused.push({ id, reason: "prior-success" });
      continue;
    }
    const labelId = model.working[id] ?? null;
    if (!labelId) {
      skipped.push({ id, reason: "no-label" });
      continue;
    }
    items.push({
      id,
      labelId,
      revision: model.revision[id] || 0,
      attempt: prior && prior.status === "failed" ? (prior.attempts || 1) + 1 : 1,
    });
  }
  return { items, skipped, reused };
}

export function makeOpId(runId, wave, item) {
  return `${runId}:w${wave}:${item.id}:r${item.revision}:a${item.attempt}`;
}
