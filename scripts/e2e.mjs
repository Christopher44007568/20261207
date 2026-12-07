// Browser end-to-end smoke for 多密度排期网格 (Playwright + cached Chromium).
// Spawns the Go proxy itself unless BASE is provided. Run: npm run e2e

import { createRequire } from 'node:module';
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/hj/pwtest/node_modules/playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 18013);
const BASE = process.env.BASE || `http://127.0.0.1:${PORT}`;
const EXE = '/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const SHOT_DIR = '/tmp/rec0013';
fs.mkdirSync(SHOT_DIR, { recursive: true });

const failures = [];
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}${extra ? ` :: ${extra}` : ''}`);
  if (!cond) failures.push(name);
};

let server = null;
if (!process.env.BASE) {
  execSync('go build -o /tmp/schedproxy-e2e ./cmd/schedproxy', { cwd: ROOT, stdio: 'inherit' });
  server = spawn('/tmp/schedproxy-e2e', ['-addr', `127.0.0.1:${PORT}`, '-web', path.join(ROOT, 'web')], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => process.stdout.write(`[proxy] ${d}`));
  server.stderr.on('data', (d) => process.stderr.write(`[proxy] ${d}`));
}

async function waitHealthy() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('proxy did not become healthy');
}

const browser = await chromium.launch({
  headless: true,
  executablePath: fs.existsSync(EXE) ? EXE : undefined,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', (err) => pageErrors.push(String(err)));
page.on('console', (msg) => {
  if (msg.type() !== 'error') return;
  const text = msg.text();
  // Generic browser resource-status logs accompany the deliberately injected
  // 500 / missing favicon flows; real JS failures surface as pageerror or
  // distinct console errors and are still asserted below.
  if (text.includes('favicon') || /Failed to load resource/.test(text)) return;
  consoleErrors.push(text);
});

try {
  await waitHealthy();
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle', timeout: 20000 });
  await page.waitForSelector('#gridCanvas .event-block', { timeout: 10000 });

  check('标题为多密度排期网格', (await page.textContent('h1')).includes('多密度排期网格'));
  const health = await page.textContent('#healthBadge');
  check('Go 代理健康徽章在线', health.includes('在线') && health.includes('sched-grid/v1.3.0'), health);
  check('初始渲染 15 个事件块', await page.locator('#gridCanvas .event-block').count() === 15);
  check('初始渲染 4 个资源行', await page.locator('#gridCanvas .grid-row').count() === 4);
  check('环节身份三元组完整',
    (await page.textContent('#stageVersionValue')).includes('sched-grid/v1.3.0')
    && (await page.textContent('#stageFailureNodeValue')).trim() === 'build-layout'
    && (await page.textContent('#stageSourceValue')).includes('Go 请求代理'));
  check('环节状态徽章为进行中', (await page.textContent('#stageStateBadge')).includes('环节进行中'));

  const evt12 = '[data-event-id="evt-12"]';
  const widthOf = async () => parseFloat(await page.locator(evt12).evaluate((el) => el.style.width));
  const startOf = async () => page.locator(evt12).getAttribute('data-start-ms');
  const widthStandard = await widthOf();
  const startStandard = await startOf();

  await page.click('.density-btn[data-density="compact"]');
  await page.waitForSelector('.density-btn[data-density="compact"].active');
  const widthCompact = await widthOf();
  check('紧凑档缩小时间刻度（块变窄）', widthCompact < widthStandard, `compact=${widthCompact} standard=${widthStandard}`);
  check('切密度不改变事件真实起止时间', (await startOf()) === startStandard);
  check('紧凑按钮 aria-pressed', await page.locator('.density-btn[data-density="compact"]').getAttribute('aria-pressed') === 'true');

  await page.click('.density-btn[data-density="loose"]');
  await page.waitForSelector('.density-btn[data-density="loose"].active');
  const widthLoose = await widthOf();
  check('宽松档放大时间刻度（块变宽）', widthLoose > widthStandard, `loose=${widthLoose} standard=${widthStandard}`);
  check('宽松档时间字段仍不变', (await startOf()) === startStandard);

  await page.click('.density-btn[data-density="standard"]');
  await page.waitForSelector('.density-btn[data-density="standard"].active');
  check('回到标准档块宽恢复', Math.abs((await widthOf()) - widthStandard) < 0.6);

  // Scroll anchor: scroll standard to 120px, switch away and back.
  await page.locator('#gridScroll').evaluate((el) => { el.scrollLeft = 120; });
  await page.waitForTimeout(120);
  const anchorBefore = await page.evaluate(() => window.__sched.stage.anchors.get('standard')?.scrollLeft);
  check('滚动锚点已记录为标准档 120px', Math.abs(anchorBefore - 120) < 2, `anchor=${anchorBefore}`);
  await page.click('.density-btn[data-density="compact"]');
  await page.waitForTimeout(150);
  await page.click('.density-btn[data-density="standard"]');
  await page.waitForTimeout(200);
  const scrollBack = await page.locator('#gridScroll').evaluate((el) => el.scrollLeft);
  check('返回原密度后滚动锚点恢复', Math.abs(scrollBack - 120) <= 2, `scrollLeft=${scrollBack}`);

  // Selection survives density round-trip.
  await page.click('[data-event-id="evt-03"]');
  await page.waitForFunction(() => document.querySelector('#eventDetail')?.textContent.includes('灯光调整与试拍'));
  check('点击事件后详情展示标题', (await page.textContent('#eventDetail')).includes('灯光调整与试拍'));
  check('选中块带 selected 类', (await page.locator('.event-block.selected').getAttribute('data-event-id')) === 'evt-03');
  check('选中稳定标识进入状态', await page.evaluate(() => window.__sched.stage.selectedId) === 'evt-03');
  await page.screenshot({ path: `${SHOT_DIR}/e2e-1-selected.png` });

  // Filter switch must not drop the selection.
  await page.selectOption('#filterCategory', '会议');
  await page.waitForFunction(() => document.querySelectorAll('#gridCanvas .event-block').length === 4);
  check('分类筛选后只剩 4 个会议块', await page.locator('#gridCanvas .event-block').count() === 4);
  check('筛选后当前选中未被删除', await page.evaluate(() => window.__sched.stage.selectedId) === 'evt-03');
  const detailWhileFiltered = await page.textContent('#eventDetail');
  check('筛选隐藏选中事件时详情仍保留', detailWhileFiltered.includes('灯光调整与试拍') && detailWhileFiltered.includes('被当前筛选隐藏'));
  await page.click('#resetFiltersBtn');
  await page.waitForFunction(() => document.querySelectorAll('#gridCanvas .event-block').length === 15);
  check('重置筛选后 15 块恢复且选中仍在',
    await page.locator('.event-block.selected').getAttribute('data-event-id') === 'evt-03');

  // Close and re-enter: triple mandatory and reloaded.
  await page.click('#closeStageBtn');
  await page.waitForFunction(() => document.querySelector('#stageStateBadge')?.textContent.includes('环节已关闭'));
  check('关闭环节后徽章为已关闭', (await page.textContent('#stageStateBadge')).includes('环节已关闭'));
  await page.click('#enterStageBtn');
  await page.waitForFunction(() => document.querySelector('#stageVersionValue')?.textContent.includes('sched-grid/v1.3.0')
    && document.querySelector('#stageStateBadge')?.textContent.includes('环节进行中'));
  check('重新进入后三元组再次齐全', (await page.textContent('#stageFailureNodeValue')).trim() === 'build-layout');
  const enterCount = await page.locator('.history-badge.badge-stage-enter').count();
  check('历史区记录两次进入（初次+重进）', enterCount >= 2, `enterBadges=${enterCount}`);

  // Incomplete descriptor is rejected with the missing field named.
  await page.selectOption('#descFaultSelect', 'failureNode');
  await page.click('#reenterFaultBtn');
  await page.waitForSelector('#errorPanel:not([hidden])', { timeout: 8000 });
  const faultMsg = await page.textContent('#errorMessage');
  check('缺少失败节点的描述被拒绝并提示', faultMsg.includes('failureNode') && faultMsg.includes('失败节点'), faultMsg);
  await page.selectOption('#descFaultSelect', '');
  await page.click('#reenterFaultBtn');
  await page.waitForFunction(() => document.querySelector('#errorPanel')?.hidden === true
    && document.querySelectorAll('#gridCanvas .event-block').length === 15);
  check('完整描述重新进入后错误面板消失、网格恢复', true);

  // Confirm then late response must not overwrite confirmation.
  await page.click('#confirmBtn');
  await page.waitForSelector('#eventDetail .detail-confirmed', { timeout: 5000 });
  check('确认后详情出现确认标识', (await page.textContent('#eventDetail')).includes('已确认 cfm-'));
  await page.click('#lateBtn');
  await page.waitForSelector('.history-response-rejected', { timeout: 8000 });
  await page.waitForFunction(() => document.querySelector('#noticeBar')?.textContent.includes('迟到响应已拒收'), { timeout: 8000 });
  check('迟到响应被归入拒收历史', (await page.locator('.history-response-rejected').first().textContent()).includes('响应拒收'));
  check('拒收提示不覆盖确认', await page.evaluate(() => {
    const s = window.__sched.stage;
    return s.confirmation?.selectedId === 'evt-03' && s.guard.confirmed === true && s.events.length === 15;
  }));
  await page.screenshot({ path: `${SHOT_DIR}/e2e-2-confirmed-late.png` });

  // Remove source object: old response archived to history.
  await page.click('#removeSourceBtn');
  await page.waitForSelector('#sourceBanner:not([hidden])', { timeout: 5000 });
  await page.waitForSelector('.history-response-archived', { timeout: 5000 });
  const archiveOk = await page.evaluate(() => {
    const s = window.__sched.stage;
    const archived = s.history.list().find((e) => e.kind === 'response-archived');
    return s.sourceRemoved === true && archived?.snapshot?.events?.length === 15
      && archived.reason === 'source-removed';
  });
  check('移除来源后旧响应归档（15 事件快照）', archiveOk);
  check('移除来源后网格仍保留归档快照与选中',
    (await page.locator('#gridCanvas .event-block').count()) === 15
    && await page.locator('.event-block.selected').getAttribute('data-event-id') === 'evt-03');

  // Failure injection names the node.
  await page.selectOption('#failNodeSelect', 'resolve-source');
  await page.click('#injectFailBtn');
  await page.waitForSelector('#errorPanel:not([hidden])', { timeout: 8000 });
  check('注入失败显示失败节点', (await page.textContent('#errorNode')).trim() === 'resolve-source');
  await page.click('#dismissErrorBtn');
  await page.waitForFunction(() => document.querySelector('#errorPanel')?.hidden === true);

  // Reset proxy restores the source and grid.
  await page.click('#resetProxyBtn');
  await page.waitForFunction(() => document.querySelector('#sourceBanner')?.hidden === true
    && document.querySelectorAll('#gridCanvas .event-block').length === 15, { timeout: 10000 });
  check('重置代理后来源恢复、网格重新加载', true);
  await page.screenshot({ path: `${SHOT_DIR}/e2e-3-final.png`, fullPage: false });

  check('无未捕获页面异常', pageErrors.length === 0, pageErrors.join(' | '));
  check('无关键 console 错误', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (error) {
  console.log('E2E_EXCEPTION', error.stack || String(error));
  failures.push('e2e exception');
  await page.screenshot({ path: `${SHOT_DIR}/e2e-error.png` }).catch(() => {});
} finally {
  await browser.close();
  if (server) {
    server.kill('SIGTERM');
  }
}

console.log(failures.length === 0 ? 'E2E_ALL_PASS' : `E2E_FAILURES=${failures.length}: ${failures.join('; ')}`);
process.exit(failures.length === 0 ? 0 : 1);
