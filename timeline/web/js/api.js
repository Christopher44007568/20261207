const BASE = "";

async function request(path, options = {}) {
  const res = await fetch(BASE + path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || `请求失败 ${res.status}`);
  }
  return body;
}

export function getFacets() {
  return request("/api/facets");
}

export function getViewport(query) {
  const params = new URLSearchParams();
  params.set("windowStart", String(query.windowStart));
  params.set("windowEnd", String(query.windowEnd));
  if (query.kinds?.length) params.set("kinds", query.kinds.join(","));
  if (query.statuses?.length) params.set("statuses", query.statuses.join(","));
  if (query.owner) params.set("owner", query.owner);
  return request(`/api/viewport?${params.toString()}`);
}

export function getEvent(id) {
  return request(`/api/events/${encodeURIComponent(id)}`);
}

export function saveEvent(id, payload) {
  return request(`/api/events/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export function openSession(entry, viewportQuery) {
  return request("/api/sessions", {
    method: "POST",
    body: JSON.stringify({ entry, query: viewportQuery }),
  });
}

export function writeback(sessionId, event) {
  return request(`/api/sessions/${encodeURIComponent(sessionId)}/writeback`, {
    method: "POST",
    body: JSON.stringify(event),
  });
}

export function confirmSession(sessionId) {
  return request(`/api/sessions/${encodeURIComponent(sessionId)}/confirm`, {
    method: "POST",
  });
}

export function closeSession(sessionId) {
  return request(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
}
