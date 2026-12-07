import { GestureEngine } from './gestures/engine.js';
import { GestureState, createSession, reorderList } from './gestures/logic.js';

// FeedView renders the four feed states and maps every touch gesture to an
// action that is also reachable by keyboard and mouse.
export class FeedView {
  constructor({ listEl, statusEl, store, client, logger, menu, options }) {
    this.listEl = listEl;
    this.statusEl = statusEl;
    this.store = store;
    this.client = client;
    this.logger = logger;
    this.menu = menu;
    this.options = options;
    this.engines = new Map();
    this.dragState = null;
  }

  render(view) {
    this.listEl.innerHTML = '';
    this.engines.clear();
    this.statusEl.className = `feed-status ${view.status}`;

    if (view.status === 'loading') {
      this.statusEl.textContent = '加载中：正在向 Go 样例接口请求可渲染数据…';
      this.listEl.appendChild(this.placeholder('正在加载模拟数据…'));
      return;
    }
    if (view.status === 'error') {
      this.statusEl.textContent = `加载失败：${view.error.message}（不会显示为空列表）`;
      this.listEl.appendChild(this.errorPanel(view.error));
      return;
    }
    if (view.status === 'empty') {
      this.statusEl.textContent = '请求成功，但接口返回 0 条数据（空态）。';
      this.listEl.appendChild(this.placeholder('接口返回空列表，这是明确的空态。'));
      return;
    }

    this.statusEl.textContent = `就绪：${view.items.length} 条 · 来源 ${view.meta?.source ?? '-'} · 归属 ${view.meta?.owner ?? '-'}`;
    view.items.forEach((item, index) => this.listEl.appendChild(this.card(item, index)));
  }

  placeholder(text) {
    const li = document.createElement('li');
    li.className = 'state-panel';
    li.textContent = text;
    return li;
  }

  errorPanel(error) {
    const li = document.createElement('li');
    li.className = 'state-panel error';
    const p = document.createElement('p');
    p.textContent = `错误码 ${error.code}：${error.message}`;
    const button = document.createElement('button');
    button.className = 'retry';
    button.type = 'button';
    button.textContent = '重试';
    button.addEventListener('click', () => this.options.onRetry());
    li.append(p, button);
    return li;
  }

