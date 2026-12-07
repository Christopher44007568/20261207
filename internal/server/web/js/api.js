const TARGETS = new Set(["following", "discover", "nearby"]);

export function createRequestId(target) {
  if (typeof target !== "string" || !target.trim()) {
    throw new Error("request target is required");
  }
  if (!TARGETS.has(target)) {
    throw new Error(`unknown target: ${target}`);
  }
  const random = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  return `${target}:${random}`;
}

export async function fetchFeed({
  target,
  requestId,
  cursor = "",
  limit = 8,
  signal,
  fetchImpl = globalThis.fetch,
}) {
  if (!target || !requestId) {
    throw new Error("target and requestId are required");
  }
  if (!TARGETS.has(target)) {
    throw new Error(`unknown target: ${target}`);
  }
  const query = new URLSearchParams({
    target,
    request_id: requestId,
    limit: String(limit),
  });
  if (cursor) query.set("cursor", cursor);
  const response = await fetchImpl(`/api/feed?${query}`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(payload?.error || `feed request failed (${response.status})`);
  }
  if (!payload || typeof payload !== "object") {
    throw new Error("feed response is empty");
  }
  if (payload.requestId !== requestId) {
    throw new Error("feed response identity mismatch");
  }
  if (payload.target !== target) {
    throw new Error("feed response target mismatch");
  }
  if (!Number.isInteger(payload.sequence)) {
    throw new Error("feed response sequence is missing");
  }
  if (!Array.isArray(payload.items)) {
    throw new Error("feed response items are missing");
  }
  return payload;
}

