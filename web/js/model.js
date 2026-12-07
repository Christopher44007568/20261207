// 数据模型：稳定身份排序、事务化批量移动（单次撤销）、提交历史与版本恢复。

export class SortableModel extends EventTarget {
  constructor(snapshot) {
    super();
    this.load(snapshot);
  }

  load(snapshot) {
    this.groups = snapshot.groups.map((g) => ({ ...g }));
    this.items = new Map();
    for (const raw of snapshot.items) {
      this.items.set(raw.id, { ...raw });
    }
    this.undoStack = [];
    this.commits = [];
    this.commitSeq = 0;
    this.tx = null;
    this.recordCommit("初始加载");
    this.emit();
  }

  emit() {
    this.dispatchEvent(new CustomEvent("change"));
  }

  // 同一稳定身份排序：先按 order，再按稳定 id 字典序兜底，
  // 鼠标/触摸/键盘三种操作走同一条比较路径。
  static compareItems(a, b) {
    if (a.order !== b.order) return a.order - b.order;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  itemsOf(groupId) {
    return [...this.items.values()]
      .filter((it) => it.groupId === groupId)
      .sort(SortableModel.compareItems);
  }

  groupOf(groupId) {
    return this.groups.find((g) => g.id === groupId);
  }

  // 合法放置：所有待移动条目的类型都被目标分组接受。
  canDrop(itemIds, groupId) {
    const group = this.groupOf(groupId);
    if (!group) return false;
    return itemIds.every((id) => {
      const it = this.items.get(id);
      return it && group.accepts.includes(it.type);
    });
  }

  snapshotPlacements() {
    const placements = {};
    for (const it of this.items.values()) {
      placements[it.id] = { groupId: it.groupId, order: it.order };
    }
    return placements;
  }

  applyPlacements(placements) {
    for (const [id, p] of Object.entries(placements)) {
      const it = this.items.get(id);
      if (it) {
        it.groupId = p.groupId;
        it.order = p.order;
      }
    }
  }

  // 事务：begin 之后的所有移动在 commit 时合并为一个撤销条目。
  begin() {
    if (this.tx) throw new Error("transaction already open");
    this.tx = { before: this.snapshotPlacements() };
  }

  commit(label) {
    if (!this.tx) return;
    const after = this.snapshotPlacements();
    const changed = JSON.stringify(this.tx.before) !== JSON.stringify(after);
    if (changed) {
      this.undoStack.push({ label, before: this.tx.before, after });
      this.recordCommit(label);
    }
    this.tx = null;
    this.emit();
  }

  rollback() {
    if (!this.tx) return;
    this.applyPlacements(this.tx.before);
    this.tx = null;
    this.emit();
  }

  // 批量移动：在调用方开启的事务内执行，整体只产生一个撤销事务。
  move(itemIds, targetGroupId, targetIndex) {
    if (!this.canDrop(itemIds, targetGroupId)) return false;
    const moving = new Set(itemIds);
    const target = this.itemsOf(targetGroupId).filter((it) => !moving.has(it.id));
    const index = Math.max(0, Math.min(targetIndex, target.length));
    target.splice(index, 0, ...itemIds.map((id) => this.items.get(id)));
    target.forEach((it, i) => {
      it.groupId = targetGroupId;
      it.order = i;
    });
    // 其它分组重排 order，保持紧凑稳定。
    for (const g of this.groups) {
      if (g.id === targetGroupId) continue;
      this.itemsOf(g.id).forEach((it, i) => {
        it.order = i;
      });
    }
    return true;
  }

  undo() {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.applyPlacements(entry.before);
    this.recordCommit(`撤销：${entry.label}`);
    this.emit();
    return entry.label;
  }

  recordCommit(label) {
    this.commitSeq += 1;
    this.commits.push({
      seq: this.commitSeq,
      label,
      state: this.snapshotPlacements(),
    });
  }

  // 恢复旧版本前必须先比对后续提交：返回每条后续提交导致的差异描述。
  compareWithLaterCommits(seq) {
    const target = this.commits.find((c) => c.seq === seq);
    if (!target) return null;
    const later = this.commits.filter((c) => c.seq > seq);
    const diffs = [];
    let prev = target.state;
    for (const c of later) {
      for (const [id, p] of Object.entries(c.state)) {
        const before = prev[id];
        if (!before || before.groupId !== p.groupId || before.order !== p.order) {
          const it = this.items.get(id);
          diffs.push(
            `#${c.seq} ${c.label}：「${it ? it.label : id}」` +
              ` ${before ? before.groupId : "?"}/${before ? before.order : "?"} → ${p.groupId}/${p.order}`
          );
        }
      }
      prev = c.state;
    }
    return { target, laterCount: later.length, diffs };
  }

  // 应用恢复：本身也是一个可撤销事务。
  restore(seq) {
    const target = this.commits.find((c) => c.seq === seq);
    if (!target) return false;
    this.begin();
    this.applyPlacements(target.state);
    this.commit(`恢复版本 #${seq}`);
    return true;
  }
}
