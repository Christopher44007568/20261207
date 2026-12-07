// Browser end-to-end verification for the arbitration panel.
// Uses puppeteer-core (dev dependency) with the Playwright-cached Chrome for
// Testing, and builds/spawns the Go server on a free test port.
//
// Run: npm run e2e   (or: node scripts/e2e.mjs)

import { spawn, execSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = join(import.meta.dirname, '..');
const PORT = Number(process.env.E2E_PORT || 18077);
const BASE = process.env.E2E_BASE || `http://127.0.0.1:${PORT}`;
const SHOT_DIR = join(ROOT, 'artifacts', 'e2e');
mkdirSync(SHOT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`E2E check failed: ${name} ${detail}`);
}

function findChrome() {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  const homeCandidates = [...new Set([homedir(), process.env.HOME, '/home/hj', '/root', '/home/hj/.codex-relay-home-kh5eznce']
    .filter(Boolean))];
  const cacheRoots = homeCandidates.map((h) => join(h, '.cache', 'ms-playwright'));
  for (const rev of ['chromium-1255', 'chromium-1234', 'chromium-1169']) {
    for (const cache of cacheRoots) {
      const candidate = join(cache, rev, 'chrome-linux64', 'chrome');
      if (existsSync(candidate)) return candidate;
    }
  }
  for (const cache of cacheRoots) {
    const shell = join(cache, 'chromium_headless_shell-1255', 'chrome-headless-shell-linux64', 'chrome-headless-shell');
    if (existsSync(shell)) return shell;
  }
  throw new Error('No Chrome/Chromium found; set CHROME_BIN');
}

async function waitFor(fn, { timeout = 15000, interval = 150, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(interval);
  }
  throw new Error(`waitFor timeout: ${label}${lastError ? ` (${lastError.message})` : ''}`);
}

async function startServer() {
  if (process.env.E2E_BASE) return null;
  const bin = '/tmp/arbiter-e2e-bin';
  console.log('building Go server for E2E…');
  execSync('go build -o /tmp/arbiter-e2e-bin ./cmd/arbserver', { cwd: ROOT, stdio: 'inherit' });
  const child = spawn(bin, ['-addr', `127.0.0.1:${PORT}`, '-web', join(ROOT, 'web')], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`[go] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[go] ${d}`));
  await waitFor(async () => {
    try {
      const res = await fetch(`${BASE}/healthz`);
      return res.ok;
    } catch {
      return false;
    }
  }, { timeout: 15000, label: 'server health' });
  return child;
}

async function state(page, fn, ...args) {
  return page.evaluate(fn, ...args);
}

async function clickAndWait(page, selector) {
  await page.waitForSelector(selector, { timeout: 5000 });
  await page.click(selector);
}

