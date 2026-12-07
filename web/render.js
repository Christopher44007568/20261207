const STATUS_TEXT = {
  queued: "等待中",
  running: "重放中",
  succeeded: "已确认",
  failed: "失败",
  paused: "已暂停",
  discarded: "已放弃",
  stale: "已失效",
  blocked: "已阻塞",
};

const GROUP_STATUS_TEXT = {
  active: "进行中",
  paused: "已暂停",
  discarded: "已放弃",
  completed: "已完成",
};

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

export function formatTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function renderDiskPill(state, pill, text) {
  const disk = state?.disk;
  pill.classList.remove("ok", "bad");
  if (disk?.synced && disk.path && disk.sha256) {
    pill.querySelector(".dot").classList.add("ok");
    text.textContent = `已真实落盘 · ${disk.bytes} B · ${disk.sha256.slice(0, 10)}`;
    pill.title = `${disk.path}\nSHA256 ${disk.sha256}\n${formatTime(disk.savedAt)}`;
  } else {
    pill.querySelector(".dot").classList.add("bad");
    text.textContent = "尚未取得磁盘落盘回执";
  }
}

export function renderCheckpoint(state, card, text) {
  const cp = state?.checkpoint || {};
  text.textContent = cp.lastOperationId
    ? `最后确认：${cp.lastOperationId} · sequence ${cp.lastSequence}`
    : "尚未确认任何操作";
  card.replaceChildren();
  const rows = [
    ["最后操作", cp.lastOperationId || "—"],
    ["所属分支", cp.lastGroupID || "—"],
    ["确认时间", formatTime(cp.confirmedAt)],
    ["状态文件", state?.disk?.path || "—"],
  ];
  for (const [label, value] of rows) {
    const row = el("div");
    row.append(el("span", null, label), el("code", null, value));
    card.append(row);
  }
  const cursors = Object.entries(cp.cursors || {});
  if (cursors.length) {
    card.append(el("div", null, "分支游标"));
    for (const [groupId, cursor] of cursors) {
      const row = el("div");
      row.append(el("span", null, groupId), el("code", null, `${cursor.operationId}@${cursor.version ?? "?"}`));
      row.title = formatTime(cursor.confirmedAt);
      card.append(row);
    }
  }
}

export function renderGroups(container, state, onAction) {
  container.replaceChildren();
  const operations = state?.operations || [];
  const groups = state?.groups || {};
  const groupOrder = [...new Set(operations.map((op) => op.groupId))].sort((a, b) => {
    const sa = Math.min(...operations.filter((op) => op.groupId === a).map((op) => op.sequence));
    const sb = Math.min(...operations.filter((op) => op.groupId === b).map((op) => op.sequence));
    return sa - sb || a.localeCompare(b);
  });

  if (!groupOrder.length) {
    container.append(el("p", "muted", "队列为空，可通过上方表单加入操作。"));
    return;
  }

  for (const groupId of groupOrder) {
    const group = groups[groupId] || { id: groupId, name: groupId, status: "active" };
    const ops = operations.filter((op) => op.groupId === groupId).sort((a, b) => a.sequence - b.sequence);
    const card = el("article", "group-card");
    const head = el("div", "group-head");
    const title = el("div", "group-title");
    title.append(el("strong", null, group.name || group.id));
    title.append(el("span", "group-id", group.id));
    title.append(statusBadge(group.status, GROUP_STATUS_TEXT));
    const actions = el("div", "group-actions");
    if (group.status === "active") {
      actions.append(actionButton("暂停组", "group-pause", { group: groupId }));
    }
    if (group.status === "paused") {
      actions.append(actionButton("恢复组", "group-resume", { group: groupId }));
    }
    if (group.status !== "discarded") {
      actions.append(actionButton("放弃组", "group-discard", { group: groupId }, "danger"));
    }
    head.append(title, actions);
    card.append(head);

    const list = el("ul", "op-list");
    for (const op of ops) list.append(renderOperation(op, onAction));
    card.append(list);
    container.append(card);
  }
}

function renderOperation(op, onAction) {
  const item = el("li", "op-item");
  const main = el("div", "op-main");
  const kind = el("span", `kind ${op.kind}`, op.kind);
  const body = el("div");
  const titleRow = el("div");
  titleRow.append(el("span", "op-title", op.name || `${op.kind} ${op.recordId}`));
  titleRow.append(statusBadge(op.status, STATUS_TEXT[op.status] || op.status));
  const meta = el("div", "op-meta",
    `${op.recordId} · base v${op.baseVersion} · seq ${op.sequence} · attempts ${op.attempts}` +
    (op.dependencies?.length ? ` · deps ${op.dependencies.join(", ")}` : ""));
  body.append(titleRow, meta);
  if (op.LastError) {
    const failure = el("div", "failure");
    failure.textContent = `${op.LastError.code}：${op.LastError.message}` +
      (op.LastError.currentVersion ? `（当前版本 v${op.LastError.currentVersion}）` : "") +
      ` · ${formatTime(op.LastError.at)}`;
    body.append(failure);
  }
  if (op.receipt) {
    const receipt = el("div", "receipt",
      `回执 ${op.receipt.operationId} → record v${op.receipt.version}` +
      (op.receipt.duplicate ? " · 身份去重命中，未重复写入" : " · 首次确认"));
    body.append(receipt);
  }

  const actions = el("div", "op-actions");
  const button = (label, action, extra = {}, cls = "") => {
    const btn = el("button", cls, label);
    btn.type = "button";
    btn.dataset.action = action;
    btn.dataset.id = op.id;
    Object.assign(btn.dataset, extra);
    actions.append(btn);
  };
  if (op.status === "queued" || op.status === "failed" || op.status === "blocked" || op.status === "running") {
    button("暂停", "op-pause");
  }
  if (op.status === "paused") button("恢复", "op-resume");
  if (op.status === "failed" || op.status === "blocked") {
    button("重试", "op-retry", {}, "primary");
    if (op.kind !== "create") button("版本对齐", "op-rebase");
  }
  const terminalStatuses = ["succeeded", "stale", "discarded"];
  if (!terminalStatuses.includes(op.status)) {
    button("放弃", "op-discard", {}, "danger");
  }
  main.append(kind, body, actions);
  item.append(main);
  return item;
}

function actionButton(label, action, extra, cls = "") {
  const btn = el("button", `small ${cls}`, label);
  btn.type = "button";
  btn.dataset.action = action;
  for (const [key, value] of Object.entries(extra)) btn.dataset[key] = value;
  return btn;
}

function statusBadge(status, text) {
  return el("span", `badge ${status}`, text || status);
}

export function renderAudit(container, events) {
  container.replaceChildren();
  const sorted = [...(events || [])].reverse();
  for (const ev of sorted.slice(0, 120)) {
    const li = el("li", ev.kind === "stage.late_result" ? "late" : ev.kind === "stage.unmounted" ? "unmount" : "");
    const head = el("div");
    head.append(el("span", "audit-time", formatTime(ev.at)));
    head.append(el("span", "audit-kind", ev.kind));
    head.append(document.createTextNode(ev.message || ""));
    li.append(head);
    const detailParts = [];
    if (ev.entryId) detailParts.push(`entry=${ev.entryId}`);
    if (ev.stageId) detailParts.push(`stage=${ev.stageId}`);
    if (ev.operationId) detailParts.push(`op=${ev.operationId}`);
    if (detailParts.length) li.append(el("div", "audit-time", detailParts.join(" · ")));
    container.append(li);
  }
}
