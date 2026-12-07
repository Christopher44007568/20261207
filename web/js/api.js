// api.js — thin same-origin client for the local Go data service.
// The page and API are served by the same Go process (relative /api paths),
// so any loopback port works without hard-coding a host.

class ApiError extends Error {
  constructor(message, status, code, payload) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

async function request(method, path, body, options = {}) {
  const init = { method, headers: {}, ...options };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (err) {
    throw new ApiError(`无法连接本地数据服务（${path}）：${err.message}`, 0, "network", null);
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  if (!res.ok) {
    throw new ApiError(
      data?.message || `请求失败 HTTP ${res.status}`,
      res.status,
      data?.error || "http_error",
      data,
    );
  }
  return data;
}

export const api = {
  health: () => request("GET", "/api/health"),
  version: () => request("GET", "/api/version"),
  compareVersion: (a, b) => request("GET", `/api/version/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`),
  state: () => request("GET", "/api/state"),
  oldFixture: async () => {
    const res = await fetch("/api/fixtures/old-v1");
    if (!res.ok) throw new ApiError("旧数据示例加载失败", res.status, "fixture_error");
    return res.json();
  },
  importBundle: (bundle, fileName) =>
    request("POST", "/api/imports", bundle, {
      headers: fileName ? { "X-Import-Name": encodeURIComponent(fileName) } : {},
    }),
  prepareRerun: (payload) => request("POST", "/api/tasks/prepare-rerun", payload),
  createTask: (payload) => request("POST", "/api/tasks", payload),
  addRun: (taskNo, replay) => request("POST", `/api/tasks/${encodeURIComponent(taskNo)}/runs`, { replay }),
  compareRecords: (a, b) => request("POST", "/api/records/compare", { a, b }),
};

export { ApiError };
