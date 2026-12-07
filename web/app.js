import { Workbench } from './vendor/workbench.js';
import { MergeGuard } from './vendor/merge-guard.js';
import { ResultCache } from './vendor/result-cache.js';

const $ = (id) => document.getElementById(id);

const wb = new Workbench();
wb.registerTask({
  name: 'enrich',
  version: '3.0.0',
  ttlMs: 8000,
  exec: async ({ input }) => ({ enriched: input.id }),
});
wb.registerTask({
  name: 'report',
  version: '2.0.0',
  ttlMs: Number($('task-ttl').value),
  subInputs: (input) => ({ enrich: { id: input.id } }),
  exec: async ({ input, runSub }) => ({ id: input.id, sub: await runSub('enrich', { id: input.id }) }),
  resolveSources: (input) => input.sourceIds ?? [],
});
wb.registerTask({
  name: 'flaky',
  version: '1.0.0',
  ttlMs: 8000,
  exec: async () => {
    flakyCalls += 1;
    if (flakyCalls === 1) throw new Error('网络抖动，点击“失败重算”');
    return { ok: true, times: flakyCalls };
  },
});
let flakyCalls = 0;

const guard = new MergeGuard({ initial: { title: '原始标题', query: 'SELECT 1' } });

function currentInput() {
  return { id: $('task-input').value, sourceIds: [$('task-source').value] };
}

function renderRun(outcome) {
  const tone =
    outcome.outcome === 'cache-hit' || outcome.outcome === 'replayed-restored'
      ? 'hit'
      : outcome.outcome === 'recomputed'
        ? 'miss'
        : 'error';
  $('run-result').innerHTML =
    `<span class="badge ${tone}">${outcome.outcome}</span>` +
    `<pre>${escapeHtml(JSON.stringify(outcome, null, 2))}</pre>`;
  renderCache();
}

async function runOnce(force = false) {
  const name = $('task-name').value;
  const outcome = await wb.run(name, currentInput(), { force });
  renderRun(outcome);
}

$('btn-run').addEventListener('click', () => runOnce(false));
$('btn-force').addEventListener('click', () => runOnce(true));
$('btn-retry').addEventListener('click', async () => {
  renderRun(await wb.retry($('task-name').value, currentInput()));
});
$('btn-cancel').addEventListener('click', () => {
  const removed = wb.cancel($('task-name').value, currentInput());
  $('run-result').textContent = removed ? '已取消进行中任务（已确认结果保留）' : '没有进行中的任务';
  renderCache();
});
$('btn-bump').addEventListener('click', () => {
  const name = $('task-name').value;
  const def = wb.runner.tasks.get(name);
  const next = bump(def.version);
  wb.bumpVersion(name, next);
  $('run-result').textContent = `${name} 版本升级 ${def.version} -> ${next}，旧缓存保留但不再命中`;
});

$('btn-restore-batch').addEventListener('click', async () => {
  const snapshot = buildLegacySnapshot();
  const result = await wb.restoreAndBatch('report', snapshot, [
    { id: 'legacy', sourceIds: ['src-legacy'] },
    { id: 'fresh', sourceIds: ['src-1'] },
  ]);
  renderBatch(result);
  renderCache();
});
$('btn-batch').addEventListener('click', async () => {
  renderBatch(await wb.batch('report', [currentInput(), { id: 'b', sourceIds: ['src-1'] }]));
});

$('btn-delete-source').addEventListener('click', () => {
  const removed = wb.deleteSources([$('delete-source').value]);
  $('source-result').textContent = `已失效 ${removed.length} 条相关缓存：${removed.map((k) => k.slice(0, 8)).join(', ') || '无'}`;
  renderCache();
});

$('btn-local-edit').addEventListener('click', () => {
  guard.localEdit('query', $('merge-query').value || 'SELECT * FROM editing');
  $('merge-query').value = guard.doc.query;
  renderMerge();
});
$('btn-bg-merge').addEventListener('click', () => {
  const { conflicts } = guard.backgroundMerge({
    title: '后台标题 @' + new Date().toLocaleTimeString(),
    query: 'SELECT * FROM remote',
  });
  $('merge-title').value = guard.doc.title;
  $('merge-query').value = guard.doc.query;
  $('merge-result').textContent = conflicts.length
    ? `冲突字段 ${conflicts.map((c) => c.field).join(', ')}：本地编辑已保留，未被后台挤掉`
    : '后台合并完成，无冲突';
});
$('btn-accept-remote').addEventListener('click', () => {
  guard.resolveWithRemote('query');
  $('merge-query').value = guard.doc.query;
  renderMerge();
});

