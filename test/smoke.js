// 端到端冒烟：启动 Go 代理，验证记录顺序、回放同一结果、幂等重试无重复副作用。
// 运行：先 `go build ./proxy`（或 npm run serve 后另开终端），本脚本也会自动拉起代理。
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.env.PROXY_BASE ?? 'http://127.0.0.1:18080';

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

async function get(path) {
  const res = await fetch(BASE + path);
  return res.json();
}

function assert(cond, msg) {
  if (!cond) {
    console.error('✗ ' + msg);
    process.exitCode = 1;
  } else {
    console.log('✓ ' + msg);
  }
}

let proxyProc = null;
if (!process.env.PROXY_BASE) {
  const bin = process.env.PROXY_BIN ?? new URL('../proxy/bin/proxy', import.meta.url).pathname;
  proxyProc = spawn(bin, ['-addr=:18080'], {
    cwd: new URL('../proxy/', import.meta.url).pathname,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proxyProc.stderr.on('data', (d) => process.stderr.write(d));
  // 等待端口就绪。
  for (let i = 0; i < 40; i += 1) {
    try {
      await fetch(BASE + '/proxy/records');
      break;
    } catch {
      await sleep(250);
    }
  }
}

try {
  await post('/proxy/reset', {});
  const input = { id: 'e2e', n: 1 };
  const first = await post('/proxy/execute', { task: 'report', input, idempotencyKey: 'e2e-1' });
  assert(first.status === 200, '首次执行成功');

  const retry = await post('/proxy/execute', { task: 'report', input, idempotencyKey: 'e2e-1' });
  assert(retry.status === 200 && retry.headers.get('x-idempotent-replay') === '1', '重试被幂等拦截并回放');
  assert(retry.text === first.text, '重试返回与首次完全相同的结果');

  const replay = await post('/proxy/execute', { task: 'report', input, replay: true });
  assert(replay.text === first.text, '显式回放返回同一结果');

  await post('/proxy/fail-next', { task: 'flaky', times: 1 });
  const failed = await post('/proxy/execute', { task: 'flaky', input: {}, idempotencyKey: 'f-1' });
  assert(failed.status === 500, '编排失败返回 500');
  const recovered = await post('/proxy/execute', { task: 'flaky', input: {}, idempotencyKey: 'f-1' });
  assert(recovered.status === 200, '失败后重算成功');

  const { records } = await get('/proxy/records');
  assert(records.length === 5, '共记录 5 次调用');
  assert(
    records.map((r) => r.mode).join(',') === 'execute,duplicate-blocked,replay,failure,execute',
    '记录按调用先后排列且模式正确: ' + records.map((r) => r.mode).join(','),
  );
} finally {
  if (proxyProc) proxyProc.kill('SIGTERM');
}
