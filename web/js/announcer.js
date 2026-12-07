// announcer.js — aria-live 播报 + 轻量 toast，所有关键操作都有语音/视觉反馈。

export function createAnnouncer(liveEl, toastEl) {
  let toastTimer = null;

  function announce(message, level = "polite") {
    if (liveEl) {
      liveEl.setAttribute("aria-live", level === "assertive" ? "assertive" : "polite");
      liveEl.textContent = "";
      // 下一帧再写入，保证相同消息连续触发时也会被辅助技术重新播报。
      requestAnimationFrame(() => {
        liveEl.textContent = message;
      });
    }
    if (toastEl) {
      toastEl.textContent = message;
      toastEl.hidden = false;
      toastEl.dataset.level = level;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastEl.hidden = true;
      }, 3600);
    }
  }

  return { announce };
}
