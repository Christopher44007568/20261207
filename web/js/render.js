window.RM = window.RM || {};

RM.renderChapterSelect = function renderChapterSelect() {
  const select = document.getElementById("chapterFilter");
  if (!select || !RM.state.data) return;
  const chapters = RM.state.data.document.chapters || [];
  const current = RM.state.chapter;
  select.innerHTML = ['<option value="all">全部章节</option>']
    .concat(chapters.map((chapter) =>
      `<option value="${RM.escapeHtml(chapter.id)}">${RM.escapeHtml(chapter.title)}</option>`
    ))
    .join("");
  select.value = current;
};

RM.renderSummary = function renderSummary() {
  const root = document.getElementById("chapterSummary");
  if (!root || !RM.state.data) return;
  const chapters = RM.state.data.summary || [];
  root.innerHTML = chapters.map((row) => `
    <article class="summary-card">
      <h3>${RM.escapeHtml(row.title)}</h3>
      <div class="summary-numbers">
        <span class="metric">共 ${row.total} 段</span>
        <span class="metric read">已读 ${row.read}</span>
        <span class="metric skipped">跳过 ${row.skipped}</span>
        <span class="metric review">复核 ${row.review}</span>
      </div>
      <div class="progress read-bar" title="已读率 ${row.readPercent}%">
        <span style="width:${row.readPercent}%"></span>
      </div>
      <div class="progress" title="已标记率 ${row.handledPercent}%">
        <span style="width:${row.handledPercent}%"></span>
      </div>
      <div class="rate-line">
        <span>已读率 ${row.readPercent}%</span>
        <span>已标记率 ${row.handledPercent}%</span>
      </div>
    </article>
  `).join("");
};

RM.renderFilterCounts = function renderFilterCounts() {
  if (!RM.state.data) return;
  const counts = { all: 0, read: 0, skipped: 0, review: 0, unmarked: 0 };
  for (const paragraph of RM.state.data.document.paragraphs) {
    counts.all++;
    counts[RM.effectiveStatus(paragraph)]++;
  }
  document.querySelectorAll("[data-count-filter]").forEach((node) => {
    const key = node.getAttribute("data-count-filter");
    node.textContent = String(counts[key] || 0);
  });
  document.querySelectorAll(".tab[data-filter]").forEach((tab) => {
    tab.classList.toggle("active", tab.getAttribute("data-filter") === RM.state.filterStatus);
  });
};

RM.renderDraftBar = function renderDraftBar() {
  const bar = document.getElementById("draftBar");
  const countNode = document.getElementById("draftCount");
  const preview = document.getElementById("draftPreview");
  const count = RM.draftCount();
  if (countNode) countNode.textContent = String(count);
  if (bar) bar.hidden = count === 0;
  if (preview && count > 0) {
    const firstID = Object.keys(RM.state.drafts)[0];
    const draft = RM.state.drafts[firstID];
    const meta = RM.STATUS[draft.status] || RM.STATUS.review;
    preview.textContent = `${firstID}：${meta.label}${draft.note ? " · " + draft.note : ""}${count > 1 ? ` 等 ${count} 条` : ""}`;
  }
};

RM.historyHTML = function historyHTML(mark) {
  if (!mark || !mark.history || mark.history.length === 0) return "";
  const events = mark.history.slice(-4).map((event) => {
    const from = RM.STATUS[event.from] ? RM.STATUS[event.from].label : event.from;
    const to = RM.STATUS[event.to] ? RM.STATUS[event.to].label : event.to;
    const source = event.source ? `${event.source.label || event.source.kind}` : "未知来源";
    const time = event.at ? new Date(event.at).toLocaleString("zh-CN", { hour12: false }) : "";
    return `<li><strong>${RM.escapeHtml(from)} → ${RM.escapeHtml(to)}</strong> · ${RM.escapeHtml(source)} · ${RM.escapeHtml(time)}${event.note ? " · " + RM.escapeHtml(event.note) : ""}</li>`;
  }).join("");
  return `<details class="history-toggle"><summary>历史来源（${mark.history.length}）</summary><ul class="history-list">${events}</ul></details>`;
};

