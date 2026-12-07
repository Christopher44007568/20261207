// 三个回归场景共用的被测页面夹具。所有被追踪元素带稳定 data-lr-id，
// 位置对比只依赖这些稳定身份；素材全部来自仓库内锁定版本。
import { fetchAsyncBlock } from './api-client.js';
import { waitForLayoutSettle } from './snapshot.js';

export const FIXTURE_VERSION = 'fixture-page-v1';

function card(id, titleId, title, body) {
  return `<article class="lr-card" data-lr-id="${id}">
    <h3 class="lr-card-title lr-text" data-lr-id="${titleId}" data-lr-label="${title}标题">${title}</h3>
    <p class="lr-card-body lr-text" data-lr-id="${id}-body" data-lr-label="${title}正文">${body}</p>
  </article>`;
}

// 基线页面：字体为 LR Base Sans；图像槽位与异步槽位只有骨架。
export function baselineHTML() {
  return `
<header class="lr-site-header">
  <div class="lr-brand-row">
    <span class="lr-logo-dot" aria-hidden="true"></span>
    <span class="lr-brand-name lr-text" data-lr-id="brand-name" data-lr-label="品牌名">Layout Stability Lab</span>
  </div>
  <nav class="lr-nav">
    <span class="lr-nav-item" data-lr-id="nav-overview" data-lr-label="导航-概览">Overview</span>
    <span class="lr-nav-item" data-lr-id="nav-reports" data-lr-label="导航-报告">Reports</span>
    <span class="lr-nav-item" data-lr-id="nav-settings" data-lr-label="导航-设置">Settings</span>
  </nav>
</header>

<section class="lr-hero">
  <p class="lr-eyebrow" data-lr-id="eyebrow" data-lr-label="眉标">PINNED FONT &amp; ASSET VERSIONS</p>
  <h1 class="lr-title lr-text" data-lr-id="page-title" data-lr-label="页面标题">Layout Stability Report 2026</h1>
  <p class="lr-lead lr-text" data-lr-id="lead" data-lr-label="导语">Compare element positions before and after font replacement, image insertion and asynchronous block arrival. Hidden elements are never counted as movement.</p>
  <div class="lr-actions">
    <button type="button" class="lr-btn lr-btn-primary lr-fixture-btn" data-lr-id="cta-run" data-lr-label="主行动按钮">Run regression</button>
    <button type="button" class="lr-btn lr-fixture-btn" data-lr-id="cta-export" data-lr-label="导出按钮">Export snapshot</button>
    <span class="lr-legacy-badge" data-lr-id="legacy-badge" data-lr-label="旧版徽标（字体切换后隐藏）">Beta font v1</span>
  </div>
</section>

<section class="lr-article">
  <h2 class="lr-section-title lr-text" data-lr-id="article-title" data-lr-label="章节标题">Metrics under controlled change</h2>
  <p class="lr-body lr-text" data-lr-id="article-body" data-lr-label="章节正文">Every scenario reuses the same pinned font files and the same image bytes. Rerunning the same scene should reproduce the same displacement vector; only real movement beyond the accepted threshold fails the regression.</p>
  <div class="lr-image-slot" data-lr-id="image-slot" data-lr-label="图像槽位">
    <div class="lr-skeleton lr-image-skeleton" data-lr-id="img-skeleton" data-lr-label="图片骨架（插图后隐藏）">
      <span class="lr-skeleton-bar"></span>
      <span>IMAGE SLOT · hero-insert-v1.png · 640×260</span>
    </div>
  </div>
</section>

<section class="lr-font-lab" data-lr-id="font-lab" data-lr-label="字体度量实验室">
  <p class="lr-font-lab-label">FIXED-WIDTH METRIC SAMPLE · 372PX · 固定宽度用于放大字体度量差异</p>
  <h3 class="lr-font-lab-sample lr-text" data-lr-id="font-lab-sample" data-lr-label="字体换行样本">Layout Stability Regression 2026</h3>
</section>

<section class="lr-card-grid" data-lr-id="card-grid" data-lr-label="卡片网格">
  ${card('card-1', 'card-1-title', 'Font metrics', 'Switching from DejaVu Sans to DejaVu Serif changes advance widths and line wrapping.')}
  ${card('card-2', 'card-2-title', 'Image insertion', 'A pinned PNG enters the flow and pushes every downstream box downward.')}
  ${card('card-3', 'card-3-title', 'Async arrival', 'The Go handler delivers a late block; the skeleton hides and layout settles again.')}
</section>

<section class="lr-async-slot" data-lr-id="async-slot" data-lr-label="异步槽位">
  <div class="lr-skeleton lr-async-skeleton" data-lr-id="async-skeleton" data-lr-label="异步骨架（区块到达后隐藏）">
    <span class="lr-skeleton-bar lr-skeleton-bar-wide"></span>
    <span>Waiting for asynchronous block from Go handler…</span>
  </div>
</section>

<footer class="lr-footer" data-lr-id="page-footer" data-lr-label="页脚">
  <span class="lr-text">© 2026 Layout Stability Regressor · font 2.37 · asset 1.0.0 · evidence append-only</span>
</footer>

<div class="lr-hidden-debug" data-lr-id="hidden-debug" data-lr-label="始终隐藏的调试面板" hidden>
  <span>debug: this element is display:none and must be excluded from every result</span>
</div>`;
}

