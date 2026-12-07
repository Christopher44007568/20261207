import { ApiClient, FeedStore } from './api/client.js';
import { FeedView } from './feed-view.js';
import { ContextMenu } from './context-menu.js';
import { EventLogger } from './logger.js';
import { NestedScroller } from './gestures/nested-scroller.js';
import { createSession } from './gestures/logic.js';

const $ = (id) => document.getElementById(id);

const client = new ApiClient();
const store = new FeedStore(client);
const logger = new EventLogger($('event-log'));

const requestConfig = () => ({ latencyMs: Number($('latency').value) || 0 });
const currentOwner = () => $('owner-select').value;

const menu = new ContextMenu($('context-menu'), {
  onAction: (action, item) => {
    if (action === 'open') {
      logger.log(`菜单动作-打开：${item.id}`, 'ok');
    } else if (action === 'archive') {
      feedView.archiveItem(item, 'context-menu');
    } else if (action === 'mark') {
      runMarkWithSession(item);
    }
  },
});

const feedView = new FeedView({
  listEl: $('feed-list'),
  statusEl: $('feed-status'),
  store,
  client,
  logger,
  menu,
  options: {
    onRetry: () => loadFeed(),
    requestConfig,
    owner: currentOwner,
  },
});

store.subscribe((view) => feedView.render(view));

async function loadFeed(extra = {}) {
  const result = await store.load({ owner: currentOwner(), ...requestConfig(), ...extra });
  if (result.applied) {
    logger.log('列表加载成功：渲染 Go 样例接口数据', 'ok');
  } else if (result.reason === 'error') {
    logger.log('列表加载失败：进入错误态（不是空列表）', 'cancel');
  }
  return result;
}

async function runMarkWithSession(item) {
  const session = createSession(currentOwner());
  const result = await store.runAction(
    session,
    () => client.markItem(item.id, session.owner, requestConfig()),
    (payload) => payload.item && store.patchItem(payload.item),
  );
  logger.logActionResult('longpress-mark', item.id, session, result);
}

// --- Late-result drill: switch owner while a request is in flight. The late
// response must be rejected because its owner no longer owns the surface. ---
$('late-btn').addEventListener('click', async () => {
  const select = $('owner-select');
  select.value = 'child';
  logger.log('迟到演练开始：以 child 归属发起慢请求（2.5s）');
  const slow = loadFeed({ latencyMs: 2500, owner: 'child' });

  setTimeout(() => {
    select.value = 'parent';
    logger.log('请求未完成前切换归属 child → parent，并立即重新加载');
    loadFeed({ latencyMs: 0, owner: 'parent' });
  }, 300);

  const first = await slow;
  if (!first.applied) {
    logger.log('原 child 的迟到结果到达：归属核对失败，拒绝恢复旧内容', 'cancel');
  }
});

$('reload-btn').addEventListener('click', () => loadFeed());
$('fail-btn').addEventListener('click', () => loadFeed({ fail: 'timeout' }));
$('clear-log').addEventListener('click', () => logger.clear());

// --- Nested scrollers: innermost keeps the gesture until it hits an edge. ---
const innerList = $('inner-list');
for (let i = 1; i <= 18; i += 1) {
  const li = document.createElement('li');
  li.textContent = `子区域条目 ${i}：在子区域内上下滑动`;
  innerList.appendChild(li);
}

const banner = $('owner-banner');
const inner = new NestedScroller($('inner-scroll'));
const outer = new NestedScroller($('outer-scroll'));

// Chain order is innermost -> outermost. Each scroller walks parent links up
// to the outermost region; the child owns the gesture until it reaches an
// edge, at which point negotiateScroll hands off to the parent.
inner.parent = outer;
outer.parent = null;
outer.children = [inner];

const renderChain = () => [inner.snapshot(), outer.snapshot()];
inner.chain = renderChain;
outer.chain = renderChain;
inner.onOwnerChange = (ownerId) => updateBanner(ownerId, renderChain());
outer.onOwnerChange = (ownerId) => updateBanner(ownerId, renderChain());

function updateBanner(ownerId, chain) {
  if (!ownerId) {
    banner.textContent = '当前归属：无（手势已结束，捕获已释放）';
    banner.className = 'owner-banner';
    return;
  }
  const label = ownerId === inner.id ? '子区域 child' : '父区域 parent';
  banner.textContent = `当前归属：${label} · 链路 ${chain.map((node) => node.id).join(' → ')}`;
  banner.className = `owner-banner ${ownerId === inner.id ? 'child' : 'parent'}`;
}

loadFeed();
