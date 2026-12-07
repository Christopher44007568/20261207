const DEFAULT_ENDPOINT = "/api/accessibility/sort-results";

export function buildResultQuery(state, endpoint = DEFAULT_ENDPOINT) {
  const params = new URLSearchParams();
  params.set("sort", state.sort ?? "manual");
  params.set("direction", state.direction ?? "asc");
  params.set("filter", state.filter ?? "all");
  if (state.search) {
    params.set("search", state.search);
  }
  if (state.focus) {
    params.set("focus", state.focus);
  }
  if (Array.isArray(state.selected)) {
    params.set("selected", [...state.selected].sort().join(","));
  }
  if (state.cancel) {
    params.set("cancel", "1");
  }
  if (state.delayMs) {
    params.set("delay_ms", String(state.delayMs));
  }
  return `${endpoint}?${params.toString()}`;
}

export async function fetchSortResult(state, options = {}) {
  const endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const response = await fetchImpl(buildResultQuery(state, endpoint), {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`sample request failed with HTTP ${response.status}`);
  }
  const payload = await response.json();
  const headerTiming = Number(response.headers?.get?.("X-Response-Time-Ms"));
  if (Number.isFinite(headerTiming) && headerTiming > 0) {
    payload.responseTimeMs = headerTiming;
  }
  if (!Array.isArray(payload.results)) {
    throw new Error("sample response did not include a result array");
  }
  return payload;
}

export async function verifyRepeatedSample(state, options = {}) {
  const first = await fetchSortResult(state, options);
  const second = await fetchSortResult(state, options);
  return {
    repeatable: first.sampleToken === second.sampleToken,
    sampleToken: first.sampleToken,
    responseTimes: [first.responseTimeMs, second.responseTimeMs],
    first,
    second,
  };
}
