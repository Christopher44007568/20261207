// Focus-round recovery narrative plus atomic import scenarios.
import assert from "node:assert/strict";
import { join } from "node:path";
import { sleep, waitFor, ROOT } from "./harness.mjs";

export async function runRoundFlow({ page, check }) {
  await check("焦点轮配置：延迟调 0，异常策略为第 2 步仅一次，所选对象 btn-primary", async () => {
    await page.locator('[data-testid="round-delay"]').evaluate((el) => {
      el.value = "0";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.selectOption('[data-testid="fault-mode"]', "occlude-once");
    assert.equal(await page.inputValue('[data-testid="round-object-select"]'), "btn-primary");
  });

  await check("运行焦点轮后在第 2 步进入「异常待恢复」状态", async () => {
    await page.click('[data-testid="run-round"]');
    await waitFor(
      () => page.locator('[data-testid="round-status"]').getAttribute("data-status").then((s) => s === "failed"),
      { timeout: 20000, label: "round failed" },
    );
    assert.match(await page.textContent('[data-testid="round-status"]'), /异常/);
  });

  await check("异常台账行记录错误码、原因与待办坐标，恢复按钮出现", async () => {
    await waitFor(
      () => page.locator('[data-testid="ledger-body"] tr[data-status="error"]').count().then((n) => n >= 1),
      { label: "error ledger row" },
    );
    const ledgerText = await page.textContent('[data-testid="ledger-body"]');
    assert.match(ledgerText, /FOCUS_RING_OCCLUDED/);
    assert.match(ledgerText, /buttons\/btn-secondary/);
    assert.ok(await page.locator('[data-testid="recover-round"]').isVisible());
    assert.ok(await page.locator('[data-testid="skip-op"]').isVisible());
    const sources = await page.$$eval('[data-testid="ledger-source"]', (nodes) => nodes.map((n) => n.textContent));
    assert.ok(sources.length > 0 && sources.every((s) => /^v\d+/.test(s || "")));
  });

  await check("差异列表每条带来源版本与待办坐标（颜色/对比度/遮挡）", async () => {
    await waitFor(() => page.locator('[data-testid="diff-item"]').count().then((n) => n >= 3), { label: "diff cards" });
    const listText = await page.textContent('[data-testid="diff-list"]');
    assert.match(listText, /theme-version/);
    assert.match(listText, /v1/);
    assert.match(listText, /buttons\/btn-primary\/outline-color/);
    assert.match(listText, /ring-occlusion/);
    const sourceText = await page.locator('[data-testid="diff-source"]').first().textContent();
    assert.match(sourceText, /v1/);
    assert.match(sourceText, /outlines\.light\./);
    const todoText = await page.locator('[data-testid="diff-todo"]').first().textContent();
    assert.match(todoText, /buttons\/btn-primary\//);
    assert.match(todoText, /data-focus-target|btn-primary/);
  });

  await check("点击「从错误点恢复」重试后整轮状态为 recovered", async () => {
    await page.click('[data-testid="recover-round"]');
    await waitFor(
      () => page.locator('[data-testid="round-status"]').getAttribute("data-status").then((s) => s === "recovered"),
      { timeout: 30000, label: "round recovered" },
    );
    assert.match(await page.textContent('[data-testid="round-status"]'), /恢复/);
  });

  await check("恢复时间线记录 1 次重试；台账保留 12 行（失败行与重试行都在）", async () => {
    await waitFor(() => page.locator('[data-testid="recovery-list"] li').count().then((n) => n === 1), { label: "recovery record" });
    assert.match(await page.textContent('[data-testid="recovery-timeline"]'), /重试恢复/);
    assert.equal(await page.locator('[data-testid="ledger-body"] tr[data-ledger-row]').count(), 12);
    assert.equal(await page.locator('[data-testid="ledger-body"] tr[data-status="error"]').count(), 1);
    assert.equal(await page.locator('[data-testid="ledger-body"] tr[data-status="ok"]').count(), 11);
  });

  await check("差异「定位到真实控件」把焦点带回待办坐标目标", async () => {
    await page.locator('[data-testid="locate-diff"]').first().click();
    await sleep(350);
    const active = await page.evaluate(() => document.activeElement?.getAttribute("data-focus-target"));
    assert.equal(active, "btn-primary");
    assert.ok((await page.locator(".diff-locate-flash").count()) >= 1);
  });

  await check("差异可标记已处理，卡片切换为 done 状态", async () => {
    const firstCard = page.locator('[data-testid="diff-item"]').first();
    await firstCard.locator('[data-testid="resolve-diff"]').click();
    await waitFor(() => page.locator('[data-testid="diff-item"].is-done').count().then((n) => n >= 1), { label: "diff resolved" });
  });

  await check("导入坏主题：对话框列出带坐标的字段错误，旧主题 v1 与分区预览不变", async () => {
    await page.click('[data-testid="import-open"]');
    await waitFor(() => page.locator('[data-testid="import-dialog"]').isVisible(), { label: "import dialog open" });
    await page.locator('[data-testid="import-file"]').setInputFiles(join(ROOT, "testdata", "import-bad.json"));
    await waitFor(() => page.locator('[data-testid="import-paste"]').inputValue().then((v) => v.length > 50), { label: "paste filled" });
    await page.click('[data-testid="import-confirm"]');
    await waitFor(() => page.locator('[data-testid="import-error"]:visible').count().then((n) => n === 1), { label: "import error shown" });
    const errorText = await page.textContent('[data-testid="import-error"]');
    assert.match(errorText, /theme\/outlines\/light\/color/);
    assert.match(errorText, /BAD_COLOR|BAD_SCHEMA/);
    await page.click('[data-testid="import-cancel"]');
    await sleep(200);
    assert.match(await page.textContent('[data-testid="theme-version"]'), /v1/);
    const buttonsColor = await page.evaluate(() => document.querySelector('[data-preview-section="buttons"]').style.getPropertyValue("--fo-outline-color"));
    assert.equal(buttonsColor, "#cccccc");
  });

  await check("导入好主题：原子提交成功，徽标 v7 且三环境来源同步", async () => {
    await page.click('[data-testid="import-open"]');
    await waitFor(() => page.locator('[data-testid="import-dialog"]').isVisible(), { label: "import dialog open 2" });
    await page.locator('[data-testid="import-file"]').setInputFiles(join(ROOT, "testdata", "import-good.json"));
    await waitFor(() => page.locator('[data-testid="import-paste"]').inputValue().then((v) => v.includes('"version": 7')), { label: "good paste" });
    await page.click('[data-testid="import-confirm"]');
    await waitFor(() => page.evaluate(() => !document.querySelector('[data-testid="import-dialog"]').open), { timeout: 10000, label: "dialog closed" });
    await waitFor(() => page.textContent('[data-testid="theme-version"]').then((t) => /v7/.test(t || "")), { label: "badge v7" });
    assert.match(await page.textContent('[data-testid="theme-version"]'), /v7/);
    const buttonsColor = await page.evaluate(() => document.querySelector('[data-preview-section="buttons"]').style.getPropertyValue("--fo-outline-color"));
    assert.equal(buttonsColor, "#0d9488");
    for (const mode of ["light", "dark", "hc"]) {
      assert.equal(await page.textContent(`[data-testid="compare-source-${mode}"]`), "v7");
    }
    const toasts = await page.$$eval('[data-testid="toast"]', (nodes) => nodes.map((n) => n.textContent || ""));
    assert.ok(toasts.some((t) => /导入成功/.test(t)), `toasts: ${JSON.stringify(toasts)}`);
  });
}
