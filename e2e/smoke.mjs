import { chromium } from "playwright";

const BASE = process.env.BASE || "http://127.0.0.1:18016";
const EXECUTABLE = process.env.PLAYWRIGHT_CHROMIUM || "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";
const SCREENSHOT = process.env.SCREENSHOT || new URL("../.runtime/e2e-final.png", import.meta.url).pathname;

const failures = [];
const browser = await chromium.launch({
  executablePath: EXECUTABLE,
  headless: true,
  args: ["--no-sandbox"]
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.on("console", (message) => {
  if (message.type() === "error") failures.push(`console: ${message.text()}`);
});
page.on("pageerror", (error) => failures.push(`pageerror: ${error.message}`));
page.on("response", (response) => {
  if (response.status() >= 400) failures.push(`response ${response.status()} ${response.url()}`);
});
page.on("dialog", (dialog) => dialog.accept());

const check = (condition, message) => {
  console.log(`${condition ? "PASS" : "FAIL"} - ${message}`);
  if (!condition) process.exitCode = 1;
};

await page.goto(BASE + "/", { waitUntil: "networkidle" });
await page.waitForSelector('[data-testid="doc-view"] .para-row', { timeout: 10000 });
check((await page.locator('[data-testid="doc-view"] .para-row').count()) === 25, "初始渲染 25 段");
check((await page.textContent("#apiVersion")).includes("readingmarker.rm.v1"), "版本标识显示");

await page.click('[data-testid="mark-review-p-ch1-02"]');
await page.waitForSelector("#draftBar:not([hidden])");
check((await page.textContent("#draftCount")).trim() === "1", "暂存 1 条草稿");
check((await page.locator('[data-testid="paragraph-p-ch1-02"] .badge-draft').count()) === 1, "该行显示未提交草稿标记");

await page.click('.tab[data-filter="skipped"]');
await page.waitForTimeout(180);
check((await page.locator('[data-testid="paragraph-p-ch1-02"]').count()) === 0, "skipped 筛选隐藏 review 草稿段");
check((await page.textContent("#draftCount")).trim() === "1", "切换筛选后草稿计数不丢失");
await page.click('.tab[data-filter="review"]');
await page.waitForTimeout(180);
check((await page.locator('[data-testid="paragraph-p-ch1-02"] .badge-draft').count()) === 1, "切回 review 筛选草稿仍在");
await page.click('.tab[data-filter="all"]');
await page.waitForTimeout(180);

await page.selectOption("#chapterFilter", "ch3");
await page.waitForTimeout(180);
check((await page.locator('[data-testid="doc-view"] .para-row').count()) === 5, "章节筛选 ch3 显示 5 段");
await page.selectOption("#chapterFilter", "all");
await page.waitForTimeout(180);

await page.click("#runSimBtn");
await page.waitForSelector('[data-testid="result-class-ok"] .branch-line', { timeout: 15000 });
await page.waitForSelector('[data-testid="result-class-fail"] .branch-line', { timeout: 5000 });
const okBranches = await page.locator('[data-testid="result-class-ok"] .branch-line').count();
const failBranches = await page.locator('[data-testid="result-class-fail"] .branch-line').count();
check(okBranches === 2 && failBranches === 2, `首轮两类分支 成功${okBranches}/失败${failBranches}`);
check((await page.locator(".diff-table tr").count()) > 5, "差异定位表有数据行");
check(await page.locator("#retrySimBtn").isVisible(), "失败后出现重试按钮");

await page.click("#retrySimBtn");
await page.waitForTimeout(1200);
const retryOk = await page.locator('[data-testid="result-class-ok"] .branch-line').count();
const failText = await page.locator('[data-testid="result-class-fail"]').textContent();
check(retryOk === 2 && failText.includes("无失败分支"), `重试只补失败分支并成功（成功行 ${retryOk}）`);

await page.click("#mergeProbeBtn");
await page.waitForSelector('[data-testid^="conflict-"]', { timeout: 8000 });
const conflictText = await page.locator("#conflictList").textContent();
check(conflictText.includes("p-ch1-02") && conflictText.includes("我的编辑"), "合并冲突展示三方取值并保护编辑段");
check((await page.locator('[data-testid="paragraph-p-ch1-02"] .badge-draft').count()) === 1, "合并后草稿标记仍在");

await page.click('[data-testid^="resolve-editor-"]');
await page.waitForTimeout(500);
await page.click("#commitDraftsBtn");
await page.waitForSelector("#draftBar", { state: "hidden", timeout: 8000 });
const p102Badge = await page.locator('[data-testid="paragraph-p-ch1-02"] .badge').first().textContent();
check(p102Badge.includes("待复核"), "提交后 p-ch1-02 为待复核");

await page.fill("#checkpointLabel", "E2E 检查点");
await page.click("#createCheckpointBtn");
await page.waitForSelector(".checkpoint-item", { timeout: 5000 });
check((await page.locator(".checkpoint-item").count()) >= 1, "检查点列表有项目");
await page.locator('.checkpoint-item [data-act="rollback-checkpoint"]').first().click();
await page.waitForTimeout(1000);
check((await page.locator("#toastRoot").textContent()).includes("已回退"), "回退提示出现");

await page.click("#importLegacyBtn");
await page.waitForSelector(".remap-pill.remap-remapped", { timeout: 8000 });
const remapText = await page.locator("#remapReport").textContent();
check(remapText.includes("指纹重定位 1"), "旧版指纹重映射 1 条");
await page.waitForSelector('[data-testid^="pending-item-"]', { timeout: 5000 });
check((await page.locator("#pendingList").textContent()).includes("legacy:lost-9001"), "无法定位旧标记进入待确认区");

await page.click('[data-testid="delete-para-p-ch1-03"]');
await page.waitForTimeout(1200);
const pendingCount = Number((await page.textContent("#pendingCount")).trim());
check(pendingCount >= 2, `删除后待确认区数量 ${pendingCount}（含旧版失位）`);

await page.screenshot({ path: SCREENSHOT, fullPage: true });
console.log("browser errors:", failures.length ? failures : "none");
if (failures.length) process.exitCode = 1;
await browser.close();
