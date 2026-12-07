export async function requestJSON(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(payload?.message || `请求失败 (${response.status})`);
    error.code = payload?.error || "request_failed";
    error.status = response.status;
    throw error;
  }
  return payload;
}

export const api = {
  scenarios() {
    return requestJSON("/api/scenarios");
  },
  selectScenario(scenarioId) {
    return requestJSON("/api/scenarios/select", {
      method: "POST",
      body: JSON.stringify({ scenarioId }),
    });
  },
  createSession(pageId, reason) {
    return requestJSON("/api/sessions", {
      method: "POST",
      body: JSON.stringify({ pageId, reason }),
    });
  },
  capture(payload, signal) {
    return requestJSON("/api/interactions", {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    });
  },
  cancel(sessionId, interactionId) {
    return requestJSON("/api/interactions/cancel", {
      method: "POST",
      body: JSON.stringify({ sessionId, interactionId }),
    });
  },
};
