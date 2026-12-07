// Surface isolation: the standalone normal page only sees the published
// theme; print strips edit rings; forced-colors lets system rules win.
import assert from "node:assert/strict";
import { sleep, waitFor } from "./harness.mjs";

export async function runNormalPage({ context, base, check }) {
  const normalPage = await context.newPage();
  const errors = [];
  normalPage.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  normalPage.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
  await normalPage.goto(`${base}/normal`, { waitUntil: "networkidle" });

  await check("普通页面只加载已发布主题 v7，不含编辑器脚本与轮控制台", async () => {
    await waitFor(
      () => normalPage.textContent('[data-testid="normal-theme-version"]').then((t) => /v7/.test(t || "")),
      { label: "normal published version" },
    );
    assert.equal(await normalPage.locator('script[src*="app.js"]').count(), 0);
    assert.equal(await normalPage.locator('[data-testid="round-panel"]').count(), 0);
    assert.ok(await normalPage.locator('[data-testid="normal-primary"]').isVisible());
    assert.ok(await normalPage.locator('[data-normal-target="normal-nav-wcag"]').count() >= 1);
  });

  await check("普通页面键盘 Tab 聚焦真实链接时应用已发布青色轮廓", async () => {
    await normalPage.keyboard.press("Tab");
    let found = null;
    for (let i = 0; i < 8; i += 1) {
      const info = await normalPage.evaluate(() => {
        const el = document.activeElement;
        const cs = getComputedStyle(el);
        return {
          target: el?.getAttribute?.("data-normal-target") || null,
          width: cs.outlineWidth,
          style: cs.outlineStyle,
          color: cs.outlineColor,
        };
      });
      if (info.target) { found = info; break; }
      await normalPage.keyboard.press("Tab");
    }
    assert.ok(found, "Tab 后应到达带 data-normal-target 的真实控件");
    assert.ok(Number.parseFloat(found.width) >= 2, `轮廓宽度 ${found.width}`);
    assert.equal(found.style, "solid");
    assert.equal(found.color, "rgb(13, 148, 136)");
  });

  await check("普通页面无未预期脚本错误", async () => {
    const unexpected = errors.filter((text) => !/Failed to load resource/.test(text));
    assert.deepEqual(unexpected, []);
  });
  await normalPage.close();
}

export async function runMediaChecks({ page, check }) {
  await check("打印媒体下编辑态焦点轮廓被移除，轮操作按钮不打印", async () => {
    try {
      await page.emulateMedia({ media: "print" });
      await page.evaluate(() => document.querySelector('[data-focus-target="btn-primary"]').focus());
      await sleep(180);
      const ring = await page.evaluate(() => {
        const cs = getComputedStyle(document.querySelector('[data-focus-target="btn-primary"]'));
        return { style: cs.outlineStyle, width: cs.outlineWidth };
      });
      // outline-style:none is the painted-ring suppression; computed width may
      // still report the initial medium/3px, so style is the contract.
      assert.equal(ring.style, "none");
      assert.equal(await page.locator('[data-testid="run-round"]').isVisible(), false);
    } finally {
      await page.emulateMedia({ media: "screen" });
      await sleep(120);
    }
  });

  await check("forced-colors 开启时系统规则优先：横幅出现且 HC 环使用系统色", async () => {
    try {
      await page.emulateMedia({ forcedColors: "active" });
      await waitFor(() => page.locator('[data-testid="system-rule-banner"]').isVisible(), { timeout: 6000, label: "system banner" });
      assert.equal(await page.evaluate(() => window.matchMedia("(forced-colors: active)").matches), true);
      await page.evaluate(() => document.querySelector('[data-testid="compare-hc-btn"]').focus());
      await sleep(180);
      const hc = await page.evaluate(() => {
        const cs = getComputedStyle(document.querySelector('[data-testid="compare-hc-btn"]'));
        return { width: cs.outlineWidth, style: cs.outlineStyle, color: cs.outlineColor };
      });
      assert.equal(hc.style, "solid");
      assert.ok(Number.parseFloat(hc.width) >= 3);
      assert.notEqual(hc.color, "rgb(255, 229, 0)", `系统 Highlight 应替代作者黄色，实际 ${hc.color}`);
    } finally {
      await page.emulateMedia({ forcedColors: "none" });
      await sleep(120);
    }
  });
}
