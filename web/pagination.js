/* 分页核心：纯函数，浏览器与 Node 测试共用。
 * 输入已测量的块描述，输出分页结果。
 * 规则：
 * - 表格跨页时每页重复表头（table-part 携带 headHeight）。
 * - 签名区避分页：当前页放不下则整体移到下一页。
 * - 签名区自身高度超过整页时标记 crossesPage（跨页突出提示）。
 */
(function (global) {
  "use strict";

  function computePages(blocks, usableHeight) {
    const pages = [];
    let page = [];
    let used = 0;
    const flush = () => {
      if (page.length) pages.push(page);
      page = [];
      used = 0;
    };

    for (const block of blocks) {
      if (block.type === "table") {
        if (used > 0 && usableHeight - used < block.headHeight + 40) {
          flush();
        }
        let currentRows = [];
        let usedOnPage = used + block.headHeight;
        for (const row of block.rows) {
          if (usedOnPage + row.height > usableHeight) {
            page.push({ type: "table-part", headHeight: block.headHeight, rows: currentRows });
            flush();
            currentRows = [];
            usedOnPage = block.headHeight;
          }
          currentRows.push(row);
          usedOnPage += row.height;
        }
        page.push({ type: "table-part", headHeight: block.headHeight, rows: currentRows });
        used = usedOnPage;
        continue;
      }
      if (block.type === "signature") {
        if (used + block.height > usableHeight && block.height <= usableHeight) {
          flush();
        }
        const crossesPage = block.height > usableHeight;
        page.push({ type: "signature", node: block.node, crossesPage });
        used += block.height;
        continue;
      }
      if (used + block.height > usableHeight) flush();
      page.push(block);
      used += block.height;
    }
    flush();
    return pages;
  }

  const api = { computePages };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.Pagination = api;
})(typeof window !== "undefined" ? window : globalThis);