// 应用场景变更（在基线快照之后调用）。
export async function applyMutation(scenarioId, stage, options = {}) {
  const signal = options.signal;
  if (scenarioId === 'font-replacement') {
    stage.classList.add('lr-font-alt');
    const badge = stage.querySelector('[data-lr-id="legacy-badge"]');
    if (badge) badge.hidden = true;
    await waitForLayoutSettle(stage);
    return { mutation: 'font-swap + hide legacy-badge' };
  }

  if (scenarioId === 'image-insertion') {
    const slot = stage.querySelector('[data-lr-id="image-slot"]');
    const skeleton = stage.querySelector('[data-lr-id="img-skeleton"]');
    if (!slot) throw new Error('图像槽位不存在');
    const image = document.createElement('img');
    image.className = 'lr-insert-image';
    image.setAttribute('data-lr-id', 'fig-insert');
    image.setAttribute('data-lr-label', '插入的主图 hero-insert-v1');
    image.alt = '布局回归插入的固定版本素材';
    image.src = '/assets/img/hero-insert-v1.png?v=1.0.0';
    slot.insertBefore(image, skeleton ?? null);
    if (skeleton) skeleton.hidden = true;
    await waitForLayoutSettle(stage);
    return { mutation: 'insert fig-insert + hide img-skeleton' };
  }

  if (scenarioId === 'async-block') {
    const slot = stage.querySelector('[data-lr-id="async-slot"]');
    const skeleton = stage.querySelector('[data-lr-id="async-skeleton"]');
    if (!slot) throw new Error('异步槽位不存在');
    const block = await fetchAsyncBlock(signal);
    const wrapper = document.createElement('div');
    wrapper.innerHTML = block.html;
    const panel = wrapper.firstElementChild;
    if (!panel) throw new Error('Go 处理器未返回异步区块片段');
    slot.appendChild(panel);
    if (skeleton) skeleton.hidden = true;
    await waitForLayoutSettle(stage);
    return { mutation: 'inject async-panel + hide async-skeleton', version: block.version };
  }

  throw new Error(`未知场景: ${scenarioId}`);
}

export function renderBaseline(stage, scenarioId) {
  stage.classList.remove('lr-font-alt');
  stage.dataset.scenario = scenarioId;
  stage.innerHTML = baselineHTML();
}

export function clearStage(stage) {
  stage.classList.remove('lr-font-alt');
  delete stage.dataset.scenario;
  stage.innerHTML = '';
}