async function proxyPost(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text(), replay: res.headers.get('x-idempotent-replay') };
}

$('btn-proxy-run').addEventListener('click', async () => {
  const r = await proxyPost('/proxy/execute', {
    task: 'report',
    input: currentInput(),
    idempotencyKey: 'ui-' + $('task-input').value,
  });
  $('run-result').textContent = `代理响应 ${r.status}${r.replay ? '（幂等回放，无重复副作用）' : ''}: ${r.text}`;
  loadProxyRecords();
});
$('btn-proxy-replay').addEventListener('click', async () => {
  const r = await proxyPost('/proxy/execute', { task: 'report', input: currentInput(), replay: true });
  $('run-result').textContent = `回放响应 ${r.status}: ${r.text}`;
  loadProxyRecords();
});
$('btn-proxy-fail').addEventListener('click', async () => {
  await proxyPost('/proxy/fail-next', { task: 'report', times: 1 });
  $('run-result').textContent = '已编排下一次代理调用失败';
});
$('btn-proxy-reset').addEventListener('click', async () => {
  await proxyPost('/proxy/reset', {});
  loadProxyRecords();
});
$('btn-proxy-records').addEventListener('click', loadProxyRecords);
$('btn-refresh-cache').addEventListener('click', renderCache);

async function loadProxyRecords() {
  const data = await fetch('/proxy/records').then((r) => r.json());
  $('proxy-records').innerHTML = data.records
    .map(
      (r) =>
        `<tr><td>${r.seq}</td><td>${r.task}</td><td>${r.mode}</td><td>${r.status}</td><td>${r.idempotencyKey ?? ''}</td></tr>`,
    )
    .join('');
}

function renderBatch(result) {
  $('batch-hits').innerHTML = result.restoredHits.map((o) => li(o)).join('');
  $('batch-recomputed').innerHTML = result.recomputed.map((o) => li(o)).join('');
  $('batch-errors').innerHTML = result.errors.map((o) => `<li class="error">${o.key.slice(0, 8)} ${o.error.message}</li>`).join('');
}

function li(o) {
  return `<li><span class="badge ${o.fromCache ? 'hit' : 'miss'}">${o.outcome}</span> ${o.id} ${escapeHtml(JSON.stringify(o.value ?? ''))}</li>`;
}

function renderCache() {
  $('cache-rows').innerHTML = wb.cache
    .list()
    .map(
      (e) =>
        `<tr><td>${e.id}</td><td>${e.status}</td><td>${e.version}</td><td>${e.sources.join(',')}</td>` +
        `<td>${Object.values(e.subKeys).map((k) => k.slice(0, 8)).join(',')}</td><td>${e.restoredFromVersion ?? ''}</td></tr>`,
    )
    .join('');
}

function renderMerge() {
  $('merge-result').textContent = '当前文档: ' + JSON.stringify(guard.doc) + ' | 冲突数: ' + guard.conflicts.length;
}

function buildLegacySnapshot() {
  // 模拟从旧版本（1.0.0）导出的缓存快照。
  const input = { id: 'legacy', sourceIds: ['src-legacy'] };
  const key = ResultCache.buildKey({
    input: { __task: 'report', payload: input },
    version: '1.0.0',
    subKeys: {},
  });
  return {
    entries: [
      {
        key,
        input,
        version: '1.0.0',
        subKeys: {},
        sources: ['src-legacy'],
        status: 'confirmed',
        value: { id: 'legacy', legacy: true },
        createdAt: 1,
        confirmedAt: 1,
        expiresAt: Infinity,
        attempts: 1,
      },
    ],
  };
}

function bump(version) {
  const parts = version.split('.').map(Number);
  parts[parts.length - 1] += 1;
  return parts.join('.');
}

function escapeHtml(text) {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

renderCache();
loadProxyRecords();
renderMerge();
