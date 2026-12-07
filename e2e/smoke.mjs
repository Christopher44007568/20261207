// End-to-end smoke for the Focus Outline Theme Editor.
// Run: npm run e2e   (auto-builds Go binary, starts it on a free port,
// uses PLAYWRIGHT_MODULE or /home/hj/pwtest and the cached Chromium).
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  ROOT, RUNTIME, loadPlaywright, resolveChrome, freePort,
  startServer, createRecorder, writeReport, sleep, waitFor,
} from "./harness.mjs";
import { runCore } from "./scenarios-core.mjs";
import { runRoundFlow } from "./scenarios-round.mjs";
import { runNormalPage, runMediaChecks } from "./scenarios-surface.mjs";

const { checks, check } = createRecorder();
const startedAt = Date.now();
let server;
let browser;

try {
  const pw = await loadPlaywright();
  const port = await freePort();
  server = await startServer(port);
  const base = server.base;
  console.log(`[e2e] server on ${base}`);

  browser = await pw.chromium.launch({
    headless: true,
    executablePath: resolveChrome(),
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1050 } });
  const page = await context.newPage();
  context.setDefaultTimeout(12000);
  page.setDefaultTimeout(12000);
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (err) => {
    pageErrors.push(`${err.message}\n${err.stack || ""}`);
    console.log("[pageerror]", err.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await page.goto(`${base}/`, { waitUntil: "domcontentloaded", timeout: 20000 });
  await waitFor(() => page.evaluate(() => Boolean(window.__foEditor)), { timeout: 20000, label: "editor boot hook" });

  await runCore({ page, check, base });
  await runRoundFlow({ page, check });
  await runNormalPage({ context, base, check });
  await runMediaChecks({ page, check });

  await check("编辑器页面无未捕获的页面脚本错误", async () => {
    assert.deepEqual(pageErrors, []);
  });
  await check("控制台错误仅限预期的 mock 502/资源状态日志", async () => {
    const unexpected = consoleErrors.filter((text) => !/Failed to load resource/.test(text));
    assert.deepEqual(unexpected, [], `unexpected console errors: ${JSON.stringify(unexpected)}`);
  });

  await sleep(300);
  await page.screenshot({ path: join(RUNTIME, "e2e-final.png"), fullPage: true }).catch(() => {});
  await context.close();
} catch (err) {
  console.error("[e2e] FATAL", err);
  checks.push({ ok: false, message: "e2e 运行器异常", error: String(err?.stack || err) });
} finally {
  const report = writeReport(checks, {
    base: server?.base || null,
    durationMs: Date.now() - startedAt,
  });
  if (browser) await browser.close().catch(() => {});
  if (server) server.stop();
  console.log(`\n冒烟结果：${report.passed}/${report.total} 通过，用时 ${Math.round(report.durationMs / 1000)}s`);
  if (report.failed.length) {
    console.log("失败项：");
    for (const f of report.failed) console.log(` - ${f.message}\n   ${f.error}`);
    process.exitCode = 1;
  }
}
