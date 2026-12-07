export async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  const response = await fetch(path, {
    ...options,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || (payload && payload.ok === false)) {
    const error = new Error(payload?.error?.message || `请求失败：HTTP ${response.status}`);
    error.code = payload?.error?.code || "http_error";
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload?.data;
}

export const fetchState = () => api("/api/state");
export const fetchAudit = (limit = 200) => api(`/api/audit?limit=${encodeURIComponent(limit)}`);

export function postControl(path, body) {
  return api(path, { method: "POST", body });
}
