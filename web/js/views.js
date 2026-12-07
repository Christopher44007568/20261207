// Renderers for the two synchronized manager views. Both consume the exact
// same snapshot; skipped items always show reason and source in either view.

const REASON_LABELS = {
  empty_content: '内容为空',
  missing_named_slot: '命名插槽缺失',
  duplicate_slot_name: '重复插槽名称',
  late_result_kept_final: '迟到结果，已沿用最终确认',
  replay_kept_final: '重放数据，已沿用最终确认',
  replay_original_unknown: '重放来源未知',
};

const STATUS_LABELS = {
  applied: '已应用',
  removed: '已移除',
  skipped: '已跳过',
  to_repair: '待修复',
  replayed: '已并入历史',
};

function reasonText(reason) {
  return REASON_LABELS[reason] || reason || '—';
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function renderSkippedList(items) {
  const wrap = el('ul', 'skipped-list');
  if (!items.length) {
    wrap.appendChild(el('li', 'empty-note', '无跳过项'));
    return wrap;
  }
  for (const item of items) {
    const li = el('li', 'skipped-item');
    li.append(
      el('strong', null, item.entry_id),
      el('span', 'badge badge-skipped', STATUS_LABELS[item.status] || item.status),
      el('span', 'reason', `原因：${reasonText(item.reason)}`),
      el('span', 'source', `来源：${item.source}`),
      el('span', 'slot', `插槽：${item.slot_name}`),
    );
    wrap.appendChild(li);
  }
  return wrap;
}

// Queue view: active decisions, repair queue and skipped reasons.
export function renderQueueView(container, snapshot, onRepair) {
  container.replaceChildren();
  container.appendChild(el('h3', null, '队列视图'));

  const active = el('section', 'panel');
  active.appendChild(el('h4', null, `当前确认（修订 ${snapshot.revision}）`));
  const activeList = el('ul');
  for (const slotName of snapshot.declared_slots) {
    const decision = snapshot.active[slotName];
    const li = el('li', 'decision');
    if (decision) {
      li.append(
        el('code', null, slotName),
        el('span', null, decision.content),
        el('span', 'meta', `层 ${decision.layer} · ${decision.entry_id}`),
      );
    } else {
      li.append(el('code', null, slotName), el('span', 'fallback-note', '显示回退内容'));
    }
    activeList.appendChild(li);
  }
  active.appendChild(activeList);
  container.appendChild(active);

  const repair = el('section', 'panel');
  repair.appendChild(el('h4', null, `待修复（${snapshot.to_repair.length}）`));
  const repairList = el('ul');
  for (const item of snapshot.to_repair) {
    const li = el('li', 'repair-item');
    const button = el('button', null, '确认采用');
    button.addEventListener('click', () => onRepair(item.entry_id));
    li.append(
      el('code', null, item.slot_name),
      el('span', null, item.content),
      el('span', 'reason', reasonText(item.reason)),
      button,
    );
    repairList.appendChild(li);
  }
  if (!snapshot.to_repair.length) {
    repairList.appendChild(el('li', 'empty-note', '无待修复项'));
  }
  repair.appendChild(repairList);
  container.appendChild(repair);

  const skipped = el('section', 'panel');
  skipped.appendChild(el('h4', null, '跳过项（含原因与来源）'));
  skipped.appendChild(renderSkippedList(snapshot.skipped));
  container.appendChild(skipped);
}

// History view: full timeline plus skipped items grouped by source. Both
// lists come from the same snapshot as the queue view.
export function renderHistoryView(container, snapshot) {
  container.replaceChildren();
  container.appendChild(el('h3', null, '历史视图'));

  const timeline = el('section', 'panel');
  timeline.appendChild(el('h4', null, `处理历史（修订 ${snapshot.revision}）`));
  const list = el('ul', 'history-list');
  for (const item of snapshot.history) {
    const li = el('li', 'history-item');
    li.append(
      el('code', null, item.entry_id),
      el('span', `badge badge-${item.status}`, STATUS_LABELS[item.status] || item.status),
      el('span', 'slot', `插槽：${item.slot_name}`),
      el('span', 'source', `来源：${item.source}`),
      el('span', 'reason', item.reason ? `原因：${reasonText(item.reason)}` : ''),
      el('span', 'meta', `出现 ${item.times_seen} 次`),
    );
    list.appendChild(li);
  }
  timeline.appendChild(list);
  container.appendChild(timeline);

  const skipped = el('section', 'panel');
  skipped.appendChild(el('h4', null, '跳过项复核（与队列视图同源）'));
  skipped.appendChild(renderSkippedList(snapshot.skipped));
  container.appendChild(skipped);
}
