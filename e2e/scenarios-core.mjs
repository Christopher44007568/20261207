// Core browser scenarios: initial render, real focus outlines on buttons,
// links and composites, keyboard focus, and section-scoped color preview.
import assert from "node:assert/strict";
import { sleep, waitFor } from "./harness.mjs";

export async function runCore({ page, check }) {
  await check("编辑器加载：服务已连接且版本徽标为 v1", async () => {
    await waitFor(() => page.evaluate(() => document.querySelector('[data-testid="server-status"]')?.dataset.state === "ok"), { label: "server status ok" });
    assert.match(await page.textContent('[data-testid="theme-version"]'), /v1/);
    assert.match(await page.textContent('[data-testid="server-status"]'), /已连接/);
  });

  await check("三环境对比卡片渲染，每张含按钮/链接/分段共 9 个真实控件", async () => {
    await waitFor(() => page.locator("[data-env-card]").count().then((n) => n === 3), { label: "3 env cards" });
    assert.equal(await page.locator("[data-env-card] [data-focus-target]").count(), 9);
    for (const mode of ["light", "dark", "hc"]) {
      assert.ok(await page.locator(`[data-env-card="${mode}"]`).isVisible());
    }
  });

  await check("真实控件舞台渲染 12 个焦点目标（5 按钮/3 链接/4 复合）", async () => {
    await waitFor(() => page.locator('[data-testid="stage-mount"] [data-focus-target]').count().then((n) => n === 12), { label: "12 targets" });
    assert.equal(await page.locator('[data-preview-section="buttons"] [data-focus-target]').count(), 5);
    assert.equal(await page.locator('[data-preview-section="links"] [data-focus-target]').count(), 3);
    assert.equal(await page.locator('[data-preview-section="composites"] [data-focus-target]').count(), 4);
  });

  await check("焦点轮对象选择器列出 12 个真实对象坐标", async () => {
    await waitFor(() => page.locator('[data-testid="round-object-select"] option').count().then((n) => n >= 12), { label: "object options" });
    const value = await page.inputValue('[data-testid="round-object-select"]');
    assert.equal(value, "btn-primary");
  });

  await check("对比指标输出对比度等级与可见性分数", async () => {
    for (const mode of ["light", "dark", "hc"]) {
      const contrast = await page.textContent(`[data-testid="metric-contrast-${mode}"]`);
      const visibility = await page.textContent(`[data-testid="metric-visibility-${mode}"]`);
      assert.match(contrast, /\d+\.\d{2}:1/);
      assert.match(visibility, /(通过|不足)\s*\d+/);
    }
  });

  await check("真实按钮点击后获得焦点并应用 3px solid 主题轮廓", async () => {
    await page.click('[data-testid="target-btn-primary"]');
    await sleep(120);
    const ring = await page.evaluate(() => {
      const el = document.querySelector('[data-focus-target="btn-primary"]');
      const cs = getComputedStyle(el);
      return { active: document.activeElement?.getAttribute("data-focus-target"), width: cs.outlineWidth, style: cs.outlineStyle, color: cs.outlineColor, offset: cs.outlineOffset };
    });
    assert.equal(ring.active, "btn-primary");
    assert.equal(ring.width, "3px");
    assert.equal(ring.style, "solid");
    assert.equal(ring.offset, "2px");
    assert.equal(ring.color, "rgb(9, 105, 218)");
  });

  await check("真实链接聚焦后应用同一编辑轮廓", async () => {
    await page.focus('[data-testid="target-link-docs"]');
    await sleep(120);
    const ring = await page.evaluate(() => {
      const el = document.querySelector('[data-focus-target="link-docs"]');
      const cs = getComputedStyle(el);
      return { active: document.activeElement?.getAttribute("data-focus-target"), width: cs.outlineWidth, color: cs.outlineColor };
    });
    assert.equal(ring.active, "link-docs");
    assert.equal(ring.width, "3px");
    assert.equal(ring.color, "rgb(9, 105, 218)");
  });

  await check("复合控件（标签页）根节点聚焦时显示轮廓", async () => {
    await page.focus('[data-focus-target="cmp-tabs"]');
    await sleep(120);
    const ring = await page.evaluate(() => {
      const el = document.querySelector('[data-focus-target="cmp-tabs"]');
      const cs = getComputedStyle(el);
      return { active: document.activeElement?.getAttribute("data-focus-target"), width: cs.outlineWidth, style: cs.outlineStyle };
    });
    assert.equal(ring.active, "cmp-tabs");
    assert.equal(ring.width, "3px");
    assert.equal(ring.style, "solid");
  });

  await check("键盘 Tab 移动到分区按钮时触发 :focus-visible 轮廓", async () => {
    await page.click('[data-testid="scope-buttons"]');
    await page.keyboard.press("Tab");
    await sleep(120);
    const kb = await page.evaluate(() => {
      const el = document.activeElement;
      const cs = getComputedStyle(el);
      return { testid: el.getAttribute("data-testid"), width: cs.outlineWidth, color: cs.outlineColor };
    });
    assert.equal(kb.testid, "scope-links");
    assert.ok(Number.parseFloat(kb.width) >= 3);
    assert.equal(kb.color, "rgb(47, 125, 246)");
  });

  await check("修改颜色只预览目标分区：CSS 变量按分区隔离", async () => {
    await page.evaluate(() => {
      window.__mutations = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          window.__mutations.push({
            section: record.target.closest?.("[data-preview-section]")?.dataset.previewSection || null,
            attr: record.attributeName,
          });
        }
      });
      observer.observe(document.querySelector("#stage-mount"), { subtree: true, attributes: true, attributeFilter: ["style", "data-applied-source"] });
      window.__mutationObserver = observer;
      const color = document.querySelector('[data-testid="token-color"]');
      color.value = "#cccccc";
      color.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await sleep(200);
    const scope = await page.evaluate(() => ({
      buttons: document.querySelector('[data-preview-section="buttons"]').style.getPropertyValue("--fo-outline-color"),
      links: document.querySelector('[data-preview-section="links"]').style.getPropertyValue("--fo-outline-color"),
      composites: document.querySelector('[data-preview-section="composites"]').style.getPropertyValue("--fo-outline-color"),
      mutations: window.__mutations,
      sourceButtons: document.querySelector('[data-testid="section-source-buttons"]').textContent,
      sourceLinks: document.querySelector('[data-testid="section-source-links"]').textContent,
      metric: document.querySelector('[data-testid="section-metrics-buttons"]').textContent,
    }));
    assert.equal(scope.buttons, "#cccccc");
    assert.equal(scope.links, "#0969da");
    assert.equal(scope.composites, "#0969da");
    assert.ok(scope.mutations.length > 0, "应记录到样式变更");
    assert.ok(scope.mutations.every((m) => m.section === "buttons"), `变更越界：${JSON.stringify(scope.mutations)}`);
    assert.match(scope.sourceButtons, /草稿/);
    assert.equal(scope.sourceLinks, "v1");
    assert.match(scope.metric, /FAIL/);
    await page.focus('[data-focus-target="btn-primary"]');
    await sleep(120);
    const computed = await page.evaluate(() => getComputedStyle(document.querySelector('[data-focus-target="btn-primary"]')).outlineColor);
    assert.equal(computed, "rgb(204, 204, 204)");
  });

  await check("开启遮挡探针后，btn-primary 实测环被遮挡超过阈值", async () => {
    await page.check('[data-testid="occlusion-toggle"]');
    await sleep(150);
    const measurement = await page.evaluate(() => window.__foEditor.stage.measure("btn-primary"));
    assert.equal(measurement.occlusion.occluded, true);
    assert.ok(Math.max(measurement.occlusion.coveredFraction, measurement.occlusion.clippedFraction) > 0.08);
  });
}
