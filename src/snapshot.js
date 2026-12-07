// DOM 快照适配器：在真实被测舞台上采集元素位置与可见性。
// 只负责“测量”，分类判定全部交给 layout-diff.js / Go layoutdiff。

export const TRACKED_SELECTOR = '[data-lr-id]';

export function withTimeout(promise, ms, label = 'timeout') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// 沿元素到舞台根的链检查是否存在不参与布局的隐藏方式。
export function detectHidden(el, root) {
  let node = el;
  const stop = root ?? document.body;
  while (node && node !== stop?.parentElement) {
    if (node.nodeType !== 1) break;
    if (node.hidden === true || node.getAttribute?.('hidden') !== null) {
      return { hidden: true, reason: 'hidden-attr' };
    }
    const display = getComputedStyle(node).display;
    if (display === 'none') {
      return { hidden: true, reason: 'display-none' };
    }
    if (node === stop) break;
    node = node.parentElement;
  }
  return { hidden: false, reason: '' };
}

export function captureSnapshot(root, meta = {}) {
  const elements = [];
  for (const el of root.querySelectorAll(TRACKED_SELECTOR)) {
    const rect = el.getBoundingClientRect();
    const chain = detectHidden(el, root);
    const hasBox = rect.width > 0 && rect.height > 0;
    const rendered = !chain.hidden && hasBox;
    const label = el.getAttribute('data-lr-label')
      ?? (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40)
      ?? el.getAttribute('data-lr-id');
    elements.push({
      id: el.getAttribute('data-lr-id'),
      ...(label ? { label } : {}),
      ...(el.tagName ? { tag: el.tagName.toLowerCase() } : {}),
      rect: {
        x: round3(rect.x),
        y: round3(rect.y),
        width: round3(rect.width),
        height: round3(rect.height),
      },
      rendered,
      ...(chain.hidden ? { hidden: true, hiddenReason: chain.reason } : {}),
      ...(rendered ? {} : { hiddenReason: chain.reason || 'zero-box' }),
      fontFamily: getComputedStyle(el).fontFamily.slice(0, 80),
    });
  }
  return {
    scenarioId: meta.scenarioId ?? '',
    phase: meta.phase ?? '',
    capturedAt: new Date().toISOString(),
    ...(meta.assetManifest ? { assetManifest: meta.assetManifest } : {}),
    elements,
  };
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

// 预加载场景用到的全部锁定字体，保证切换字体后度量稳定。
export async function preloadPinnedFonts() {
  if (!('fonts' in document)) return;
  const specs = [
    '400 16px "LR Base Sans"',
    '700 16px "LR Base Sans"',
    '400 16px "LR Alt Serif"',
    '700 16px "LR Alt Serif"',
  ];
  await Promise.all(specs.map((spec) =>
    withTimeout(document.fonts.load(spec), 8000, `字体加载 ${spec}`).catch(() => undefined),
  ));
  await withTimeout(document.fonts.ready, 4000, 'fonts.ready').catch(() => undefined);
}

async function waitForImages(root) {
  const images = [...root.querySelectorAll('img')];
  await Promise.all(images.map(async (img) => {
    if (img.complete && img.naturalWidth > 0) return;
    try {
      if (typeof img.decode === 'function') await withTimeout(img.decode(), 5000, '图片解码');
      else await new Promise((resolve) => {
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
      });
    } catch {
      // 素材失败不应让整个回归崩溃；快照仍会记录真实布局。
    }
  }));
}

export function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

// 等待字体、图片与两帧布局收敛，重跑同一场景时得到稳定位置。
export async function waitForLayoutSettle(root) {
  await waitForImages(root);
  if ('fonts' in document) {
    await withTimeout(document.fonts.ready, 3000, 'fonts.ready').catch(() => undefined);
  }
  await nextFrame();
  await new Promise((resolve) => setTimeout(resolve, 60));
}

export function findTracked(root, id) {
  return root.querySelector(`${TRACKED_SELECTOR}[data-lr-id="${cssEscape(id)}"]`);
}

function cssEscape(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

// 定位异常元素：滚动到舞台中央并加冲突高亮。
export function locateElement(root, id, conflictCode = '') {
  clearHighlights(root);
  const el = findTracked(root, id);
  if (!el) return null;
  el.classList.add('lr-locate');
  if (conflictCode) el.setAttribute('data-lr-locate-code', conflictCode);
  el.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' });
  return el;
}

export function clearHighlights(root) {
  root?.querySelectorAll?.('.lr-locate').forEach((el) => {
    el.classList.remove('lr-locate');
    el.removeAttribute('data-lr-locate-code');
  });
}
