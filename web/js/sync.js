// 同步引擎：把工作视图的数据镜像到只读同步视图。
// 前置条件不足的条目会被暂停并给出原因；缺少依据的字段绝不填入假值。

// 前置条件：同步视图要求条目具备受理人与工时。
export function checkPreconditions(item) {
  const reasons = [];
  if (!item.assignee) reasons.push("缺少受理人");
  if (!item.estimate || item.estimate <= 0) reasons.push("缺少工时");
  return reasons;
}

// 计算同步结果：{ synced: [...], paused: [{item, reasons}] }
export function computeSync(model) {
  const synced = [];
  const paused = [];
  for (const it of model.items.values()) {
    const reasons = checkPreconditions(it);
    if (reasons.length > 0) {
      paused.push({ item: it, reasons });
    } else {
      // 只拷贝有依据的字段，不生成任何占位假值。
      synced.push({
        id: it.id,
        groupId: it.groupId,
        label: it.label,
        type: it.type,
        assignee: it.assignee,
        estimate: it.estimate,
        order: it.order,
      });
    }
  }
  synced.sort((a, b) =>
    a.groupId === b.groupId
      ? a.order - b.order || (a.id < b.id ? -1 : 1)
      : a.groupId < b.groupId
        ? -1
        : 1
  );
  return { synced, paused };
}

export function renderSyncView(model, boardEl, pausedEl) {
  const { synced, paused } = computeSync(model);
  boardEl.textContent = "";
  for (const g of model.groups) {
    const section = document.createElement("div");
    section.className = "group";
    const h = document.createElement("h3");
    h.textContent = g.title;
    const ul = document.createElement("ul");
    for (const it of synced.filter((s) => s.groupId === g.id)) {
      const li = document.createElement("li");
      li.className = "item";
      li.dataset.itemId = it.id;
      const label = document.createElement("span");
      label.textContent = it.label;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = `${it.assignee} · ${it.estimate}h`;
      li.append(label, meta);
      ul.append(li);
    }
    section.append(h, ul);
    boardEl.append(section);
  }
  pausedEl.textContent = "";
  for (const { item, reasons } of paused) {
    const li = document.createElement("li");
    li.textContent = `「${item.label}」已暂停同步：${reasons.join("、")}`;
    pausedEl.append(li);
  }
}