RM.rowHTML = function rowHTML(paragraph) {
  const status = RM.effectiveStatus(paragraph);
  const meta = RM.STATUS[status] || RM.STATUS.unmarked;
  const draft = RM.state.drafts[paragraph.id];
  const mark = RM.markFor(paragraph.id);
  const sourceLabel = mark && mark.source ? (mark.source.label || mark.source.kind) : "";
  const action = (value, label, testid, extraClass) => `
    <button type="button" class="btn small mark-btn ${extraClass || ""}"
      data-act="mark" data-status="${value}" data-id="${RM.escapeHtml(paragraph.id)}"
      data-testid="${testid}" aria-pressed="${status === value}">${label}</button>`;
  return `
    <article class="para-row ${meta.className}" data-testid="paragraph-${RM.escapeHtml(paragraph.id)}" data-paragraph-id="${RM.escapeHtml(paragraph.id)}" data-chapter="${RM.escapeHtml(paragraph.chapterId)}">
      <div class="para-head">
        <span class="chapter-tag">${RM.escapeHtml(RM.chapterTitle(paragraph.chapterId))}</span>
        <span>段落顺序 ${paragraph.order}</span>
      </div>
      <p class="para-text">${RM.escapeHtml(paragraph.text)}</p>
      <div class="para-actions">
        ${action("read", "标记已读", `mark-read-${paragraph.id}`, "mark-read")}
        ${action("skipped", "显式跳过", `mark-skipped-${paragraph.id}`, "mark-skipped")}
        ${action("review", "待复核", `mark-review-${paragraph.id}`, "mark-review")}
        <button type="button" class="btn small" data-act="insert-toggle" data-id="${RM.escapeHtml(paragraph.id)}" data-testid="insert-after-${paragraph.id}">后插段落</button>
        <button type="button" class="btn small danger" data-act="delete" data-id="${RM.escapeHtml(paragraph.id)}" data-testid="delete-para-${paragraph.id}">删除段落</button>
      </div>
      <div class="insert-form" hidden>
        <input type="text" data-insert-text placeholder="输入新段落正文" maxlength="2000">
        <button type="button" class="btn small primary" data-act="insert-confirm" data-id="${RM.escapeHtml(paragraph.id)}">插入</button>
        <button type="button" class="btn small ghost" data-act="insert-cancel">取消</button>
      </div>
      <div class="para-badges">
        <span class="badge ${meta.badge}">${meta.label}</span>
        ${draft ? '<span class="badge badge-draft">未提交草稿</span>' : ""}
        ${sourceLabel ? `<span class="badge source" title="${RM.escapeHtml(mark.source.ref || "")}">来源：${RM.escapeHtml(sourceLabel)}</span>` : ""}
      </div>
      ${RM.historyHTML(mark)}
    </article>
  `;
};

RM.renderDocument = function renderDocument() {
  const root = document.getElementById("docView");
  if (!root) return;
  if (!RM.state.data) {
    root.innerHTML = '<div class="loading">正在加载长文档…</div>';
    return;
  }
  const paragraphs = RM.filteredParagraphs();
  root.innerHTML = paragraphs.length
    ? paragraphs.map(RM.rowHTML).join("")
    : '<div class="empty-note">当前筛选条件下没有段落。</div>';
};

RM.renderChrome = function renderChrome() {
  RM.renderChapterSelect();
  RM.renderSummary();
  RM.renderFilterCounts();
  RM.renderDraftBar();
  RM.renderDocument();
};

RM.renderAll = function renderAll() {
  RM.renderChrome();
  if (typeof RM.renderPanels === "function") RM.renderPanels();
};
