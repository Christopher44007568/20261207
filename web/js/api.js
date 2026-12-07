window.RM = window.RM || {};

RM.request = async function request(method, path, body) {
  const options = { method, headers: {} };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  let payload = null;
  try {
    payload = await response.json();
  } catch (_) {
    payload = null;
  }
  if (!response.ok) {
    const error = new Error(payload && payload.error && payload.error.message ? payload.error.message : `HTTP ${response.status}`);
    error.status = response.status;
    error.code = payload && payload.error ? payload.error.code : "HTTP_ERROR";
    error.payload = payload;
    throw error;
  }
  return payload && Object.prototype.hasOwnProperty.call(payload, "data") ? payload.data : payload;
};

RM.api = {
  getState: () => RM.request("GET", "/api/state"),
  getSummary: () => RM.request("GET", "/api/summary"),
  setMark: (paragraphId, status, note) => RM.request("PUT", `/api/markers/${encodeURIComponent(paragraphId)}`, { status, note }),
  editDocument: (ops) => RM.request("POST", "/api/document/ops", { ops }),
  deleteParagraph: (paragraphId) => RM.request("DELETE", `/api/document/paragraphs/${encodeURIComponent(paragraphId)}`),
  importLegacy: () => RM.request("POST", "/api/markers/legacy-import", {}),
  listPending: () => RM.request("GET", "/api/markers/pending"),
  resolvePending: (id, action, paragraphId) => RM.request("POST", `/api/markers/pending/${encodeURIComponent(id)}/resolve`, { action, paragraphId }),
  beginSession: () => RM.request("POST", "/api/markers/sessions", {}),
  getActiveSession: () => RM.request("GET", "/api/markers/sessions/active"),
  touchDraft: (sessionId, paragraphId, status, note) =>
    RM.request("POST", `/api/markers/sessions/${encodeURIComponent(sessionId)}/drafts/${encodeURIComponent(paragraphId)}`, { status, note }),
  discardDraft: (sessionId, paragraphId) =>
    RM.request("DELETE", `/api/markers/sessions/${encodeURIComponent(sessionId)}/drafts/${encodeURIComponent(paragraphId)}`),
  commitSession: (sessionId) => RM.request("POST", `/api/markers/sessions/${encodeURIComponent(sessionId)}/commit`, {}),
  mergeProbe: (payload) => RM.request("POST", "/api/markers/merge/probe", payload),
  listConflicts: () => RM.request("GET", "/api/markers/conflicts"),
  resolveConflict: (id, choice) => RM.request("POST", `/api/markers/conflicts/${encodeURIComponent(id)}/resolve`, { choice }),
  createCheckpoint: (label) => RM.request("POST", "/api/checkpoints", { label }),
  listCheckpoints: () => RM.request("GET", "/api/checkpoints"),
  rollbackCheckpoint: (id) => RM.request("POST", `/api/checkpoints/${encodeURIComponent(id)}/rollback`, {}),
  listRollbacks: () => RM.request("GET", "/api/rollbacks"),
  runSimulator: () => RM.request("POST", "/api/simulator/run", {}),
  retryRun: (runId) => RM.request("POST", `/api/simulator/runs/${encodeURIComponent(runId)}/retry`, {}),
  listRuns: () => RM.request("GET", "/api/simulator/runs"),
  getRun: (runId) => RM.request("GET", `/api/simulator/runs/${encodeURIComponent(runId)}`)
};
