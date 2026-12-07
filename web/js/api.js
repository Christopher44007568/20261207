// Fetch wrapper for the Go mock server. Normalizes failures into ApiError
// carrying the server-provided reason and coordinate.

export class ApiError extends Error {
  constructor({ code = "NETWORK_ERROR", message = "请求失败", reason = "", coordinate = "", status = 0, body = null } = {}) {
    super(message || reason || code);
    this.name = "ApiError";
    this.code = code;
    this.reason = reason;
    this.coordinate = coordinate;
    this.status = status;
    this.body = body;
  }
}

async function request(method, path, body, { timeoutMs = 20000, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const externalAbort = signal;
  const onExternalAbort = () => controller.abort();
  if (externalAbort) {
    if (externalAbort.aborted) controller.abort();
    else externalAbort.addEventListener("abort", onExternalAbort, { once: true });
  }
  try {
    const resp = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await resp.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
    }
    if (!resp.ok) {
      const e = data?.error || {};
      throw new ApiError({
        code: e.code || `HTTP_${resp.status}`,
        message: e.message || `请求失败（HTTP ${resp.status}）`,
        reason: e.reason || e.message || "",
        coordinate: e.coordinate || "",
        status: resp.status,
        body: data,
      });
    }
    return data;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err.name === "AbortError") {
      throw new ApiError({ code: "TIMEOUT", message: "Mock 服务响应超时", reason: `超过 ${timeoutMs}ms 未响应`, coordinate: path });
    }
    throw new ApiError({ code: "NETWORK_ERROR", message: "无法连接 Go mock server", reason: err.message, coordinate: path });
  } finally {
    clearTimeout(timer);
    if (externalAbort) externalAbort.removeEventListener("abort", onExternalAbort);
  }
}

export const api = {
  health: () => request("GET", "/api/health"),
  targets: () => request("GET", "/api/targets"),
  getTheme: () => request("GET", "/api/theme"),
  importTheme: (theme) => request("POST", "/api/theme/import", theme),
  publishTheme: (theme) => request("POST", "/api/theme/publish", theme),
  getRoundConfig: () => request("GET", "/api/focus-rounds/config"),
  setRoundConfig: (cfg) => request("POST", "/api/focus-rounds/config", cfg),
  createRound: (payload) => request("POST", "/api/focus-rounds", payload),
  getRound: (id) => request("GET", `/api/focus-rounds/${encodeURIComponent(id)}`),
  submitOp: (id, payload) => request("POST", `/api/focus-rounds/${encodeURIComponent(id)}/ops`, payload),
  recoverRound: (id, payload) => request("POST", `/api/focus-rounds/${encodeURIComponent(id)}/recover`, payload),
  ledger: () => request("GET", "/api/audit/ledger"),
};
