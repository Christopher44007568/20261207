// e2e-smoke.mjs — real Chromium validation for the slot event bubble debugger.
//
// Usage:
//   BASE_URL=http://127.0.0.1:8131 node tests/e2e-smoke.mjs
//
// Playwright is resolved from the local project first and falls back to the
// shared /home/hj/pwtest install used in this environment.
import { existsSync } from "node:fs";

const BASE_URL = process.env.BASE_URL || process.argv[2] || "http://127.0.0.1:8131";
const CHROME_EXE = process.env.CHROME_EXE ||
  "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  try {
    ({ chromium } = await import("/home/hj/pwtest/node_modules/playwright/index.mjs"));
  } catch {
    const cjs = await import("/home/hj/pwtest/node_modules/playwright/index.js");
    chromium = cjs.chromium || cjs.default?.chromium;
  }
}
if (!chromium) throw new Error("Playwright chromium 不可用：请在仓库安装 playwright，或设置 CHROME_EXE 并复用共享 node_modules");

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

const browser = await chromium.launch({
  executablePath: existsSync(CHROME_EXE) ? CHROME_EXE : undefined,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("requestfailed", (r) => {
  if (!r.url().includes("favicon")) errors.push(`reqfail: ${r.url()} ${r.failure()?.errorText || ""}`);
});

// Count mutation calls on the original event prototypes during inspection.
await page.addInitScript(() => {
  window.__safety = { stopPropagation: 0, stopImmediatePropagation: 0, preventDefault: 0 };
  const wrap = (name) => {
    const proto = Event.prototype;
    const orig = proto[name];
    proto[name] = function (...args) {
      window.__safety[name] += 1;
      return orig.apply(this, args);
    };
  };
  wrap("stopPropagation");
  wrap("stopImmediatePropagation");
  wrap("preventDefault");
});

try {
  await page.goto(BASE_URL + "/", { waitUntil: "networkidle", timeout: 20000 });
  await page.waitForFunction(() => Boolean(window.__slotDebug), { timeout: 10000 });
  await page.waitForSelector("#pathChain", { state: "attached", timeout: 5000 });
  await page.waitForTimeout(300);

  const boot = await page.evaluate(() => window.__slotDebug.getState());
  const pageTitle = await page.title();
  check("页面标题与调试句柄就绪", pageTitle.includes("插槽事件冒泡调试器"), pageTitle);
  check("Go 数据服务状态为在线", boot.serviceOnline === true, `serviceOnline=${boot.serviceOnline}`);
  check("初始无会话时重放按钮禁用", await page.isDisabled("#replayBtn"));
  check("路径面板包含三大关键节点文案", await page.locator(".panel-path").textContent().then((t) =>
    t.includes("插槽分配节点") && t.includes("Shadow Root") && t.includes("宿主")));

  // ---- Focus-safe synthetic capture while focus is in the probe input ----
  await page.focus("#focusProbeInput");
  await page.evaluate(() => window.__slotDebug.setReplayDelay(12));
  const focusBefore = await page.evaluate(() => document.activeElement?.id);
  const captured = await page.evaluate(async () => {
    await window.__slotDebug.capture();
    return window.__slotDebug.getState();
  });
  const focusAfterCapture = await page.evaluate(() => document.activeElement?.id);
  check("安全派发前焦点在探针输入框", focusBefore === "focusProbeInput", focusBefore);
  check("安全派发不夺走键盘焦点", focusAfterCapture === "focusProbeInput", focusAfterCapture);

  // The toolbar button wires the same focus-safe dispatch through a real click.
  await page.click("#dispatchSafeBtn");
  await page.waitForTimeout(150);
  const toolbarCapture = await page.evaluate(() => window.__slotDebug.getState());
  check("工具栏「派发合成点击」按钮触发完整 7 监听捕获",
    JSON.stringify(toolbarCapture.traceOrder) === JSON.stringify(
      ["L-target", "L-slot", "L-root", "L-host", "L-outer", "L-doc", "L-win"]),
    toolbarCapture.traceOrder.join(","));
  await page.focus("#focusProbeInput");

  check("捕获到 7 个业务监听器", captured.sessionSummary.listenerCount === 7,
    `count=${captured.sessionSummary.listenerCount}`);
  check("路径包含 slot / shadow-root / host 三类里程碑",
    captured.pathLabels.some((n) => n.kind === "slot") &&
    captured.pathLabels.some((n) => n.kind === "shadow-root") &&
    captured.pathLabels.some((n) => n.kind === "host"),
    captured.pathLabels.map((n) => n.kind).join(">"));
  check("路径节点数不少于 9（目标→窗口完整链）", captured.pathLabels.length >= 9,
    `len=${captured.pathLabels.length}`);
  check("实时轨迹顺序为原始注册顺序 L-target…L-win",
    JSON.stringify(captured.traceOrder) === JSON.stringify(
      ["L-target", "L-slot", "L-root", "L-host", "L-outer", "L-doc", "L-win"]),
    captured.traceOrder.join(","));
  check("原始事件快照未被 preventDefault", captured.sessionSummary.eventDefaultPrevented === false);
  check("所有轨迹条目 defaultPrevented 均为 false", captured.sessionSummary.allTraceDefaultPrevented === true);

  const domPath = await page.evaluate(() => {
    const host = document.getElementById("debugHost");
    const slot = host.shadowRoot.querySelector("slot");
    return {
      landmarkCards: document.querySelectorAll("#pathChain .path-node.is-landmark").length,
      chainNodes: document.querySelectorAll("#pathChain .path-node").length,
      assigned: slot.assignedElements().map((e) => e.id),
      shadowMode: host.shadowRoot.mode,
      orderRows: document.querySelectorAll("#listenerOrderList .listener-row").length,
    };
  });
  check("DOM 中 3 张里程碑卡片", domPath.landmarkCards === 3, `landmarks=${domPath.landmarkCards}`);
  check("DOM 路径链渲染全部节点", domPath.chainNodes === captured.pathLabels.length,
    `dom=${domPath.chainNodes} state=${captured.pathLabels.length}`);
  check("插槽实际分配到 triggerBtn", JSON.stringify(domPath.assigned) === JSON.stringify(["triggerBtn"]),
    domPath.assigned.join(","));
  check("Shadow Root 为 open 模式", domPath.shadowMode === "open", domPath.shadowMode);
  check("顺序列表渲染 7 行", domPath.orderRows === 7, `rows=${domPath.orderRows}`);

  await page.screenshot({ path: "/home/hj/pwtest/uid5-0030-capture.png" });

  // ---- Reorder only affects replay; original trace stays intact ----
  const adjusted = ["L-host", "L-slot", "L-target", "L-root", "L-outer", "L-doc", "L-win"];
  const reordered = await page.evaluate((order) => window.__slotDebug.setOrder(order), adjusted);
  check("调整后顺序写入草稿且标记 dirty",
    JSON.stringify(reordered.order) === JSON.stringify(adjusted) && reordered.orderDirty === true);
  check("调整顺序不改变原始顺序", JSON.stringify(reordered.originalOrder) === JSON.stringify(
    ["L-target", "L-slot", "L-root", "L-host", "L-outer", "L-doc", "L-win"]));

  const replayPlan = await page.evaluate(async (order) => {
    return await window.__slotDebug.replay(order, { delay: 12 });
  }, adjusted);
  check("重放执行顺序等于用户调整后的顺序",
    JSON.stringify(replayPlan.executed) === JSON.stringify(adjusted),
    (replayPlan.executed || []).join(","));
  const afterReplay = await page.evaluate(() => window.__slotDebug.getState());
  check("重放结束后列表恢复原始监听器顺序",
    JSON.stringify(afterReplay.order) === JSON.stringify(afterReplay.originalOrder) &&
    afterReplay.orderDirty === false,
    `order=${afterReplay.order.join(",")} dirty=${afterReplay.orderDirty}`);
  const badgeText = await page.textContent("#orderModeBadge");
  check("顺序徽标恢复为原始注册顺序", badgeText.includes("原始注册顺序"), badgeText);
  const replayInvokeTitles = await page.$$eval("#replaySteps .replay-step.kind-invoke .rs-title",
    (nodes) => nodes.map((n) => n.textContent));
  check("重放时间线按新顺序记录 7 次调用", replayInvokeTitles.length === 7 &&
    replayInvokeTitles[0].includes("宿主监听"), `first=${replayInvokeTitles[0]}`);
  const traceAfterReplay = await page.evaluate(() => window.__slotDebug.getState().traceOrder);
  check("重放后实时轨迹仍是原始顺序（未被重放污染）",
    JSON.stringify(traceAfterReplay) === JSON.stringify(
      ["L-target", "L-slot", "L-root", "L-host", "L-outer", "L-doc", "L-win"]),
    traceAfterReplay.join(","));
  const focusAfterReplay = await page.evaluate(() => document.activeElement?.id);
  check("重放全程不夺走键盘焦点", focusAfterReplay === "focusProbeInput", focusAfterReplay);
  check("重放状态显示完成", (await page.textContent("#replayStatus")).includes("重放完成"));

  await page.screenshot({ path: "/home/hj/pwtest/uid5-0030-replay.png" });

  // ---- Real trusted click on the slotted button (native focus moves to button) ----
  await page.click("#triggerBtn");
  await page.waitForTimeout(300);
  const realCapture = await page.evaluate(() => window.__slotDebug.getState());
  check("真实点击同样产出完整 7 监听轨迹",
    JSON.stringify(realCapture.traceOrder) === JSON.stringify(
      ["L-target", "L-slot", "L-root", "L-host", "L-outer", "L-doc", "L-win"]),
    realCapture.traceOrder.join(","));
  check("真实点击事件快照标记 isTrusted=true", realCapture.eventSnapshot?.isTrusted === true,
    JSON.stringify(realCapture.eventSnapshot));
  const traceRowsRendered = await page.$$eval("#traceRows tr.trace-row", (rows) => rows.length);
  check("轨迹表渲染 7 行真实调用", traceRowsRendered === 7, `rows=${traceRowsRendered}`);

  // ---- Import legacy v1 data -> version comparison ----
  const importOk = await page.evaluate(async () => window.__slotDebug.importFixture());
  check("导入 v1 示例旧数据成功", importOk === true);
  await page.waitForFunction(() => {
    const s = window.__slotDebug.getState();
    return s.importId && s.importVersionCheck && s.importVersionCheck.from === 1;
  }, null, { timeout: 8000 });
  const imported = await page.evaluate(() => window.__slotDebug.getState());
  check("导入记录获得服务端 IMP 任务号", /^IMP-\d{4}$/.test(imported.importId || ""), imported.importId);
  check("版本比较为 v1 → v2 且可迁移",
    imported.importVersionCheck.from === 1 && imported.importVersionCheck.to === 2 &&
    imported.importVersionCheck.relation === "older" && imported.importVersionCheck.migrated === true,
    JSON.stringify(imported.importVersionCheck));
  const vcText = await page.textContent("#vcResult");
  check("版本面板展示 1 → 2 比较", vcText.includes("1") && vcText.includes("2"), vcText);
  const gateBtnDisabledBefore = await page.isDisabled("#gateRerunBtn");
  check("导入后闸门按钮可用", gateBtnDisabledBefore === false);

  await page.screenshot({ path: "/home/hj/pwtest/uid5-0030-import.png" });

  // ---- Mandatory gate: new task number + version verify, then rerun ----
  const gateResult = await page.evaluate(async () => {
    await window.__slotDebug.gateRerun();
    return window.__slotDebug.getState();
  });
  check("闸门生成新任务号 SBD-YYYYMMDD-####", /^SBD-\d{8}-\d{4}$/.test(gateResult.gate.taskNo || ""),
    gateResult.gate.taskNo);
  check("闸门状态 ready 且携带 v1→v2 核对",
    gateResult.gate.status === "ready" && gateResult.gate.versionCheck?.from === 1 &&
    gateResult.gate.versionCheck?.to === 2,
    JSON.stringify(gateResult.gate.versionCheck));
  const gateTaskText = await page.textContent("#gateTaskNo");
  check("闸门面板展示新任务号", gateTaskText === gateResult.gate.taskNo, gateTaskText);
  await page.waitForFunction((no) => document.getElementById("historyList").textContent.includes(no),
    gateResult.gate.taskNo, { timeout: 8000 });
  const persisted = await page.evaluate(async (no) => {
    const r = await fetch(`/api/tasks/${no}`);
    const d = await r.json();
    return { status: d.task.status, runs: d.task.runs.length, kind: d.task.kind, source: d.task.sourceTaskNo };
  }, gateResult.gate.taskNo);
  check("重放结果回传新任务（completed + 1 run）",
    persisted.status === "completed" && persisted.runs === 1 && persisted.kind === "rerun",
    JSON.stringify(persisted));
  check("新任务关联旧任务号来源", persisted.source === "OLD-SBD-20261120-007", persisted.source);
  const orderAfterGate = await page.evaluate(() => window.__slotDebug.getState().order);
  check("闸门重放结束后顺序同样恢复原始", JSON.stringify(orderAfterGate) === JSON.stringify(
    ["L-target", "L-slot", "L-root", "L-host", "L-outer", "L-doc", "L-win"]));

  await page.screenshot({ path: "/home/hj/pwtest/uid5-0030-gate.png", fullPage: true });

  // ---- Newer-version data is blocked at the gate/import ----
  const blocked = await page.evaluate(async () => {
    const ok = await window.__slotDebug.importBundleObject({
      format: "slot-bubble-debug", version: 99,
    });
    await new Promise((r) => setTimeout(r, 300));
    return { ok, state: window.__slotDebug.getState().gate.status };
  });
  check("新版本数据导入被拒绝并标记 blocked", blocked.ok === false && blocked.state === "blocked",
    JSON.stringify(blocked));
  const gateStateAttr = await page.getAttribute("#gatePanel", "data-state");
  check("闸门面板呈现 blocked 状态", gateStateAttr === "blocked", gateStateAttr);

  // ---- Real pointer interaction: move button + replay button wiring ----
  await page.click('#listenerOrderList [data-listener-id="L-target"] [data-action="move-down"]');
  await page.waitForFunction(
    () => window.__slotDebug.getState().order[0] === "L-slot",
    null,
    { timeout: 5000 },
  );
  check("点击下移按钮：L-slot 移到首位且标记 dirty",
    (await page.evaluate(() => window.__slotDebug.getState())).orderDirty === true);
  await page.click("#replayBtn");
  await page.waitForFunction(
    () => {
      const s = window.__slotDebug.getState();
      return s.replaying === false && s.orderDirty === false &&
        document.querySelector("#replayStatus")?.textContent.includes("重放完成");
    },
    null,
    { timeout: 15000 },
  );
  const uiAfter = await page.evaluate(() => window.__slotDebug.getState());
  check("真实重放按钮跑完后顺序恢复原始",
    JSON.stringify(uiAfter.order) === JSON.stringify(uiAfter.originalOrder) && uiAfter.replaying === false,
    `order=${uiAfter.order.join(",")}`);
  const uiFirstTitle = await page.$eval(
    "#replaySteps .replay-step.kind-invoke .rs-title",
    (node) => node.textContent,
  );
  check("按钮触发的重放首条是下移后的 L-slot", uiFirstTitle.includes("插槽分配节点"), uiFirstTitle);

  // ---- Safety counters: page JS never mutated the original event ----
  const safety = await page.evaluate(() => window.__safety);
  check("检查/重放过程未调用 stopPropagation 等篡改方法",
    safety.stopPropagation === 0 && safety.stopImmediatePropagation === 0 && safety.preventDefault === 0,
    JSON.stringify(safety));

  // ---- Console cleanliness ----
  const realErrors = errors.filter((e) => !e.includes("favicon"));
  check("浏览器控制台无错误", realErrors.length === 0, realErrors.slice(0, 5).join(" | "));
} catch (err) {
  check("E2E 脚本异常", false, err.stack || err.message);
  await page.screenshot({ path: "/home/hj/pwtest/uid5-0030-error.png", fullPage: true }).catch(() => {});
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nE2E SUMMARY: ${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log("FAILED:\n" + failed.map((f) => ` - ${f.name} (${f.detail})`).join("\n"));
  process.exit(1);
}
console.log("E2E_SMOKE_OK");
