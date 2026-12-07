// Go 请求处理器的浏览器客户端：场景切换、异步区块、历史证据与并发 NDJSON 结果流。
import { readNdjsonStream } from './ndjson.js';

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'API_ERROR', body = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

async function parseError(response) {
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  const info = body?.error ?? {};
  return new ApiError(info.message || `请求失败（HTTP ${response.status}）`, {
    status: response.status,
    code: info.code ?? `HTTP_${response.status}`,
    body,
  });
}

export async function getJSON(path, signal) {
  const response = await fetch(path, { headers: { Accept: 'application/json' }, signal });
  if (!response.ok) throw await parseError(response);
  return response.json();
}

export function fetchScenarios(signal) {
  return getJSON('/api/scenarios', signal);
}

export function fetchEvidence(scenarioId, signal) {
  const query = scenarioId ? `?scenarioId=${encodeURIComponent(scenarioId)}` : '';
  return getJSON(`/api/evidence${query}`, signal);
}

export function fetchEvidenceRun(runId, signal) {
  return getJSON(`/api/evidence/${encodeURIComponent(runId)}`, signal);
}

export async function cleanScenario(scenarioId, signal) {
  const response = await fetch(`/api/scenarios/${encodeURIComponent(scenarioId)}/clean`, {
    method: 'POST',
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw await parseError(response);
  return response.json();
}

export function fetchAsyncBlock(signal) {
  return getJSON('/api/scenarios/async-block/block?delay=220', signal);
}

/**
 * 提交一次回归运行，Go 端并发执行各场景并以 NDJSON 分别下发结果。
 * @param {{runId:string, items:Array, injectFault?:boolean, signal?:AbortSignal, onEvent?:Function}} options
 */
export async function dispatchStream({ runId, items, injectFault = false, signal, onEvent }) {
  const response = await fetch('/api/regression/dispatch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify({ runId, injectFault, items }),
    signal,
  });
  if (!response.ok) throw await parseError(response);
  await readNdjsonStream(response, (event) => onEvent?.(event), { signal });
  return { runId };
}
