window.RM = window.RM || {};

RM.branchLineHTML = function branchLineHTML(branch) {
  const stateClass = branch.state === "success" ? "success" : "failed";
  const title = `${RM.escapeHtml(branch.name || branch.branchId)} <span>${branch.state === "success" ? `成功 · ${branch.items ? branch.items.length : 0} 条` : "失败"}</span>`;
  let body = "";
  if (branch.state === "failed") {
    body = `<div class="branch-error">${RM.escapeHtml(branch.errorCode || "BRANCH_FAILED")} · ${RM.escapeHtml(branch.errorMessage || "")}</div>`;
  } else {
    const ids = (branch.items || []).map((item) => RM.escapeHtml(item.paragraphId)).join("、");
    body = `<div>${ids}</div>`;
  }
  return `<div class="branch-line ${stateClass}" data-testid="branch-${RM.escapeHtml(branch.branchId)}">
    <div class="branch-title">${title}</div>${body}
  </div>`;
};

RM.renderRunResults = function renderRunResults() {
  const run = RM.state.lastRetry || RM.state.lastRun;
  const okList = document.getElementById("okBranchList");
  const failList = document.getElementById("failBranchList");
  const failEmpty = document.getElementById("failEmpty");
  const retryButton = document.getElementById("retrySimBtn");
  const diffBody = document.getElementById("diffBody");
  if (!okList || !failList) return;
  const results = run ? run.results || [] : [];
  const success = results.filter((branch) => branch.state === "success");
  const failed = results.filter((branch) => branch.state === "failed");
  okList.innerHTML = success.map(RM.branchLineHTML).join("");
  failList.innerHTML = failed.map(RM.branchLineHTML).join("");
  if (failEmpty) failEmpty.hidden = failed.length > 0;
  if (retryButton) retryButton.hidden = !(run && failed.length > 0);
  if (diffBody) {
    const differences = run && run.differences ? run.differences : [];
    diffBody.innerHTML = differences.map((difference) => `
      <tr>
        <td><strong>${RM.escapeHtml(difference.paragraphId)}</strong></td>
        <td>${RM.escapeHtml(difference.chapterId || "")}</td>
        <td><div class="diff-values">${(difference.values || []).map((value) => {
          const meta = RM.STATUS[value.status] || RM.STATUS.unmarked;
          return `<span class="value-pill ${meta.badge}">${RM.escapeHtml(value.branchId)} · ${RM.escapeHtml(meta.label)}</span>`;
        }).join("")}</div></td>
      </tr>
    `).join("");
  }
};

RM.renderConflicts = function renderConflicts() {
  const root = document.getElementById("conflictList");
  if (!root) return;
  const conflicts = RM.state.conflicts || [];
  if (conflicts.length === 0) {
    root.innerHTML = '<div class="empty-note">暂无合并冲突。</div>';
    return;
  }
  root.innerHTML = conflicts.map((conflict) => {
    const baseStatus = conflict.base ? RM.STATUS[conflict.base.status]?.label || conflict.base.status : "未标记";
    const editorStatus = RM.STATUS[conflict.editor.status]?.label || conflict.editor.status;
    const incomingStatus = RM.STATUS[conflict.incoming.status]?.label || conflict.incoming.status;
    const actions = conflict.resolved
      ? `<span class="resolved-tag">已处理：${conflict.resolution === "editor" ? "保留编辑内容" : "采用后台值"}</span>`
      : `<div class="conflict-actions">
          <button type="button" class="btn small primary" data-act="resolve-conflict" data-id="${RM.escapeHtml(conflict.id)}" data-choice="editor" data-testid="resolve-editor-${RM.escapeHtml(conflict.id)}">保留编辑内容</button>
          <button type="button" class="btn small" data-act="resolve-conflict" data-id="${RM.escapeHtml(conflict.id)}" data-choice="background" data-testid="resolve-background-${RM.escapeHtml(conflict.id)}">采用后台值</button>
        </div>`;
    return `
      <div class="conflict-item" data-testid="conflict-${RM.escapeHtml(conflict.id)}">
        <div class="conflict-head"><span>${RM.escapeHtml(conflict.paragraphId)}</span><span>${RM.escapeHtml(conflict.reason)}</span></div>
        <div class="three-way">
          <div>基线：${RM.escapeHtml(baseStatus)}${conflict.base && conflict.base.note ? " · " + RM.escapeHtml(conflict.base.note) : ""}</div>
          <div>编辑中：${RM.escapeHtml(editorStatus)} · ${RM.escapeHtml(conflict.editor.note || "未填写备注")}</div>
          <div>后台到达：${RM.escapeHtml(incomingStatus)} · ${RM.escapeHtml(conflict.incoming.note || "")}</div>
        </div>
        ${actions}
      </div>`;
  }).join("");
};

