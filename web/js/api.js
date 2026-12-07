// api.js — 与 Go 接口桩通信的薄客户端。桩的失败响应（502）会被解析为
// 带 status:'failed' 的 outcome，交给运行器分项落账，而不是让整个批量中断。

export class ApiError extends Error {
  constructor(message, { status = 0, code = "NETWORK_ERROR", body = null } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
  } catch (error) {
    throw new ApiError(`无法连接本地 Go 接口桩（${path}）：${error.message}`, {
      code: "NETWORK_ERROR",
    });
  }
  let body = null;
  const text = await response.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
  }
  return { response, body };
}

export async function fetchBootstrap() {
  const [labelsRes, samplesRes, configRes] = await Promise.all([
    request("/api/v1/labels"),
    request("/api/v1/samples"),
    request("/api/v1/stub/config"),
  ]);
  if (!labelsRes.response.ok || !samplesRes.response.ok) {
    throw new ApiError("加载标签或样本失败", {
      status: labelsRes.response.status || samplesRes.response.status,
      body: { labels: labelsRes.body, samples: samplesRes.body },
    });
  }
  return {
    labels: labelsRes.body.labels,
    samples: samplesRes.body.samples,
    config: configRes.body?.config || null,
  };
}

export async function setStubConfig(patch) {
  const { response, body } = await request("/api/v1/stub/config", {
    method: "POST",
    body: JSON.stringify(patch),
  });
  if (!response.ok) {
    throw new ApiError(body?.error?.message || "桩策略更新失败", {
      status: response.status,
      code: body?.error?.code || "CONFIG_ERROR",
      body,
    });
  }
  return body.config;
}

// 单条提交：成功返回 outcome(status=success)；桩失败返回 outcome(status=failed)。
export async function submitAnnotation(payload) {
  const { response, body } = await request("/api/v1/annotations/submit", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (body?.outcome) return body.outcome;
  if (!response.ok) {
    throw new ApiError(body?.error?.message || `提交失败（HTTP ${response.status}）`, {
      status: response.status,
      code: body?.error?.code || "SUBMIT_FAILED",
      body,
    });
  }
  return body?.outcome || { status: "success", ...payload };
}

export async function fetchAccepted() {
  const { response, body } = await request("/api/v1/annotations/accepted");
  if (!response.ok) throw new ApiError("读取桩已接受记录失败", { status: response.status });
  return body.accepted || [];
}
