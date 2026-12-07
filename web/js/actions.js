window.RM = window.RM || {};

RM.refreshState = async function refreshState() {
  const state = await RM.api.getState();
  RM.state.data = state;
  RM.state.conflicts = state.conflicts || [];
  RM.state.checkpoints = state.checkpoints || [];
  RM.state.rollbacks = state.rollbacks || [];
  const statusNode = document.getElementById("serverStatus");
  if (statusNode) {
    statusNode.classList.remove("offline");
    statusNode.classList.add("online");
    statusNode.textContent = "服务在线";
  }
  RM.renderAll();
  return state;
};

RM.ensureSession = async function ensureSession() {
  const session = await RM.api.beginSession();
  RM.saveSessionID(session.session.id);
  return session.session.id;
};

RM.syncDraftsToSession = async function syncDraftsToSession() {
  const sessionID = await RM.ensureSession();
  for (const [paragraphID, draft] of Object.entries(RM.state.drafts)) {
    await RM.api.touchDraft(sessionID, paragraphID, draft.status, draft.note || "");
  }
  return sessionID;
};

RM.setDraft = function setDraft(paragraphID, status, note) {
  const previous = RM.state.drafts[paragraphID] || {};
  RM.state.drafts[paragraphID] = {
    status,
    note: note === undefined ? previous.note || "" : note,
    updatedAt: new Date().toISOString()
  };
  RM.saveDrafts();
};

RM.handleDocumentAction = async function handleDocumentAction(action, button) {
  if (action === "mark") {
    const paragraphID = button.dataset.id;
    const status = button.dataset.status;
    RM.setDraft(paragraphID, status);
    RM.renderChrome();
    try {
      const sessionID = await RM.ensureSession();
      const draft = RM.state.drafts[paragraphID];
      await RM.api.touchDraft(sessionID, paragraphID, draft.status, draft.note || "");
    } catch (error) {
      RM.toast(`草稿已保留在浏览器，服务端同步失败：${error.message}`, "error");
    }
    return;
  }

  if (action === "insert-toggle") {
    const row = button.closest(".para-row");
    const form = row && row.querySelector(".insert-form");
    if (!form) return;
    form.hidden = !form.hidden;
    if (!form.hidden) {
      const input = form.querySelector("[data-insert-text]");
      if (input) input.focus();
    }
    return;
  }

  if (action === "insert-cancel") {
    const form = button.closest(".insert-form");
    if (form) form.hidden = true;
    return;
  }

  if (action === "insert-confirm") {
    const row = button.closest(".para-row");
    const form = row && row.querySelector(".insert-form");
    const input = form && form.querySelector("[data-insert-text]");
    const text = input ? input.value.trim() : "";
    const afterParagraphID = button.dataset.id;
    const chapterID = row ? row.dataset.chapter : "";
    if (!text) {
      RM.toast("请输入新段落正文", "error");
      return;
    }
    button.disabled = true;
    try {
      await RM.api.editDocument([{ type: "insert", chapterId: chapterID, afterParagraphId: afterParagraphID, text }]);
      RM.toast("新段落已插入，既有标记按段落身份保留", "success");
      await RM.refreshState();
    } catch (error) {
      RM.toast(`插入失败：${error.message}`, "error");
      button.disabled = false;
    }
    return;
  }

  if (action === "delete") {
    const paragraphID = button.dataset.id;
    if (!window.confirm(`确认删除段落 ${paragraphID}？带有标记的段落会进入待确认区。`)) return;
    button.disabled = true;
    try {
      await RM.api.deleteParagraph(paragraphID);
      delete RM.state.drafts[paragraphID];
      RM.saveDrafts();
      RM.toast("段落已删除，无法定位的标记已进入待确认区", "success");
      await RM.refreshState();
    } catch (error) {
      RM.toast(`删除失败：${error.message}`, "error");
      button.disabled = false;
    }
  }
};

RM.commitDrafts = async function commitDrafts() {
  const commitButton = document.getElementById("commitDraftsBtn");
  if (RM.draftCount() === 0) return;
  if (commitButton) commitButton.disabled = true;
  try {
    const sessionID = await RM.syncDraftsToSession();
    const result = await RM.api.commitSession(sessionID);
    RM.state.drafts = {};
    RM.saveDrafts();
    await RM.refreshState();
    RM.toast(`已通过编辑会话提交 ${result.committed} 条标记`, "success");
  } catch (error) {
    RM.toast(`提交失败：${error.message}`, "error");
  } finally {
    if (commitButton) commitButton.disabled = false;
  }
};

RM.discardDrafts = async function discardDrafts() {
  const sessionID = RM.state.sessionId;
  const ids = Object.keys(RM.state.drafts);
  RM.state.drafts = {};
  RM.saveDrafts();
  RM.renderChrome();
  if (sessionID) {
    for (const paragraphID of ids) {
      try {
        await RM.api.discardDraft(sessionID, paragraphID);
      } catch (_) {}
    }
  }
  RM.toast("未提交草稿已清空");
};

RM.initActions = function initActions() {
  document.addEventListener("click", async (event) => {
    const actionNode = event.target.closest("[data-act]");
    if (!actionNode) return;
    const action = actionNode.dataset.act;
    if (["mark", "delete", "insert-toggle", "insert-confirm", "insert-cancel"].includes(action)) {
      await RM.handleDocumentAction(action, actionNode);
    } else if (typeof RM.handlePanelAction === "function") {
      await RM.handlePanelAction(action, actionNode);
    }
  });

  document.getElementById("filterTabs").addEventListener("click", (event) => {
    const tab = event.target.closest(".tab[data-filter]");
    if (!tab) return;
    RM.state.filterStatus = tab.dataset.filter;
    RM.renderChrome();
  });

  document.getElementById("chapterFilter").addEventListener("change", (event) => {
    RM.state.chapter = event.target.value;
    RM.renderDocument();
    RM.renderFilterCounts();
  });

  document.getElementById("commitDraftsBtn").addEventListener("click", RM.commitDrafts);
  document.getElementById("discardDraftsBtn").addEventListener("click", RM.discardDrafts);

  if (typeof RM.bindPanelButtons === "function") RM.bindPanelButtons();
};
