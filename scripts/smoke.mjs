#!/usr/bin/env node
// End-to-end smoke for the 大表格滚动性能守卫 Go test endpoint.
// Usage: node scripts/smoke.mjs [baseUrl]   (default http://127.0.0.1:18055)
// Zero dependencies: only the global fetch in Node >= 18.

const base = (process.argv[2] || "http://127.0.0.1:18055").replace(/\/$/, "");
let checks = 0;
let failures = 0;

function check(name, condition, detail) {
  checks += 1;
  if (condition) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${name}${detail ? ` :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  }
}

async function call(method, path, body) {
  const options = { method, headers: {} };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(base + path, options);
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: response.status, json };
}

async function post(path, body) {
  return call("POST", path, body === undefined ? {} : body);
}
async function get(path) {
  return call("GET", path);
}

async function main() {
  console.log(`smoke against ${base}`);

  const health = await get("/api/health");
  check("health endpoint", health.status === 200 && health.json.ok === true, health.json);
  check("health names feature", health.json.feature === "大表格滚动性能守卫", health.json);

  const scenarios = await get("/api/scenarios");
  const names = (scenarios.json.scenarios || []).map((s) => s.name);
  check("six switchable scenarios", scenarios.status === 200 && names.length === 6, names);
  for (const name of ["normal", "scroll-settle", "over-budget", "exit-strict", "late-result", "cancel-resume"]) {
    check(`scenario exists: ${name}`, names.includes(name));
  }

  const switched = await post("/api/scenario", { name: "cancel-resume" });
  check("switch scenario resets to cancel-resume", switched.status === 200 && switched.json.scenario.name === "cancel-resume");
  const scriptActions = ["task.create", "task.stage", "task.stage", "task.cancel", "task.staged-retained", "task.resume", "task.stage", "task.complete"];
  for (const action of scriptActions) {
    const next = await post("/api/test/records/next");
    check(`ordered script record ${action}`, next.status === 200 && next.json.record && next.json.record.action === action, next.json);
  }
  const exhausted = await post("/api/test/records/next");
  check("script exhaustion reports done with null record", exhausted.json.done === true && exhausted.json.record === null, exhausted.json);
  const back = await post("/api/scenario", { name: "normal" });
  check("switching back rewinds cursor", back.status === 200 && back.json.cursor === 0);
  const first = await post("/api/test/records/next");
  check("rewound cursor returns first record", first.json.record.action === "scenario.start", first.json.record);

  const info = await get("/api/table/info");
  check("dataset has 10000 rows", info.json.totalRows === 10000, info.json);
  const row = await get("/api/table/rows?from=7&limit=1");
  check("row window readable", row.json.rows && row.json.rows[0] && row.json.rows[0].index === 7, row.json);

  const selection = await post("/api/table/selection", { indices: [7, 42] });
  check("selection established", selection.status === 200 && JSON.stringify(selection.json.selection) === "[7,42]", selection.json);

  const begin = await post("/api/guard/scroll/begin", {
    anchor: { firstVisibleIndex: 120, scrollTop: 4080, viewportHeight: 560, rowHeight: 34 },
    keyboard: { focusedRow: 123, activeCell: "name" },
  });
  check("scroll begins with version", begin.status === 200 && /^scroll-\d+$/.test(begin.json.scrollId) && begin.json.version >= 1, begin.json);
  const scrollId = begin.json.scrollId;
  for (const sample of [
    { renderCalls: 40, visibleNodes: 40, inputLatencyMs: 8 },
    { renderCalls: 90, visibleNodes: 80, inputLatencyMs: 20 },
    { renderCalls: 260, visibleNodes: 120, inputLatencyMs: 48 },
  ]) {
    const ack = await post("/api/guard/scroll/sample", Object.assign({ scrollId }, sample));
    check(`sample accepted ${sample.renderCalls}`, ack.status === 200, ack.json);
  }

  const settled = await post("/api/guard/scroll/finish", { scrollId });
  const metric = settled.json.metric || {};
  check("single final metric folded", metric.renderCalls === 260 && metric.visibleNodes === 120 && metric.inputLatencyMs === 48 && metric.samples === 3, metric);
  check("strict off stays full", settled.json.plan && settled.json.plan.active === false && settled.json.plan.mode === "full", settled.json.plan);
  const again = await post("/api/guard/scroll/finish", { scrollId });
  check("repeat finish idempotent", again.json.alreadySettled === true, again.json);
  const settledLog = await get("/api/records?action=scroll.settled");
  check("exactly one scroll.settled record", (settledLog.json.records || []).length === 1, settledLog.json.records);

  const strictOn = await post("/api/guard/strict", { enabled: true });
  const plan = strictOn.json.plan || {};
  check("strict over budget degrades", strictOn.status === 200 && plan.active === true && plan.mode === "degraded", plan);
  check("degradation cuts non-critical draws", Array.isArray(plan.disabledDraws) && plan.disabledDraws.length > 0, plan.disabledDraws);
  check("degradation retains all data rows", plan.dataRows === 10000 && plan.dataRetained === true, plan);
  check("degradation retains selection", JSON.stringify(plan.selection) === "[7,42]" && plan.selectionCount === 2, plan.selection);
  const rowDuring = await get("/api/table/rows?from=42&limit=1");
  check("data still readable while degraded", rowDuring.json.rows[0] && rowDuring.json.rows[0].index === 42, rowDuring.json);
  const selDuring = await post("/api/table/selection", { indices: [7, 42] });
  check("selection endpoint still works while degraded", selDuring.status === 200 && selDuring.json.selection.length === 2, selDuring.json);

  const strictOff = await post("/api/guard/strict", { enabled: false });
  check("exit strict restores full mode", strictOff.json.mode === "full" && strictOff.json.plan.active === false, strictOff.json);
  const restore = strictOff.json.restore || {};
  check("anchor restored", restore.anchor && restore.anchor.firstVisibleIndex === 120 && restore.anchor.scrollTop === 4080, restore.anchor);
  check("keyboard position restored", restore.keyboard && restore.keyboard.focusedRow === 123, restore.keyboard);
  check("selection in restore snapshot", JSON.stringify(restore.selection) === "[7,42]", restore.selection);
  check("exit starts new measurement version", restore.version === 2 && restore.runId === "run-2", restore);
  check("all draw features re-enabled", (strictOff.json.plan.enabledDraws || []).length === 6, strictOff.json.plan.enabledDraws);

  const rerun = await post("/api/guard/rerun", { reason: "smoke" });
  check("rerun bumps version to 3", rerun.json.version === 3 && rerun.json.runId === "run-3", rerun.json);
  const stale = await post("/api/guard/result", { version: 2, source: "late" });
  check("late result version mismatch isolated", stale.json.isolated === true && stale.json.reason === "version_mismatch" && stale.json.currentVersion === 3, stale.json);
  const current = await post("/api/guard/result", { version: 3, source: "current" });
  check("current version result accepted", current.json.accepted === true, current.json);
  const late = await get("/api/guard/late");
  check("late quarantine contains one result", (late.json.late || []).length === 1 && late.json.late[0].reason === "version_mismatch", late.json);

  const task = await post("/api/guard/tasks", { kind: "measure", total: 4 });
  check("task created with identity", task.status === 201 && /^task-\d+$/.test(task.json.taskId), task.json);
  const taskId = task.json.taskId;
  const advanced2 = await post(`/api/guard/tasks/${taskId}/advance`, { count: 2 });
  check("task stages two records", advanced2.json.cursor === 2 && advanced2.json.staged.length === 2, advanced2.json);
  const canceled = await post(`/api/guard/tasks/${taskId}/cancel`, {});
  check("task canceled keeps staged records", canceled.json.status === "canceled" && canceled.json.staged.length === 2, canceled.json);
  const staged = await get(`/api/guard/tasks/${taskId}/staged`);
  check("staged records carry task identity", staged.json.taskId === taskId && staged.json.records.every((r) => r.taskId === taskId), staged.json);
  const stageConflict = await post(`/api/guard/tasks/${taskId}/stage`, { kind: "checkpoint", records: [{ x: 1 }] });
  check("staging after cancel conflicts", stageConflict.status === 409, stageConflict);
  const resumed = await post(`/api/guard/tasks/${taskId}/resume`, {});
  check("task resumed under same identity", resumed.json.status === "running" && resumed.json.cursor === 2, resumed.json);
  const done = await post(`/api/guard/tasks/${taskId}/advance`, { count: 2 });
  check("resumed task completes with four identity records", done.json.status === "completed" && done.json.staged.length === 4 && done.json.staged.every((r) => r.taskId === taskId), done.json);
  const missing = await get("/api/guard/tasks/task-does-not-exist/staged");
  check("unknown task 404", missing.status === 404, missing.status);

  const records = await get("/api/records?limit=300");
  const seqs = (records.json.records || []).map((r) => r.seq);
  const ordered = seqs.every((seq, index) => index === 0 || seq > seqs[index - 1]);
  check("call log returned in ascending call order", ordered && seqs.length > 20, { count: seqs.length });
  const actions = new Set((records.json.records || []).map((r) => r.action));
  for (const action of ["scroll.settled", "guard.degraded", "strict.exited", "position.restore", "guard.rerun", "result.late-isolated", "task.canceled", "task.resumed", "task.completed"]) {
    check(`log contains ${action}`, actions.has(action));
  }

  console.log(`\nSMOKE ${failures === 0 ? "OK" : "FAILED"}: ${checks - failures}/${checks} checks passed`);
  if (failures > 0) process.exit(1);
}

main().catch((error) => {
  console.error("smoke crashed:", error);
  process.exit(2);
});
