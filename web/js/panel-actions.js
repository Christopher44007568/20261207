window.RM = window.RM || {};

RM.runSimulator = async function runSimulator() {
  const button = document.getElementById("runSimBtn");
  if (button) button.disabled = true;
  try {
    const result = await RM.api.runSimulator();
    RM.state.lastRun = result.run;
    RM.state.lastRetry = null;
    RM.renderPanels();
    await RM.refreshState();
    const success = (result.successBranches || []).length;
    const failed = (result.failedBranches || []).length;
    RM.toast(`并发模拟完成：成功分支 ${success} 个，失败分支 ${failed} 个`, failed ? "error" : "success");
  } catch (error) {
    RM.toast(`模拟失败：${error.message}`, "error");
  } finally {
    if (button) button.disabled = false;
  }
};

RM.retryFailedBranches = async function retryFailedBranches() {
  const button = document.getElementById("retrySimBtn");
  if (button) button.disabled = true;
  try {
    let parentID = RM.state.lastRun && RM.state.lastRun.id;
    if (!parentID) {
      const runs = await RM.api.listRuns();
      const latest = (runs.runs || []).at(-1);
      parentID = latest ? latest.id : "";
    }
    if (!parentID) {
      RM.toast("请先运行并发模拟", "error");
      return;
    }
    const result = await RM.api.retryRun(parentID);
    RM.state.lastRetry = result.run;
    RM.renderPanels();
    await RM.refreshState();
    const failed = (result.failedBranches || []).length;
    RM.toast(failed === 0 ? "失败分支已全部补做成功" : `仍有 ${failed} 个失败分支`, failed ? "error" : "success");
  } catch (error) {
    RM.toast(`重试失败：${error.message}`, "error");
  } finally {
    if (button) button.disabled = false;
  }
};

RM.mergeProbe = async function mergeProbe() {
  const button = document.getElementById("mergeProbeBtn");
  if (button) button.disabled = true;
  try {
    const paragraphID = "p-ch1-02";
    const current = RM.state.drafts[paragraphID] || { status: "review", note: "" };
    const editorNote = "我的编辑";
    RM.setDraft(paragraphID, current.status || "review", editorNote);
    const sessionID = await RM.ensureSession();
    const result = await RM.api.mergeProbe({
      sessionId: sessionID,
      paragraphId: paragraphID,
      editor: { status: RM.state.drafts[paragraphID].status, note: editorNote },
      incoming: {
        status: "skipped",
        note: "后台合并到达的跳读结果",
        source: { kind: "background-merge", ref: "merge-probe", label: "后台合并" }
      }
    });
    RM.state.conflicts = result.conflicts || [result.conflict].filter(Boolean);
    RM.renderAll();
    RM.toast("后台合并已生成三方冲突证据，正在编辑的草稿没有被覆盖");
  } catch (error) {
    RM.toast(`合并探测失败：${error.message}`, "error");
  } finally {
    if (button) button.disabled = false;
  }
};

RM.createCheckpoint = async function createCheckpoint() {
  const input = document.getElementById("checkpointLabel");
  const label = input ? input.value.trim() : "";
  try {
    const result = await RM.api.createCheckpoint(label || `检查点 ${new Date().toLocaleString("zh-CN", { hour12: false })}`);
    RM.state.checkpoints = result.checkpoints || [];
    if (input) input.value = "";
    RM.renderPanels();
    RM.toast("检查点已创建", "success");
  } catch (error) {
    RM.toast(`创建检查点失败：${error.message}`, "error");
  }
};

RM.importLegacy = async function importLegacy() {
  const button = document.getElementById("importLegacyBtn");
  if (button) button.disabled = true;
  try {
    const result = await RM.api.importLegacy();
    RM.state.remapReport = result.report;
    await RM.refreshState();
    RM.toast(`旧版导入完成：指纹重定位 ${result.report.remapped} 条，待确认 ${result.report.orphaned} 条`, "success");
  } catch (error) {
    RM.toast(`旧版导入失败：${error.message}`, "error");
  } finally {
    if (button) button.disabled = false;
  }
};

RM.handlePanelAction = async function handlePanelAction(action, button) {
  if (action === "resolve-conflict") {
    try {
      await RM.api.resolveConflict(button.dataset.id, button.dataset.choice);
      await RM.refreshState();
      RM.toast(button.dataset.choice === "editor" ? "已保留编辑中的草稿内容" : "已采用后台合并值", "success");
    } catch (error) {
      RM.toast(`冲突处理失败：${error.message}`, "error");
    }
    return;
  }
  if (action === "rollback-checkpoint") {
    try {
      const result = await RM.api.rollbackCheckpoint(button.dataset.id);
      RM.state.checkpoints = result.checkpoints || [];
      RM.state.rollbacks = result.rollbacks || [];
      await RM.refreshState();
      RM.toast(`已回退到检查点「${result.checkpoint.label}」，历史标记保留来源`, "success");
    } catch (error) {
      RM.toast(`回退失败：${error.message}`, "error");
    }
    return;
  }
  if (action === "attach-pending") {
    try {
      await RM.api.resolvePending(button.dataset.id, "attach", button.dataset.target);
      await RM.refreshState();
      RM.toast(`标记已附着到 ${button.dataset.target}`, "success");
    } catch (error) {
      RM.toast(`附着失败：${error.message}`, "error");
    }
    return;
  }
  if (action === "discard-pending") {
    try {
      await RM.api.resolvePending(button.dataset.id, "discard", "");
      await RM.refreshState();
      RM.toast("待确认标记已废弃");
    } catch (error) {
      RM.toast(`废弃失败：${error.message}`, "error");
    }
  }
};

RM.bindPanelButtons = function bindPanelButtons() {
  document.getElementById("runSimBtn").addEventListener("click", RM.runSimulator);
  document.getElementById("retrySimBtn").addEventListener("click", RM.retryFailedBranches);
  document.getElementById("mergeProbeBtn").addEventListener("click", RM.mergeProbe);
  document.getElementById("createCheckpointBtn").addEventListener("click", RM.createCheckpoint);
  document.getElementById("importLegacyBtn").addEventListener("click", RM.importLegacy);
};
