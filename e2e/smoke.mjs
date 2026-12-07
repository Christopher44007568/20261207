// e2e/smoke.mjs — 键盘专用冒烟：启动 Go 桩，用 Playwright 真实键盘事件走完全流程。
// 运行：npm run e2e（需要 Playwright 与 Chromium；可用 PLAYWRIGHT_CHROMIUM 指定可执行文件）。

import { spawn, execSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtimeDir = path.join(root, ".runtime");
mkdirSync(runtimeDir, { recursive: true });
const BASE = process.env.BASE || "http://127.0.0.1:18077";
const PORT = new URL(BASE).port;
const failures = [];
const checks = [];

function check(condition, message) {
  checks.push({ ok: Boolean(condition), message });
  console.log(`${condition ? "PASS" : "FAIL"} - ${message}`);
  if (!condition) failures.push(message);
}

async function loadChromium() {
  try {
    const pw = await import("playwright");
    return pw.chromium;
  } catch {
    const fallback = process.env.PLAYWRIGHT_MODULE ||
      "/home/hj/pwtest/node_modules/playwright/index.mjs";
    const pw = await import(fallback);
    return pw.chromium;
  }
}

function startServer() {
  const bin = path.join(runtimeDir, "keyannot");
  console.log("构建 Go 桩二进制（含嵌入前端）…");
  execSync("go build -o .runtime/keyannot ./cmd/keyannot", { cwd: root, stdio: "inherit" });
  writeFileSync(path.join(runtimeDir, "e2e-server.log"), "");
  const out = createWriteStream(path.join(runtimeDir, "e2e-server.log"));
  const server = spawn(bin, ["-addr", `127.0.0.1:${PORT}`, "-stub-latency-ms", "30"], {
    cwd: root,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.pipe(out);
  server.stderr.pipe(out);
  return server;
}

async function waitForHealth(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/v1/health`);
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

const LABEL_IDS = ["defect", "feature", "consult", "logistics", "praise", "other"];
const pad = (n) => `kb-${String(n).padStart(4, "0")}`;

const server = startServer();
let browser;
try {
  if (!(await waitForHealth())) throw new Error("Go 桩服务未在超时内启动");
  const chromium = await loadChromium();
  const exeCandidates = [
    process.env.PLAYWRIGHT_CHROMIUM,
    "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "/home/hj/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome",
  ].filter(Boolean);
  const executablePath = exeCandidates.find((p) => existsSync(p));
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const consoleErrors = [];
  page.on("console", (msg) => {
    // 桩对失败项返回 502 是预期联调行为，浏览器会产生资源级噪声；
    // 真正的页面脚本错误与非提交接口异常另行收集。
    if (msg.type() === "error" && !/Failed to load resource/.test(msg.text())) {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message}`));
  const submitBodies = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/v1/annotations/submit") && req.method() === "POST") {
      try { submitBodies.push(JSON.parse(req.postData())); } catch {}
    }
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && !res.url().includes("/api/v1/annotations/submit")) {
      consoleErrors.push(`unexpected ${res.status()} ${res.url()}`);
    }
  });

  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="queue-row-kb-0001"]', { timeout: 10000 });

  check((await page.locator('[data-testid^="queue-row-kb-"]').count()) === 24, "初始渲染 24 条队列行");
  check((await page.textContent('[data-testid="api-version"]')).includes("keyannot.api.v1"), "契约版本标识显示");

  await page.locator('[data-testid="workbench"]').focus();
  check((await page.textContent('[data-testid="current-id"]')).trim() === "kb-0001", "初始当前样本为 kb-0001");

  // 键盘逐条标注前 22 条（数字键选标签 + 方向键下一条）。
  for (let i = 0; i < 22; i += 1) {
    const id = pad(i + 1);
    const key = String((i % 6) + 1);
    await page.keyboard.press(key);
    const state = await page.evaluate(() => window.keyAnnotator.getState());
    check(state.working[id] === LABEL_IDS[i % 6], `数字键 ${key} 为 ${id} 写入草稿（按 ID）`);
    if (i < 21) await page.keyboard.press("ArrowRight");
  }
  check((await page.textContent('[data-testid="current-id"]')).trim() === "kb-0022", "连续跳转后当前样本为 kb-0022");
  check(
    (await page.locator('[data-testid="label-btn-logistics"][aria-pressed="true"]').count()) === 1,
    "最后一次标签（4 物流）在调色板呈选中态",
  );

  // 排序变化：当前样本按稳定 ID 保持，队列顺序改变，草稿不错位。
  await page.selectOption('[data-testid="sort-select"]', "time-desc");
  await page.locator('[data-testid="workbench"]').focus();
  check((await page.textContent('[data-testid="current-id"]')).trim() === "kb-0022", "排序后当前样本仍为 kb-0022");
  const firstRowId = await page.locator('[data-testid="queue"] .queue-row').first().getAttribute("data-id");
  check(firstRowId === "kb-0024", `时间倒序首行是 kb-0024（实际 ${firstRowId}）`);
  const afterSort = await page.evaluate(() => window.keyAnnotator.getState());
  check(afterSort.working["kb-0003"] === "consult", "排序后 kb-0003 的草稿仍跟随样本");

  // 筛选隐藏当前样本：光标 ID 保持，提示出现，草稿不丢。
  await page.selectOption('[data-testid="filter-select"]', "unlabeled");
  await page.locator('[data-testid="workbench"]').focus();
  const visibleAfterFilter = await page.locator('[data-testid="queue"] .queue-row').count();
  check(visibleAfterFilter === 2, `未标注筛选只显示 kb-0023/kb-0024（实际 ${visibleAfterFilter} 行）`);
  check((await page.textContent('[data-testid="current-id"]')).trim() === "kb-0022", "筛选后当前样本仍按 ID 保持 kb-0022");
  check(await page.locator('[data-testid="filter-notice"]').isVisible(), "当前样本不在视图时显示错位防护提示");
  await page.selectOption('[data-testid="filter-select"]', "all");
  await page.selectOption('[data-testid="sort-select"]', "seq");
  await page.locator('[data-testid="workbench"]').focus();
  check((await page.locator('[data-testid="queue"] .queue-row').count()) === 24, "切回全部+编号排序恢复 24 行");

  // 撤销恢复原标签与队列位置：先撤销 kb-0022。
  await page.keyboard.press("Control+z");
  let st = await page.evaluate(() => window.keyAnnotator.getState());
  check(st.cursorId === "kb-0022" && st.working["kb-0022"] === null, "Ctrl+Z 撤销 kb-0022 标签并回到该队列位置");

  // 跨位置撤销：走到 kb-0007 改标签，再跳到 kb-0012，撤销应把光标带回 kb-0007。
  for (let i = 0; i < 15; i += 1) await page.keyboard.press("ArrowLeft");
  check((await page.textContent('[data-testid="current-id"]')).trim() === "kb-0007", "左移 15 次到达 kb-0007");
  await page.keyboard.press("2"); // defect -> feature
  for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowRight");
  check((await page.textContent('[data-testid="current-id"]')).trim() === "kb-0012", "右移 5 次到达 kb-0012");
  await page.keyboard.press("Control+z");
  st = await page.evaluate(() => window.keyAnnotator.getState());
  check(st.cursorId === "kb-0007", "跨样本撤销后队列位置回到被修改的 kb-0007");
  check(st.working["kb-0007"] === "defect", "撤销恢复 kb-0007 的原标签 defect");
  check((await page.textContent('[data-testid="current-id"]')).trim() === "kb-0007", "卡片当前样本同步回到 kb-0007");

  // 范围受限批量：X 勾选 kb-0007，Shift+Right 扩展到 kb-0009，Ctrl+Enter 只处理这 3 条。
  await page.keyboard.press("x");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  st = await page.evaluate(() => window.keyAnnotator.getState());
  check(st.selectedIds.length === 3 && ["kb-0007", "kb-0008", "kb-0009"].every((id) => st.selectedIds.includes(id)),
    `Shift 区间选择恰好 3 条（实际 ${st.selectedIds.join(",")}）`);
  const requestsBeforeScopeBatch = submitBodies.length;
  await page.keyboard.press("Control+Enter");
  await page.waitForFunction(
    () => window.keyAnnotator.getState().run?.status === "done",
    null, { timeout: 20000 },
  );
  st = await page.evaluate(() => window.keyAnnotator.getState());
  check(st.run.order.length === 3 && st.run.order.every((id) => ["kb-0007", "kb-0008", "kb-0009"].includes(id)),
    "第一批批量只处理选择范围 3 条");
  const scopeSent = submitBodies.slice(requestsBeforeScopeBatch).map((b) => b.sampleId).sort();
  check(JSON.stringify(scopeSent) === JSON.stringify(["kb-0007", "kb-0008", "kb-0009"]),
    `实际提交请求只含范围内样本（${scopeSent.join(",")}）`);
  check(st.run.counts.success + st.run.counts.failed + st.run.counts.skipped === 3, "第一批三分类合计 3");
  const scopeAccepted = await page.evaluate(
    async () => (await fetch("/api/v1/annotations/accepted")).json(),
  );
  const scopeAcceptedCount = scopeAccepted.accepted.length;

  // 全选当前视图并批量：24 条中未标注的 kb-0022/23/24 应进入“跳过”。
  await page.keyboard.press("Control+a");
  st = await page.evaluate(() => window.keyAnnotator.getState());
  check(st.selectedIds.length === 24, `Ctrl+A 选择当前视图 24 条（实际 ${st.selectedIds.length}）`);
  const expectedSkipped = Object.values(st.working).filter((v) => v === null).length;
  await page.keyboard.press("Control+Enter");
  await page.waitForFunction(
    () => {
      const r = window.keyAnnotator.getState().run;
      return r && r.status === "done" && r.order.length === 24;
    },
    null, { timeout: 30000 },
  );
  st = await page.evaluate(() => window.keyAnnotator.getState());
  const c1 = st.run.counts;
  check(c1.skipped === expectedSkipped && c1.skipped === 3, `跳过项为无草稿样本 ${expectedSkipped}（界面 ${c1.skipped}）`);
  check(c1.success > 0 && c1.failed > 0, `混合桩首批同时保留成功 ${c1.success} 与失败 ${c1.failed}`);
  check((await page.textContent('[data-testid="success-count"]')).trim() === String(c1.success), "成功计数与账本一致");
  check((await page.textContent('[data-testid="failed-count"]')).trim() === String(c1.failed), "失败计数与账本一致");
  check((await page.textContent('[data-testid="skipped-count"]')).trim() === String(c1.skipped), "跳过计数与账本一致");
  check((await page.locator('[data-testid^="result-failed-"]').count()) === c1.failed, "失败栏逐条渲染失败项");
  check(await page.locator('[data-testid="retry-btn"]').isVisible(), "存在失败项时显示续跑按钮");
  const firstSuccess = c1.success;
  const failedIds = st.run.order.filter((id) => st.run.entries[id].status === "failed");

  // 切换桩策略为全部成功后按 R 续跑：只重发失败项，复用成功结果。
  await page.selectOption('[data-testid="stub-policy"]', "ok-all");
  await page.waitForTimeout(200);
  await page.locator('[data-testid="workbench"]').focus();
  const requestsBeforeRetry = submitBodies.length;
  await page.keyboard.press("r");
  await page.waitForFunction(
    () => {
      const r = window.keyAnnotator.getState().run;
      return r && r.status === "done" && r.wave === 2;
    },
    null, { timeout: 30000 },
  );
  st = await page.evaluate(() => window.keyAnnotator.getState());
  const c2 = st.run.counts;
  check(c2.failed === 0 && c2.success === 24 - c2.skipped, `续跑后失败清零、成功 ${c2.success}（跳过仍 ${c2.skipped}）`);
  const retrySent = submitBodies.slice(requestsBeforeRetry).map((b) => b.sampleId).sort();
  check(JSON.stringify(retrySent) === JSON.stringify([...failedIds].sort()),
    `续跑只重发原失败项（发送 ${retrySent.join(",")}，失败 ${failedIds.join(",")}）`);
  const reuseText = await page.textContent('[data-testid="reuse-info"]');
  check(reuseText.includes(`复用 ${firstSuccess}`), `复用信息包含已完成成功结果 ${firstSuccess} 项（${reuseText}）`);
  check(await page.locator('[data-testid="retry-btn"]').isHidden(), "失败清零后续跑按钮自动隐藏");
  const accepted = await page.evaluate(async () => (await fetch("/api/v1/annotations/accepted")).json());
  check(
    accepted.accepted.length === scopeAcceptedCount + c2.success,
    `Go 桩 accepted 记录数 ${accepted.accepted.length} = 范围批 ${scopeAcceptedCount} + 全量批累计成功 ${c2.success}（无真实提交）`,
  );

  // 快捷键帮助弹窗键盘开合。
  await page.keyboard.press("?");
  await page.waitForSelector('[data-testid="help-modal"]:not([hidden])', { timeout: 5000 });
  check((await page.locator('[data-testid="help-list"] .help-row').count()) >= 10, "帮助弹窗列出全部快捷键");
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-testid="help-modal"]', { state: "hidden", timeout: 5000 });
  check(true, "Esc 关闭帮助弹窗");

  await page.screenshot({ path: path.join(runtimeDir, "e2e-final.png"), fullPage: true });
  check(consoleErrors.length === 0, `浏览器无 console/page 错误${consoleErrors.length ? `：${consoleErrors.join(" | ")}` : ""}`);
} catch (error) {
  failures.push(`冒烟执行异常: ${error.stack || error.message}`);
  console.error(error);
  try {
    if (browser) {
      const page = browser.contexts()[0]?.pages()[0];
      if (page) await page.screenshot({ path: path.join(runtimeDir, "e2e-error.png"), fullPage: true });
    }
  } catch {}
} finally {
  try { await browser?.close(); } catch {}
  try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); }
  const result = {
    at: new Date().toISOString(),
    base: BASE,
    total: checks.length,
    passed: checks.filter((c) => c.ok).length,
    failed: failures,
    checks,
  };
  writeFileSync(path.join(runtimeDir, "e2e-smoke.json"), JSON.stringify(result, null, 2));
  console.log(`\n冒烟结果：${result.passed}/${result.total} 通过`);
  if (failures.length) {
    console.error("失败项：\n - " + failures.join("\n - "));
    process.exitCode = 1;
  }
}
