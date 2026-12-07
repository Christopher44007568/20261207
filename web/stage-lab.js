import { api } from "./api.js";
import { StageController, canShowStageComplete } from "./stage.js";
import { el, formatTime } from "./render.js";

export function initStageLab(root, hooks = {}) {
  const cards = new Map();
  const auditSink = async (event) => {
    try {
      await api("/api/audit/events", { method: "POST", body: event });
      hooks.onAuditChanged?.();
    } catch (error) {
      console.error("persist stage audit failed", error);
      hooks.toast?.(`审计写入失败：${error.message}`, true);
    }
  };

  root.querySelectorAll("button[data-entry]").forEach((button) => {
    button.addEventListener("click", () => startEntry(button.dataset.entry, Number(button.dataset.delay || 0)));
  });
  const unmountAll = root.querySelector("#unmountAllStagesBtn");
  if (unmountAll) {
    unmountAll.addEventListener("click", () => {
      for (const stageId of [...cards.keys()]) void unmountStage(stageId, "卸载全部环节");
    });
  }

  async function startEntry(entryId, delayMs) {
    const stageId = `stage-${entryId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const controller = new StageController({ entryId, stageId, audit: auditSink });
    const card = el("article", "stage-card live");
    const title = el("h3", null, `${entryId} · ${stageId.slice(-8)}`);
    const status = el("div", "stage-status live", "环节已挂载，正在并行处理…");
    const detail = el("p", null, delayMs ? `将在 ${delayMs}ms 后返回延迟结果；可立即卸载。` : "正在调用 /api/queue/replay。");
    const unmountButton = el("button", "small danger", "卸载环节");
    unmountButton.type = "button";
    unmountButton.addEventListener("click", () => void unmountStage(stageId, "用户关闭入口卡片"));
    card.append(title, status, detail, unmountButton);
    root.querySelector("#stageCards").append(card);
    cards.set(stageId, { controller, card, status, detail, unmountButton });

    let result;
    try {
      if (delayMs > 0) {
        result = await new Promise((resolve) => {
          setTimeout(() => resolve({
            kind: "simulated_parallel_result",
            entryId,
            stageId,
            operationId: "late-demo-operation",
            version: 9,
            arrivedAt: new Date().toISOString(),
          }), delayMs);
        });
      } else {
        result = await api("/api/queue/replay", {
          method: "POST",
          body: { retryFailed: true, entryId, stageId },
        });
      }
      const outcome = await controller.handleResult(result);
      if (outcome.auditOnly) {
        card.classList.remove("live");
        card.classList.add("unmounted");
        status.className = "stage-status audit";
        status.textContent = "环节已卸载：晚到结果仅写入审计";
        detail.textContent = `审计事件 ${outcome.event?.id || ""}；界面状态未被该结果修改。`;
        unmountButton.disabled = true;
        hooks.onQueueChanged?.();
        return;
      }

      if (result?.runOrder) {
        if (canShowStageComplete(result)) {
          const completion = controller.markComplete(result);
          card.classList.remove("live");
          card.classList.add("done");
          status.className = "stage-status done";
          status.textContent = "环节完成：队列已稳定且状态真实落盘";
          detail.textContent = `磁盘 ${completion.completion.disk.sha256.slice(0, 12)} · ${formatTime(completion.completion.completedAt)} · 顺序 ${result.runOrder.join(" → ")}`;
        } else {
          status.className = "stage-status";
          status.textContent = "重放结果已接收，但仍有失败/阻塞或缺少落盘回执";
          detail.textContent = `remaining=${result.remaining ?? "?"} persisted=${result.persisted === true}`;
        }
        hooks.onQueueChanged?.();
      } else {
        status.className = "stage-status done";
        status.textContent = "结果已在挂载期间接收";
        detail.textContent = `结果类型：${result?.kind || "unknown"}；未触发完成徽章（无磁盘回执）。`;
      }
    } catch (error) {
      if (!controller.mounted) {
        await controller.handleResult({ error: error.message, code: error.code });
        return;
      }
      status.className = "stage-status audit";
      status.textContent = `环节处理失败：${error.message}`;
      hooks.toast?.(error.message, true);
      hooks.onQueueChanged?.();
    }
  }

  async function unmountStage(stageId, reason) {
    const item = cards.get(stageId);
    if (!item) return;
    const outcome = await item.controller.unmount(reason);
    if (!outcome.changed) return;
    item.card.classList.add("unmounted");
    item.card.classList.remove("live");
    item.status.className = "stage-status audit";
    item.status.textContent = "环节已卸载；后续结果只能进入审计";
    item.unmountButton.disabled = true;
    hooks.onAuditChanged?.();
  }
}
