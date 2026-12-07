import { api, fetchAudit, fetchState, postControl } from "./api.js";
import {
  renderAudit,
  renderCheckpoint,
  renderDiskPill,
  renderGroups,
} from "./render.js";
import { canShowStageComplete } from "./stage.js";
import { initStageLab } from "./stage-lab.js";

const refs = {
  diskPill: document.querySelector("#diskPill"),
  diskText: document.querySelector("#diskText"),
  checkpointText: document.querySelector("#checkpointText"),
  checkpointCard: document.querySelector("#checkpointCard"),
  groups: document.querySelector("#groups"),
  auditList: document.querySelector("#auditList"),
  completion: document.querySelector("#completionBanner"),
  toast: document.querySelector("#toast"),
  replayBtn: document.querySelector("#replayBtn"),
  refreshBtn: document.querySelector("#refreshBtn"),
  auditRefreshBtn: document.querySelector("#auditRefreshBtn"),
  addForm: document.querySelector("#addForm"),
  stageRoot: document.querySelector(".stage-lab"),
};

const mainStageId = `stage-console-${crypto.randomUUID ? crypto.randomUUID() : Date.now()}`;
let toastTimer = null;

function toast(message, isError = false) {
  refs.toast.textContent = message;
  refs.toast.classList.toggle("error", isError);
  refs.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => refs.toast.classList.add("hidden"), 3600);
}

function showCompletion(kind, message) {
  refs.completion.className = `completion ${kind}`;
  refs.completion.textContent = message;
}

async function loadAudit() {
  try {
    const events = await fetchAudit(200);
    renderAudit(refs.auditList, events);
  } catch (error) {
    console.error(error);
  }
}

async function loadAll() {
  const state = await fetchState();
  renderDiskPill(state, refs.diskPill, refs.diskText);
  renderCheckpoint(state, refs.checkpointCard, refs.checkpointText);
  renderGroups(refs.groups, state);
  await loadAudit();
  return state;
}

async function runReplay() {
  refs.replayBtn.disabled = true;
  showCompletion("warn", "正在按依赖顺序重放；每个状态变更都会原子写入队列快照…");
  try {
    const summary = await api("/api/queue/replay", {
      method: "POST",
      body: { retryFailed: true, entryId: "console", stageId: mainStageId },
    });
    if (canShowStageComplete(summary)) {
      const orderText = summary.runOrder.length ? summary.runOrder.join(" → ") : "队列已是最新，没有待重放操作";
      showCompletion("ok", `离线变环节完成：${orderText}。快照已 fsync 落盘：${summary.disk.path}（${summary.disk.sha256.slice(0, 16)}）。`);
    } else if (summary.remaining > 0) {
      showCompletion("bad", `本轮重放结束但仍有 ${summary.remaining} 个等待/失败/阻塞操作；失败原因已恢复，可重试或版本对齐。`);
    } else {
      showCompletion("warn", `重放已结束，persisted=${summary.persisted}；请检查暂停、放弃或失效分支。`);
    }
    await loadAll();
  } catch (error) {
    showCompletion("bad", `重放失败：${error.message}`);
    toast(error.message, true);
    await loadAll();
  } finally {
    refs.replayBtn.disabled = false;
  }
}

refs.replayBtn.addEventListener("click", runReplay);
refs.refreshBtn.addEventListener("click", () => {
  loadAll().then(() => toast("队列状态与审计已刷新")).catch((error) => toast(error.message, true));
});
refs.auditRefreshBtn.addEventListener("click", () => loadAudit().then(() => toast("审计已刷新")));

refs.addForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(refs.addForm);
  let fields = {};
  const fieldsRaw = String(form.get("fields") || "").trim();
  if (fieldsRaw) {
    try {
      fields = JSON.parse(fieldsRaw);
    } catch (error) {
      toast(`字段 JSON 无效：${error.message}`, true);
      return;
    }
  }
  const body = {
    id: String(form.get("id") || "").trim(),
    groupId: String(form.get("groupId") || "").trim(),
    recordId: String(form.get("recordId") || "").trim(),
    kind: String(form.get("kind")),
    baseVersion: Number(form.get("baseVersion") || 0),
    fields,
  };
  try {
    await api("/api/operations", { method: "POST", body });
    toast("操作已加入队列");
    refs.addForm.reset();
    refs.addForm.querySelector('[name="recordId"]').value = "rec-new-1";
    refs.addForm.querySelector('[name="fields"]').value = '{"name":"新记录"}';
    await loadAll();
  } catch (error) {
    toast(error.message, true);
  }
});

refs.groups.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const action = button.dataset.action;
  const id = button.dataset.id;
  const groupId = button.dataset.group;
  const dangerous = action.includes("discard");
  if (dangerous && !window.confirm(`确认放弃 ${id || groupId}？该分支的其他操作也会进入放弃/阻塞流程，不影响其他分支。`)) return;
  button.disabled = true;
  try {
    if (action === "group-pause") await postControl("/api/queue/pause", { groupIds: [groupId] });
    if (action === "group-resume") await postControl("/api/queue/resume", { groupIds: [groupId] });
    if (action === "group-discard") await postControl("/api/queue/discard", { groupIds: [groupId] });
    if (action === "op-pause") await postControl("/api/queue/pause", { operationIds: [id] });
    if (action === "op-resume") await postControl("/api/queue/resume", { operationIds: [id] });
    if (action === "op-discard") await postControl("/api/queue/discard", { operationIds: [id] });
    if (action === "op-retry") await api(`/api/operations/${encodeURIComponent(id)}/retry`, { method: "POST" });
    if (action === "op-rebase") await api(`/api/operations/${encodeURIComponent(id)}/rebase`, { method: "POST", body: {} });
    toast("控制指令已持久化");
    await loadAll();
  } catch (error) {
    toast(error.message, true);
    await loadAll();
  } finally {
    button.disabled = false;
  }
});

initStageLab(refs.stageRoot, {
  toast,
  onQueueChanged: () => loadAll().catch(console.error),
  onAuditChanged: () => loadAudit().catch(console.error),
});

window.addEventListener("pagehide", () => {
  const event = {
    kind: "stage.pagehide",
    entryId: "console",
    stageId: mainStageId,
    mounted: false,
    message: "页面刷新或关闭；队列快照已由服务端持久化，刷新后恢复",
  };
  const blob = new Blob([JSON.stringify(event)], { type: "application/json" });
  if (navigator.sendBeacon) navigator.sendBeacon("/api/audit/events", blob);
});

loadAll().catch((error) => toast(`加载队列失败：${error.message}`, true));
setInterval(() => {
  loadAudit().catch(() => {});
}, 4000);
