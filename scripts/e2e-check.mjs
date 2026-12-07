#!/usr/bin/env node
// 布局稳定性回归器端到端校验（Playwright，零项目依赖）。
// 用法：先启动 `npm run server`（或 /tmp/lr-regressor），再 `node scripts/e2e-check.mjs`。
// 可选环境变量：LR_BASE（默认 http://127.0.0.1:8057）、LR_CHROME（Chrome 可执行路径）。
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const shotDir = resolve(here, '..', 'artifacts', 'e2e');
mkdirSync(shotDir, { recursive: true });

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  const require = createRequire(process.env.LR_PLAYWRIGHT_DIR ?? '/home/hj/pwtest/');
  ({ chromium } = require('playwright'));
}

const BASE = process.env.LR_BASE ?? 'http://127.0.0.1:8057';
const failures = [];
const checks = [];
function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail: String(detail).slice(0, 300) });
  if (!condition) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 160)})` : ''}`);
}

const chromeCandidates = [
  process.env.LR_CHROME,
  '/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  '/home/hj/.cache/ms-playwright/chromium-1234/chrome-linux/chrome',
].filter(Boolean);
const executablePath = chromeCandidates.find((p) => existsSync(p));

const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : {}),
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const consoleErrors = [];
page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
const badResponses = [];
page.on('response', (resp) => {
  if (resp.status() >= 500) badResponses.push(`${resp.status()} ${resp.url()}`);
});

const shot = async (name) => { await page.screenshot({ path: resolve(shotDir, `${name}.png`) }).catch(() => {}); };
const row = (scenario, id) => `[data-finding-id="${scenario}:${id}"]`;
const waitRows = async (selector, timeout = 30000) => page.waitForSelector(selector, { timeout });

