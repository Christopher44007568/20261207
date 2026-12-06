// 分页核心单元测试：node web/pagination.test.mjs
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { computePages } = require("./pagination.js");

const USABLE = 1000;
const node = (h) => ({ type: "node", height: h });
const table = (rowCount, rowH = 30, headH = 40) => ({
  type: "table",
  headHeight: headH,
  rows: Array.from({ length: rowCount }, (_, i) => ({ id: i, height: rowH })),
});
const sig = (h) => ({ type: "signature", height: h, node: "sig" });

// 1. 内容不足一页时不分页
{
  const pages = computePages([node(100), table(5), sig(80)], USABLE);
  assert.equal(pages.length, 1);
}

// 2. 表格跨页：每页重复表头（table-part 均携带 headHeight）
{
  const pages = computePages([node(100), table(60), sig(80)], USABLE);
  assert.ok(pages.length >= 3, "应至少 3 页");
  const parts = pages.flat().filter((b) => b.type === "table-part");
  assert.ok(parts.length >= 2, "表格应被拆分");
  for (const p of parts) assert.equal(p.headHeight, 40, "每段都应有表头高度");
  const totalRows = parts.reduce((n, p) => n + p.rows.length, 0);
  assert.equal(totalRows, 60, "行数不丢不重");
}

// 3. 签名区避分页：剩余空间不足时整体移到下一页
{
  const pages = computePages([node(950), sig(200)], USABLE);
  assert.equal(pages.length, 2);
  const sigBlock = pages[1].find((b) => b.type === "signature");
  assert.ok(sigBlock, "签名区应在第二页");
  assert.equal(sigBlock.crossesPage, false);
}

// 4. 签名区超过整页：标记跨页以突出提示
{
  const pages = computePages([node(100), sig(1200)], USABLE);
  const sigBlock = pages.flat().find((b) => b.type === "signature");
  assert.equal(sigBlock.crossesPage, true, "超高签名区应标记跨页");
}

// 5. 签名区恰好填满剩余空间时不应额外分页
{
  const pages = computePages([node(800), sig(200)], USABLE);
  assert.equal(pages.length, 1);
}

console.log("pagination tests: all passed");