  card(item, index) {
    const li = document.createElement('li');
    li.className = 'feed-card';
    li.dataset.id = item.id;
    li.dataset.index = String(index);
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    li.setAttribute('aria-label', `${item.title}，序号 ${item.order + 1}`);

    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = item.title;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${item.id} · 顺序 ${item.order + 1} · 更新于 ${item.updatedAt}`;
    const badge = document.createElement('span');
    badge.className = 'state-badge';
    badge.textContent = 'idle';
    li.append(title, meta, badge);

    this.bindCard(li, item);
    return li;
  }

  bindCard(card, item) {
    const engine = new GestureEngine(card, {
      onStateChange: ({ state }) => {
        card.querySelector('.state-badge').textContent = state;
        card.classList.toggle('is-pending', state === GestureState.PENDING);
        card.classList.toggle('is-longpress', state === GestureState.LONG_PRESS);
        card.classList.toggle('is-dragging', state === GestureState.DRAGGING);
        card.classList.toggle('is-swiping', state === GestureState.SWIPING);
      },
      onTap: () => this.openItem(item),
      onLongPress: ({ keyboard }) => {
        this.logger.log(`长按${keyboard ? '（键盘触发）' : ''}：${item.id}`);
        this.menu.openFor(card, item, { keyboard: Boolean(keyboard) });
      },
      onDragStart: () => {
        this.dragState = { id: item.id, fromIndex: Number(card.dataset.index) };
      },
      onDragMove: ({ x, y }) => {
        const target = document.elementFromPoint(x, y)?.closest('.feed-card');
        document.querySelectorAll('.feed-card.drag-over').forEach((el) => el.classList.remove('drag-over'));
        if (target && target !== card) target.classList.add('drag-over');
      },
      onDragEnd: ({ x, y }) => this.finishDrag(card, item, x, y),
      onSwipeEnd: ({ dx }) => {
        if (Math.abs(dx) >= 60) this.archiveItem(item, 'touch-swipe');
      },
      onGestureCancel: () => this.logger.log(`手势已取消：${item.id}（兼容 click 已抑制）`, 'cancel'),
      onClickBlocked: () => this.logger.log(`拦截误触发 click：${item.id}`, 'cancel'),
    });
    this.engines.set(item.id, engine);

    // Mouse alternatives: right-click opens the same menu; shift-click archives.
    card.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.menu.openAt(event.clientX, event.clientY, item);
    });
    card.addEventListener('click', (event) => {
      if (event.shiftKey) {
        event.preventDefault();
        this.archiveItem(item, 'mouse-shift-click');
      }
    });

    // Keyboard alternatives.
    card.addEventListener('keydown', (event) => this.handleCardKey(event, card, item));
  }

  handleCardKey(event, card, item) {
    const index = Number(card.dataset.index);
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.openItem(item);
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      this.menu.openFor(card, item, { keyboard: true });
    } else if (event.altKey && event.key === 'ArrowDown') {
      event.preventDefault();
      this.keyboardReorder(index, index + 1);
    } else if (event.altKey && event.key === 'ArrowUp') {
      event.preventDefault();
      this.keyboardReorder(index, index - 1);
    } else if (event.key === 'Delete') {
      event.preventDefault();
      this.archiveItem(item, 'keyboard-delete');
    }
  }

  keyboardReorder(fromIndex, toIndex) {
    const items = this.store.view.items;
    if (toIndex < 0 || toIndex >= items.length) return;
    const next = reorderList(items, fromIndex, toIndex);
    this.store.replaceItems(next);
    const moved = items[fromIndex];
    this.logger.log(`键盘排序：${moved.id} ${fromIndex} → ${toIndex}`);
    this.persistReorder(moved, toIndex, createSession(this.options.owner()));
  }

  finishDrag(card, item, x, y) {
    document.querySelectorAll('.feed-card.drag-over').forEach((el) => el.classList.remove('drag-over'));
    const target = document.elementFromPoint(x, y)?.closest('.feed-card');
    if (!this.dragState) return;
    const { fromIndex } = this.dragState;
    this.dragState = null;
    if (!target || target === card) {
      this.logger.log(`拖拽取消（未落在目标上）：${item.id}`, 'cancel');
      return;
    }
    const toIndex = Number(target.dataset.index);
    const next = reorderList(this.store.view.items, fromIndex, toIndex);
    this.store.replaceItems(next);
    this.logger.log(`拖拽排序：${item.id} ${fromIndex} → ${toIndex}`);
    this.persistReorder(item, toIndex, createSession(this.options.owner()));
  }

  async persistReorder(item, toIndex, session) {
    const result = await this.store.runAction(
      session,
      () => this.client.reorderItem(item.id, toIndex, session.owner, this.options.requestConfig()),
      (payload) => {
        if (payload.item) this.store.patchItem(payload.item);
      },
    );
    this.logger.logActionResult('drag', item.id, session, result);
  }

  openItem(item) {
    this.logger.log(`打开（tap/click/Enter）：${item.title}`, 'ok');
  }

  async archiveItem(item, source) {
    const session = createSession(this.options.owner());
    this.logger.log(`归档请求（${source}）：${item.id}，归属=${session.owner}`);
    const result = await this.store.runAction(
      session,
      () => this.client.markItem(item.id, session.owner, this.options.requestConfig()),
      (payload) => {
        if (payload.item) this.store.patchItem(payload.item);
      },
    );
    this.logger.logActionResult('archive', item.id, session, result);
  }

  destroy() {
    this.engines.forEach((engine) => engine.destroy());
    this.engines.clear();
  }
}