try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#scenario-list .lr-scenario-card', { timeout: 15000 });
  check('三个场景卡片渲染', await page.locator('#scenario-list .lr-scenario-card').count() === 3);
  check('锁定素材版本芯片展示', await page.locator('#asset-chips .lr-asset-chip').count() >= 4,
    await page.locator('#asset-chips').innerText());
  check('默认阈值为 2px', await page.inputValue('#threshold-input') === '2');
  check('初始结果区为空提示', (await page.locator('#result-body').innerText()).includes('运行回归'));
  await shot('01-initial');

  // ---- 字体替换场景：真实位移 + 隐藏元素隔离 + 冲突定位 ----
  await page.click('#run-active-btn');
  await waitRows(`${row('font-replacement', 'page-footer')}.is-moved`);
  await page.waitForTimeout(300);
  const fontMoved = await page.locator('#result-body .lr-finding.is-moved').count();
  check('字体场景产生真实位移行（>=10）', fontMoved >= 10, `moved=${fontMoved}`);
  check('字体位移幅度约 -25px（固定宽度样本重排）',
    (await page.locator(`${row('font-replacement', 'card-grid')} .lr-finding-row2`).innerText()).includes('-25.00'));
  check('旧版徽标变更后隐藏并归入隐藏区', await page.locator(`${row('font-replacement', 'legacy-badge')}.is-hidden`).count() === 1);
  check('始终隐藏的调试面板不计入位移', await page.locator(`${row('font-replacement', 'hidden-debug')}.is-hidden`).count() === 1);
  check('字体冲突码 FONT_METRICS 下发', await page.locator('#result-body .lr-conflict-tag').allTextContents()
    .then((tags) => tags.includes('FONT_METRICS')));
  check('汇总芯片包含真实位移计数', (await page.locator('#summary-chips').innerText()).includes('真实位移'));
  check('运行横幅说明隐藏元素未计入', (await page.locator('#run-banner').innerText()).includes('隐藏'));
  await shot('02-font-results');

  await page.click(row('font-replacement', 'card-1'));
  await page.waitForSelector('#lr-stage .lr-locate', { timeout: 8000 });
  check('定位后舞台元素出现高亮', await page.locator('#lr-stage [data-lr-id="card-1"].lr-locate').count() === 1);
  check('冲突卡片展示具体冲突码与来源',
    (await page.locator('#conflict-card').isVisible())
    && (await page.locator('#conflict-body').innerText()).includes('FONT_METRICS')
    && (await page.locator('#conflict-body').innerText()).includes('DejaVu Serif'));
  await shot('03-locate-conflict');

  // ---- 标记可接受位移 → 重跑同一场景 → 稳定比较 ----
  await page.locator(`${row('font-replacement', 'page-footer')} [data-action="accept"]`).click();
  await page.waitForSelector(`${row('font-replacement', 'page-footer')} .lr-status-badge.s-accepted`, { timeout: 5000 });
  check('标记后即时重判为已接受', await page.locator(`${row('font-replacement', 'page-footer')} .s-accepted`).count() === 1);
  check('出现成功 toast', await page.locator('.lr-toast.is-ok').isVisible());
  await page.click('#rerun-btn');
  await page.waitForSelector('.lr-stability.ok', { timeout: 40000 });
  const stabilityText = await page.locator('.lr-stability').innerText();
  check('重跑同一场景得到稳定向量（最大偏差 0px）', stabilityText.includes('0.00px'), stabilityText);
  await page.waitForSelector(`${row('font-replacement', 'page-footer')} .lr-status-badge.s-accepted`, { timeout: 15000 });
  check('重跑后服务端按标记策略判定 page-footer 可接受',
    await page.locator(`${row('font-replacement', 'page-footer')} .s-accepted`).count() === 1);
  await shot('04-rerun-accepted');

  // ---- 图像插入场景 ----
  await page.click('#scenario-list .lr-scenario-card[data-id="image-insertion"]');
  await page.waitForSelector('#lr-stage [data-lr-id="img-skeleton"]', { timeout: 8000 });
  check('切换图像场景后舞台回到基线（无插入图）', await page.locator('#lr-stage [data-lr-id="fig-insert"]').count() === 0);
  await page.click('#run-active-btn');
  await waitRows(`${row('image-insertion', 'fig-insert')}.is-added`);
  await page.waitForTimeout(300);
  const imgInfo = await page.$eval('#lr-stage img[data-lr-id="fig-insert"]', (el) => ({
    naturalWidth: el.naturalWidth, complete: el.complete,
  }));
  check('插入图片使用锁定素材且真实解码（640px）', imgInfo.complete && imgInfo.naturalWidth === 640, JSON.stringify(imgInfo));
  check('图像冲突码 IMAGE_INSERTION', await page.locator('#result-body .lr-conflict-tag').allTextContents()
    .then((t) => t.includes('IMAGE_INSERTION')));
  check('图片骨架隐藏且不计入位移', await page.locator(`${row('image-insertion', 'img-skeleton')}.is-hidden`).count() === 1);
  const gridDelta = await page.locator(`${row('image-insertion', 'card-grid')} .lr-finding-row2`).innerText();
  check('图像插入推动下游 card-grid 下移', /Δy \+(\d+\.?\d*)/.test(gridDelta), gridDelta.replace(/\n/g, ' '));
  await shot('05-image-insertion');

  // ---- 异步区块场景（片段来自 Go 处理器）----
  await page.click('#scenario-list .lr-scenario-card[data-id="async-block"]');
  await page.click('#run-active-btn');
  await waitRows(`${row('async-block', 'async-panel')}.is-added`, 40000);
  await page.waitForTimeout(300);
  check('异步面板由 Go 端点注入舞台', await page.locator('#lr-stage [data-lr-id="async-panel"]').count() === 1);
  check('异步冲突码 ASYNC_BLOCK_APPEAR', await page.locator('#result-body .lr-conflict-tag').allTextContents()
    .then((t) => t.includes('ASYNC_BLOCK_APPEAR')));
  const skeletonHidden = await page.$eval('#lr-stage [data-lr-id="async-skeleton"]', (el) => el.hidden);
  check('异步骨架在区块到达后隐藏', skeletonHidden === true);
  check('异步场景页脚发生真实位移', await page.locator(`${row('async-block', 'page-footer')}.is-moved`).count() === 1);
  await shot('06-async-block');

  // ---- 全部场景并发：Go 分别下发，UI 分标签展示 ----
  await page.click('[data-action="run-all"]');
  await page.waitForSelector('#result-tabs .lr-result-tab', { timeout: 15000 });
  check('并发运行出现 3 个场景结果标签', await page.locator('#result-tabs .lr-result-tab').count() === 3);
  await page.waitForSelector('#run-banner .lr-banner', { timeout: 40000 });
  await page.waitForFunction(() => (document.getElementById('run-banner')?.innerText ?? '').includes('个场景结果已分别下发'), null, { timeout: 40000 });
  for (const sid of ['font-replacement', 'image-insertion', 'async-block']) {
    await page.click(`#result-tabs .lr-result-tab[data-id="${sid}"]`);
    await page.waitForTimeout(150);
    const n = await page.locator('#result-body .lr-finding').count();
    check(`并发结果标签 ${sid} 有元素结论`, n >= 5, `rows=${n}`);
  }
  await shot('07-batch-concurrent');

  // ---- 失败隔离：故障注入后不得展示混合结果 ----
  await page.check('#fault-toggle');
  await page.click('#run-active-btn');
  await page.waitForSelector('#run-banner .lr-banner-error', { timeout: 30000 });
  await page.waitForTimeout(300);
  check('失败横幅展示明确错误', (await page.locator('#run-banner').innerText()).includes('失败'));
  check('失败后结果区无任何旧/混合 finding 行', await page.locator('#result-body .lr-finding').count() === 0);
  check('失败提示说明已隔离混合结果', (await page.locator('#result-body').innerText()).includes('混合'));
  check('失败后汇总芯片清空', (await page.locator('#summary-chips').innerText()).trim() === '');
  await shot('08-failure-isolation');

  // ---- 关闭故障后恢复，结果重新完整 ----
  await page.uncheck('#fault-toggle');
  await page.click('#run-active-btn');
  await waitRows(`${row('async-block', 'page-footer')}.is-moved`, 40000);
  check('故障解除后运行恢复成功', await page.locator('#run-banner .lr-banner-error').count() === 0);
  await shot('09-recovery');

  // ---- 重复触发同类动作：5 代并发，只有最新一代结果 ----
  await page.evaluate(() => {
    const app = window.LayoutRegression.app;
    return Promise.all(Array.from({ length: 5 }, () => app.startRun(['font-replacement'])));
  });
  await page.waitForSelector('.lr-stability.ok', { timeout: 60000 });
  await page.waitForTimeout(500);
  const dupInfo = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('#result-body [data-finding-id]')].map((el) => el.dataset.findingId);
    return { total: ids.length, unique: new Set(ids).size, errors: document.querySelectorAll('#run-banner .lr-banner-error').length };
  });
  check('重复运行后无重复/混合行（id 唯一）', dupInfo.total === dupInfo.unique && dupInfo.total >= 20, JSON.stringify(dupInfo));
  check('竞态收尾无错误横幅', dupInfo.errors === 0);
  await shot('10-rapid-reruns');

  // ---- 关闭并重新进入：专属状态销毁，全新实例 ----
  await page.click('[data-action="close-app"]');
  await page.waitForSelector('#lr-launch:not([hidden])', { timeout: 5000 });
  check('关闭后显示启动屏', await page.locator('#lr-launch').isVisible());
  check('关闭后控制器专属状态已销毁（state=null）', await page.evaluate(() => window.LayoutRegression.state()) === null);
  await page.click('[data-action="open-app"]');
  await page.waitForFunction(
    () => window.LayoutRegression.app && window.LayoutRegression.state()?.status === 'idle',
    null, { timeout: 15000 },
  );
  await page.waitForFunction(() => document.querySelectorAll('#result-body .lr-finding').length === 0, null, { timeout: 10000 });
  await page.waitForFunction(() => window.LayoutRegression.app?.catalog?.length === 3, null, { timeout: 15000 });
  await page.waitForSelector('#scenario-list .lr-scenario-card', { timeout: 15000 });
  check('重进后阈值恢复默认 2px', await page.inputValue('#threshold-input') === '2');
  check('重进后结果区为全新空状态', await page.locator('#result-body .lr-finding').count() === 0);
  await page.click('#run-active-btn');
  await waitRows('#result-body .lr-finding.is-moved', 40000);
  check('重进后新实例可正常运行且无重复监听', await page.locator('#result-body .lr-finding').count() >= 20);
  await shot('11-reopen-fresh-state');

  // ---- 清理场景：场景复位，历史证据保留 ----
  const evidenceBefore = await page.evaluate(async () => (await (await fetch('/api/evidence')).json()).evidence.length);
  await page.click('[data-action="clean-scenario"]');
  await page.waitForTimeout(200);
  await page.click('[data-action="clean-scenario"]');
  await page.waitForSelector('.lr-toast.is-ok', { timeout: 8000 });
  const toastText = await page.locator('.lr-toast').innerText();
  check('清理成功并提示历史证据保留', toastText.includes('历史证据') && toastText.includes('保留'), toastText);
  const evidenceAfter = await page.evaluate(async () => (await (await fetch('/api/evidence')).json()).evidence.length);
  check('清理场景未删除历史证据（数量不减）', evidenceAfter >= evidenceBefore, `${evidenceBefore} -> ${evidenceAfter}`);
  const badgeReset = await page.$eval('#lr-stage [data-lr-id="legacy-badge"]', (el) => !el.hidden);
  const altRemoved = await page.$eval('#lr-stage', (el) => !el.classList.contains('lr-font-alt'));
  check('清理后舞台回到基线（徽标可见、字体类移除）', badgeReset && altRemoved);
  await shot('12-clean-keeps-evidence');
} catch (err) {
  failures.push('E2E 流程异常: ' + (err.stack || err.message));
  console.error('E2E ERROR', err);
  await shot('error').catch(() => {});
} finally {
  await page.waitForTimeout(300);
  const unexpectedConsole = consoleErrors.filter((text) => !/Failed to load resource: the server responded with a status of 500/.test(text));
  check('浏览器无未捕获错误/非预期控制台错误', unexpectedConsole.length === 0, unexpectedConsole.slice(0, 3).join(' | '));
  check('故障注入确实产生了 500 响应', badResponses.some((r) => r.includes('/api/regression/dispatch')), badResponses.join('; '));
  writeFileSync(resolve(shotDir, 'checks.json'), JSON.stringify({ base: BASE, checks, failures, consoleErrors }, null, 2));
  await browser.close();
  console.log(`\n${checks.length - failures.length}/${checks.length} 项检查通过`);
  if (failures.length) {
    console.log('失败项:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
  console.log('E2E 全部通过');
}
