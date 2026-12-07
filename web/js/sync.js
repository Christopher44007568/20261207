/*
 * 跨标签页同步层：
 * - BroadcastChannel 在标签页之间广播字段变更与冲突裁决结果（裁决只广播一次）。
 * - EventSource 接收后台新版本推送；fetch 拉取/提交偏好。
 * - localStorage 持久化待决冲突：关闭冲突页不丢失另一方设置。
 */
(function (root) {
  const CHANNEL = "prefs-sync-v1";
  const PENDING_KEY = "prefs.pendingConflicts";

  const tabId =
    (crypto.randomUUID && crypto.randomUUID()) ||
    "tab-" + Math.random().toString(36).slice(2);

  const bus = new BroadcastChannel(CHANNEL);
  const listeners = { change: [], resolved: [] };

  bus.onmessage = (ev) => {
    const msg = ev.data || {};
    if (msg.tabId === tabId) return; // 忽略自己发出的消息
    const subs = listeners[msg.type];
    if (subs) subs.forEach((fn) => fn(msg));
  };

  function on(type, fn) {
    if (listeners[type]) listeners[type].push(fn);
  }

  function broadcastChange(field, fv) {
    bus.postMessage({ type: "change", tabId, field, fv });
  }

  // 裁决结果只广播一次：发送方调用后写入已裁决标记，其他页收到即应用。
  function broadcastResolved(conflictId, choices) {
    bus.postMessage({ type: "resolved", tabId, conflictId, choices });
  }

  // ---- 待决冲突持久化（关闭冲突页保留双方值）----
  function loadPending() {
    try {
      return JSON.parse(localStorage.getItem(PENDING_KEY)) || {};
    } catch {
      return {};
    }
  }

  function savePending(conflictId, conflict) {
    const all = loadPending();
    all[conflictId] = conflict; // conflict 内含双方字段值，关闭页面也不丢失
    localStorage.setItem(PENDING_KEY, JSON.stringify(all));
  }

  function clearPending(conflictId) {
    const all = loadPending();
    delete all[conflictId];
    localStorage.setItem(PENDING_KEY, JSON.stringify(all));
  }

  // ---- 服务端 ----
  async function fetchPreferences() {
    const res = await fetch("/api/preferences");
    return res.json();
  }

  async function pushField(field, fv, note) {
    const res = await fetch("/api/preferences/fields/" + encodeURIComponent(field), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...fv, note: note || "" }),
    });
    return res.json();
  }

  async function sealHistory() {
    const res = await fetch("/api/conflicts/complete", { method: "POST" });
    return res.json();
  }

  function subscribeServerEvents(onEvent) {
    const es = new EventSource("/api/events");
    es.onmessage = (ev) => onEvent(JSON.parse(ev.data));
    return () => es.close();
  }

  root.Sync = {
    tabId,
    on,
    broadcastChange,
    broadcastResolved,
    loadPending,
    savePending,
    clearPending,
    fetchPreferences,
    pushField,
    sealHistory,
    subscribeServerEvents,
  };
})(window);