async function main() {
  const server = await startServer();
  process.on('exit', () => { try { server?.kill('SIGKILL'); } catch { /* noop */ } });
  const chromePath = findChrome();
  console.log('using Chrome:', chromePath);
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-proxy-server'],
  });
  process.on('exit', () => { try { browser.process()?.kill('SIGKILL'); } catch { /* noop */ } });
  const errors = [];
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  const url = `${BASE}/?lease=1500&tick=120&aging=400&starve=1200`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitFor(() => page.evaluate(() => Boolean(window.__arb?.engine && document.querySelectorAll('#target-list .target-item').length === 4)),
    { label: 'panel boot' });
  await waitFor(() => page.$eval('#svc-status', (el) => el.textContent.includes('在线')), { label: 'go service online' });
  check('面板启动：4 个目标已从 IndexedDB 播种，Go 服务在线', true);
  await page.screenshot({ path: join(SHOT_DIR, '01-boot.png'), fullPage: true });

  // ---- Phase 1: failed retries with idempotent ledger -------------------
  await clickAndWait(page, '[data-demo="retry"]');
  await waitFor(() => state(page, async () => {
    const reqs = await window.__arb.db.all('requests');
    const meeting = reqs.filter((r) => r.target === 'notes/meeting' && !r.id.startsWith('req-seed'))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    return meeting?.status === 'delivered' && meeting.attempts === 3;
  }), { timeout: 15000, label: 'retry demo delivered (3 attempts)' });
  const retryInfo = await state(page, async () => {
    const reqs = await window.__arb.db.all('requests');
    const meeting = reqs.filter((r) => r.target === 'notes/meeting' && !r.id.startsWith('req-seed'))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    const ledger = await window.__arb.db.get('ledger', meeting.requestId);
    const doc = await window.__arb.db.get('docs', 'notes/meeting');
    return { attempts: meeting.attempts, rev: doc.rev, ledgerRev: ledger?.rev, requestId: meeting.requestId };
  });
  check('失败重试：前 2 次失败后第 3 次成功，attempts=3', retryInfo.attempts === 3, JSON.stringify(retryInfo));
  check('重试幂等：账本记录与文档版本均为 rev2（只写入一次）', retryInfo.rev === 2 && retryInfo.ledgerRev === 2, JSON.stringify(retryInfo));
  await page.waitForSelector('#panel-retries .table-wrap', { timeout: 5000 });
  const retryTabText = await page.$eval('#panel-retries', (el) => el.textContent);
  check('失败重试面板渲染了错误码与幂等账本', retryTabText.includes('write_failed') && retryTabText.includes('幂等写入账本'));
  await page.screenshot({ path: join(SHOT_DIR, '02-retries.png'), fullPage: true });

  // ---- Phase 2: priority race -> conflict -> user merge -----------------
  await clickAndWait(page, '[data-demo="race"]');
  await waitFor(() => page.waitForSelector('#panel-conflicts .conflict-card', { timeout: 12000 }).then(() => true).catch(() => false),
    { timeout: 14000, label: 'conflict card appears' });
  const conflictText = await page.$eval('#panel-conflicts .conflict-card', (el) => el.textContent);
  check('冲突面板同时保留我方与对方版本及时间',
    conflictText.includes('高优先级保存') && conflictText.includes('低优先级草稿') && conflictText.includes('最后写入'),
    'both versions + timestamps rendered');
  const conflictBefore = await state(page, async () => {
    const cf = (await window.__arb.db.all('conflicts')).find((c) => c.status === 'pending');
    const doc = await window.__arb.db.get('docs', 'notes/daily');
    return { id: cf?.id, base: cf?.baseRev, current: cf?.currentRev, docRev: doc.rev, docContent: doc.content };
  });
  check('冲突期间权威文档未被旧版本覆盖', conflictBefore.docRev === conflictBefore.current && conflictBefore.docContent.includes('低优先级草稿'),
    JSON.stringify(conflictBefore));
  await page.screenshot({ path: join(SHOT_DIR, '03-conflict.png'), fullPage: true });

  // User chooses to submit the merged text (prefilled editable merge area).
  await page.click('#panel-conflicts [data-act="merge-submit"]');
  const expectedMergeRev = conflictBefore.current + 1;
  await waitFor(() => state(page, async (conflictId, expectedRev) => {
    const cf = await window.__arb.db.get('conflicts', conflictId);
    const doc = await window.__arb.db.get('docs', 'notes/daily');
    return cf?.status === 'resolved' && doc.rev === expectedRev;
  }, conflictBefore.id, expectedMergeRev), { timeout: 10000, label: 'merge committed' });
  const merged = await state(page, async (id) => {
    const cf = await window.__arb.db.get('conflicts', id);
    const doc = await window.__arb.db.get('docs', 'notes/daily');
    return { status: cf.status, decision: cf.resolution?.decision, rev: doc.rev, content: doc.content };
  }, conflictBefore.id);
  check('用户合并后才提交：冲突 resolved，文档推进到新版本', merged.status === 'resolved' && merged.rev === expectedMergeRev, JSON.stringify(merged));
  await page.screenshot({ path: join(SHOT_DIR, '04-merged.png'), fullPage: true });

  // ---- Phase 3: rapid target switch archives the late response ----------
  await clickAndWait(page, '[data-demo="switch"]');
  await waitFor(() => page.waitForSelector('#panel-readonly .readonly-card', { timeout: 9000 }).then(() => true).catch(() => false),
    { timeout: 13000, label: 'readonly card after switch race' });
  const switchInfo = await state(page, async () => {
    const records = await window.__arb.db.all('readonly');
    const docB = await window.__arb.db.get('docs', 'project/plan');
    return { count: records.length, reasons: records.map((r) => r.reason), bContent: docB?.content ?? '', bRev: docB?.rev };
  });
  check('快速切换目标：A 的后到响应归档为只读记录', switchInfo.reasons.includes('target_switched'), JSON.stringify(switchInfo.reasons));
  check('最终确认优先：project/plan 提交了确认内容', String(switchInfo.bContent).includes('最终确认'), `rev=${switchInfo.bRev}`);
  await page.screenshot({ path: join(SHOT_DIR, '05-switch-readonly.png'), fullPage: true });

  // ---- Phase 4: second tab shares IndexedDB; identity release propagates --
  const page2 = await context.newPage();
  page2.on('pageerror', (err) => errors.push(`page2 pageerror: ${err.message}`));
  page2.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`page2 console.error: ${msg.text()}`);
  });
  await page2.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitFor(() => page2.evaluate(() => Boolean(window.__arb?.engine)), { label: 'page2 boot' });
  const tab1Id = await state(page, () => window.__arb.tabId);
  const tab2Id = await state(page2, () => window.__arb.tabId);
  check('两个标签页获得不同的队列身份', Boolean(tab1Id && tab2Id && tab1Id !== tab2Id), `${tab1Id} vs ${tab2Id}`);
  await sleep(2600);
  const goIds = await fetch(`${BASE}/api/identities`).then((r) => r.json()).catch(() => null);
  const goHasTab2 = (goIds?.payload?.identities || []).some((i) => i.tabId === tab2Id && i.state === 'active');
  check('新标签页身份心跳到达 Go 服务', goHasTab2, tab2Id);

  console.log('STEP phase4: open locks tab on page1');
  await page.evaluate(() => document.querySelector('[data-tab="locks"]')?.click());
  await waitFor(() => page.$('#panel-locks [data-act="release-identity"]'), { timeout: 8000, label: 'release button rendered' });
  console.log('STEP phase4: release page1 identity');
  await page.evaluate(() => document.querySelector('#panel-locks [data-act="release-identity"]')?.click());
  await waitFor(() => state(page2, async (id) => {
    const identity = await window.__arb.db.get('identities', id);
    return identity?.state === 'released';
  }, tab1Id), { timeout: 7000, label: 'release propagated to page2 via IndexedDB' });
  check('释放本页身份后，另一标签页通过共享 IndexedDB 看到 released', true);
  console.log('STEP phase4: screenshot page2 locks');
  await page2.screenshot({ path: join(SHOT_DIR, '06-tab2-locks.png'), fullPage: true });

  console.log('STEP phase4: close page2 (beacon release)');
  await page2.close();
  await waitFor(async () => {
    const envelope = await fetch(`${BASE}/api/identities`).then((r) => r.json()).catch(() => null);
    const identity = (envelope?.payload?.identities || []).find((i) => i.tabId === tab2Id);
    return identity?.state === 'released';
  }, { timeout: 10000, interval: 300, label: 'page2 close beacon release' });
  check('关闭标签页时 sendBeacon 释放 Go 侧队列身份', true);
  console.log('STEP phase4: all phase-4 checks done');

  await browser.close();
  if (server) server.kill();
  const failed = results.filter((r) => !r.ok);
  writeFileSync(join(SHOT_DIR, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  console.log(`\nE2E: ${results.length - failed.length}/${results.length} checks passed`);
  if (errors.length) console.log('browser errors:', errors.slice(0, 5));
  if (failed.length || errors.some((e) => !e.includes('favicon'))) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('E2E fatal:', err);
  process.exit(1);
});
