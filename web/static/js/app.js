import { LayoutCoordinator } from './layout-coordinator.js';
import { LayoutGuard, LayoutConflictError } from './layout-guard.js';
import { MockApiClient, ApiError } from './api-client.js';

const logList = document.querySelector('#log-list');

function log(message, level = 'info') {
	const item = document.createElement('li');
	item.dataset.level = level;
	item.textContent = `${new Date().toLocaleTimeString()} · ${message}`;
	logList.prepend(item);
	while (logList.children.length > 60) logList.lastElementChild.remove();
}

document.querySelector('#clear-log').addEventListener('click', () => {
	logList.replaceChildren();
});

const coordinator = new LayoutCoordinator(window);
const client = new MockApiClient('', { timeoutMs: 5000 });
const controllers = [];

const renderers = {
	list(container, items) {
		const list = container.querySelector('.list');
		list.replaceChildren(...items.map((item) => {
			const li = document.createElement('li');
			li.dataset.itemId = item.id;
			li.dataset.anchorId = item.id;
			li.setAttribute('aria-selected', String(item.selected));
			li.setAttribute('role', 'option');
			li.tabIndex = 0;
			li.textContent = item.label;
			return li;
		}));
	},
	grid(container, items) {
		const grid = container.querySelector('.grid');
		grid.replaceChildren(...items.map((item) => {
			const tile = document.createElement('div');
			tile.className = 'tile';
			tile.dataset.itemId = item.id;
			tile.dataset.anchorId = item.id;
			tile.setAttribute('aria-selected', String(item.selected));
			tile.tabIndex = 0;
			tile.textContent = item.label;
			return tile;
		}));
	},
	table(container, items) {
		const tbody = container.querySelector('tbody');
		tbody.replaceChildren(...items.map((item) => {
			const tr = document.createElement('tr');
			tr.dataset.itemId = item.id;
			tr.dataset.anchorId = item.id;
			tr.setAttribute('aria-selected', String(item.selected));
			tr.innerHTML = `<td>${item.id}</td><td>${item.label}</td><td>${item.selected ? '已选' : '—'}</td>`;
			return tr;
		}));
	},
};

class ContainerController {
	constructor(card, kind) {
		this.card = card;
		this.kind = kind;
		this.container = card.querySelector('[data-container]');
		this.status = card.querySelector('[data-status]');
		this.readout = card.querySelector('[data-readout]');
		this.key = `container-${kind}`;
		this.items = [];

		this.guard = coordinator.observe(this.container, {
			minWidth: Number(this.container.dataset.minWidth),
			minHeight: Number(this.container.dataset.minHeight),
		});
		this.guard.on('layout', (event) => this.onLayout(event));
		this.guard.on('noop', () => { /* coalesced duplicate, intentionally quiet */ });
		this.guard.on('restore', (event) => {
			if (event.restoredSelection.length) {
				log(`${this.key} 恢复选择 ${event.restoredSelection.join(', ')}`, 'ok');
			}
		});
		this.container.addEventListener('click', (event) => this.onPick(event));
	}

	onLayout(event) {
		this.readout.textContent =
			`${Math.round(event.width)}×${Math.round(event.height)} · ${event.mode}` +
			` · 合并 ${event.inputs} 次输入`;
		if (event.externalMutation) {
			log(`${this.key} 检测到外部 DOM 变更，已重算第 ${event.generation} 代布局`, 'info');
		}
	}

	onPick(event) {
		const target = event.target.closest('[data-item-id]');
		if (!target) return;
		this.container.querySelectorAll('[aria-selected="true"]')
			.forEach((node) => {
				node.setAttribute('aria-selected', 'false');
				node.classList.remove('is-selected');
			});
		target.setAttribute('aria-selected', 'true');
		target.classList.add('is-selected');
		this.items.forEach((item) => { item.selected = item.id === target.dataset.itemId; });
		log(`${this.key} 选择 ${target.dataset.itemId}（尺寸变化后仍保持）`, 'ok');
	}

	setStatus(message, tone = 'info') {
		this.status.textContent = message;
		this.status.dataset.tone = tone;
	}

	render() {
		renderers[this.kind](this.container, this.items);
		// Rendering mutates the DOM outside the guard; notify it so the next
		// frame recomputes instead of trusting a stale signature.
		this.guard.notifyMutation();
	}

	async load(scenario) {
		this.setStatus(`加载中（${scenario}）…`);
		try {
			const { items } = await client.fetchItemsWithRetry(
				this.key, { scenario, limit: 9 }, { retries: 2, baseDelayMs: 200 },
			);
			this.items = items;
			if (items.length === 0) {
				this.render();
				this.setStatus('空结果：API 返回 0 条数据，布局保持可用', 'ok');
				log(`${this.key} 收到空结果`, 'info');
				return;
			}
			this.render();
			this.setStatus(`已加载 ${items.length} 条数据`, 'ok');
			log(`${this.key} 加载成功 ${items.length} 条`, 'ok');
		} catch (error) {
			this.handleError(error);
		}
	}

	handleError(error) {
		if (error instanceof ApiError && error.code === 'aborted') {
			this.setStatus('请求被更新的加载取代，忽略过期响应', 'info');
			log(`${this.key} 过期响应已失效`, 'info');
			return;
		}
		const detail = error instanceof ApiError
			? `${error.code}（HTTP ${error.status || 'n/a'}）${error.timedOut ? ' · 超时' : ''}`
			: error.message;
		this.setStatus(`加载失败：${detail}`, 'error');
		log(`${this.key} 加载失败 ${detail}`, 'error');
		this.items = [];
		this.render();
	}
}

controllers.push(
	new ContainerController(document.querySelector('#card-a'), 'list'),
	new ContainerController(document.querySelector('#card-b'), 'grid'),
	new ContainerController(document.querySelector('#card-c'), 'table'),
);

coordinator.on('conflict', (event) => {
	log(`布局冲突（未静默合并）：${event.error.message}`, 'error');
});
coordinator.on('loop', (event) => {
	log(`检测到重排不收敛，已熔断：${event.error.message}`, 'error');
});
coordinator.on('frame', (event) => {
	log(`帧合并：本帧处理 ${event.count} 个容器`, 'info');
});

const scenarioSelect = document.querySelector('#scenario');
async function reloadAll() {
	const scenario = scenarioSelect.value;
	log(`开始加载，场景=${scenario}`);
	await Promise.all(controllers.map((controller) => controller.load(scenario)));
}

document.querySelector('#reload').addEventListener('click', reloadAll);

document.querySelector('#conflict').addEventListener('click', () => {
	const guard = controllers[0].guard;
	try {
		guard.requestLayout({ source: 'demo', mode: 'full' });
		guard.requestLayout({ source: 'demo', mode: 'compact' });
	} catch (error) {
		if (error instanceof LayoutConflictError) {
			log(`矛盾输入被拒绝：${error.message}`, 'error');
		} else {
			throw error;
		}
	}
});

document.querySelector('#invalidate').addEventListener('click', () => {
	controllers.forEach((controller) => {
		controller.guard.invalidate();
		controller.guard.runOnce?.();
	});
	log('已请求完整重算（退出极端尺寸后的恢复路径）', 'ok');
});

window.addEventListener('beforeunload', () => {
	client.abortAll();
	coordinator.destroy();
});

reloadAll();
export { ContainerController, log };