RM.renderCheckpoints = function renderCheckpoints() {
  const list = document.getElementById("checkpointList");
  const rollbackList = document.getElementById("rollbackList");
  if (list) {
    const checkpoints = RM.state.checkpoints || [];
    list.innerHTML = checkpoints.length ? checkpoints.map((checkpoint) => `
      <div class="checkpoint-item" data-testid="checkpoint-${RM.escapeHtml(checkpoint.id)}">
        <div class="checkpoint-head">
          <span>${RM.escapeHtml(checkpoint.label)}</span>
          <span>${new Date(checkpoint.createdAt).toLocaleString("zh-CN", { hour12: false })}</span>
        </div>
        <div>修订 ${checkpoint.revision} · 快照 ${(checkpoint.marks || []).length} 条标记 · 待确认 ${(checkpoint.pending || []).length} 条</div>
        <button type="button" class="btn small" data-act="rollback-checkpoint" data-id="${RM.escapeHtml(checkpoint.id)}">回退到此检查点</button>
      </div>
    `).join("") : '<div class="empty-note">还没有检查点。</div>';
  }
  if (rollbackList) {
    const rollbacks = RM.state.rollbacks || [];
    rollbackList.innerHTML = rollbacks.slice(-3).reverse().map((record) => `
      <div class="rollback-record">回退记录 ${RM.escapeHtml(record.id)}：${RM.escapeHtml(record.label)} → ${RM.escapeHtml(record.checkpointId)}（${new Date(record.at).toLocaleString("zh-CN", { hour12: false })}）</div>
    `).join("");
  }
};

RM.renderRemap = function renderRemap() {
  const root = document.getElementById("remapReport");
  if (!root) return;
  const report = RM.state.remapReport;
  if (!report) {
    root.innerHTML = '<div class="empty-note">导入旧版标记后，这里会展示保留、指纹重定位、无法定位和新增四类结果。</div>';
    return;
  }
  const itemHTML = (report.items || []).map((item) => `
    <div class="remap-item">
      <strong>${RM.escapeHtml(item.legacyId || item.paragraphId || item.fromId)}</strong>
      → ${RM.escapeHtml(item.toId || item.paragraphId || "待确认")} · ${RM.escapeHtml(item.reason || item.kind)}
    </div>
  `).join("");
  root.innerHTML = `
    <div class="remap-summary">
      <span class="remap-pill remap-kept">身份保留 ${report.kept || 0}</span>
      <span class="remap-pill remap-remapped">指纹重定位 ${report.remapped || 0} 条</span>
      <span class="remap-pill remap-orphaned">无法定位 ${report.orphaned || 0}</span>
      <span class="remap-pill remap-new">新段落 ${report.new || 0}</span>
    </div>
    <div class="remap-items">${itemHTML}</div>
  `;
};

RM.renderPending = function renderPending() {
  const list = document.getElementById("pendingList");
  const count = document.getElementById("pendingCount");
  const items = (RM.state.data && RM.state.data.pending) || [];
  if (count) count.textContent = String(items.length);
  if (!list) return;
  if (items.length === 0) {
    list.innerHTML = '<div class="empty-note">所有标记都能定位到当前段落。</div>';
    return;
  }
  list.innerHTML = items.map((item) => {
    const meta = RM.STATUS[item.status] || RM.STATUS.review;
    const candidates = (item.candidates || []).map((candidate) => `
      <button type="button" class="btn small" data-act="attach-pending" data-id="${RM.escapeHtml(item.id)}" data-target="${RM.escapeHtml(candidate.paragraphId)}">
        附着到 ${RM.escapeHtml(candidate.paragraphId)}
      </button>`).join("");
    return `
      <div class="pending-item" data-testid="pending-item-${RM.escapeHtml(item.id)}">
        <div class="pending-head">
          <span>${RM.escapeHtml(item.paragraphId)}</span>
          <span class="badge ${meta.badge}">${meta.label}</span>
        </div>
        <div>${RM.escapeHtml(item.source ? item.source.label || item.source.kind : "未知来源")} · ${RM.escapeHtml(item.reason)}</div>
        ${item.preview ? `<div class="panel-note">${RM.escapeHtml(item.preview)}</div>` : ""}
        <div class="pending-candidates">${candidates}</div>
        <div class="pending-actions">
          <button type="button" class="btn small danger" data-act="discard-pending" data-id="${RM.escapeHtml(item.id)}">废弃标记</button>
        </div>
      </div>`;
  }).join("");
};

RM.renderPanels = function renderPanels() {
  RM.renderRunResults();
  RM.renderConflicts();
  RM.renderCheckpoints();
  RM.renderRemap();
  RM.renderPending();
};
