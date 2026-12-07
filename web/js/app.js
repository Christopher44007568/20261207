// Demo bootstrap: slot component playground + synchronized manager views.

import { defineSlotHost, SlotHost } from './slot-host.js';
import { ManagerStore } from './store.js';
import { renderHistoryView, renderQueueView } from './views.js';

const SLOT_NAMES = ['header', 'banner', 'content', 'footer'];

function initSlotPlayground() {
  defineSlotHost(window);
  const host = document.querySelector('slot-host');
  const layerState = [
    { layer: 1, content: {} },
    { layer: 2, content: {} },
  ];

  const sync = () => host.setLayers(layerState);
  const status = document.getElementById('render-status');
  host.addEventListener('slot-rendered', (event) => {
    const missing = event.detail.missing
      .map((item) => item.slotName)
      .join(', ');
    status.textContent = missing
      ? `已渲染（修订 ${event.detail.revision}），缺失插槽：${missing}（不阻断渲染）`
      : `已渲染（修订 ${event.detail.revision}）`;
  });

  document.getElementById('insert-content').addEventListener('click', () => {
    const slotName = document.getElementById('slot-select').value;
    const layer = Number(document.getElementById('layer-select').value);
    const text = document.getElementById('slot-text').value || `动态内容：${slotName}`;
    layerState.find((entry) => entry.layer === layer).content[slotName] = {
      text,
      focusId: `focus-${slotName}-${layer}`,
    };
    sync();
  });

  document.getElementById('remove-content').addEventListener('click', () => {
    const slotName = document.getElementById('slot-select').value;
    for (const entry of layerState) {
      delete entry.content[slotName];
    }
    sync();
  });

  document.getElementById('insert-unknown').addEventListener('click', () => {
    layerState[0].content['ghost-slot'] = { text: '无人接收的内容' };
    sync();
  });

  document.getElementById('clear-unknown').addEventListener('click', () => {
    delete layerState[0].content['ghost-slot'];
    sync();
  });

  document.getElementById('toggle-mode').addEventListener('click', () => {
    const next = host.dataset.mode === 'declarative' ? 'script' : 'declarative';
    host.setMode(next);
    document.getElementById('mode-label').textContent = next;
  });

  document.getElementById('focus-demo').addEventListener('click', () => {
    layerState[0].content.content = {
      text: document.getElementById('editable-sample').value || '点击这里保持焦点再切换内容',
      focusId: 'focus-content-1',
    };
    sync();
  });

  // Re-render every second while the demo runs; the diff engine only touches
  // changed slots, so the focused input keeps caret/selection.
  setInterval(() => {
    if (document.getElementById('auto-toggle').checked) {
      const slotName = SLOT_NAMES[Math.floor(Math.random() * SLOT_NAMES.length)];
      const entry = layerState[0];
      if (entry.content[slotName]) {
        const base = entry.content[slotName].baseText
          || entry.content[slotName].text.split('·')[0];
        entry.content[slotName] = {
          ...entry.content[slotName],
          baseText: base,
          text: `${base}·${Date.now() % 1000}`,
        };
        sync();
      }
    }
  }, 1500);

  window.__slotHost = host;
}

async function initManager() {
  const store = new ManagerStore('');
  const queue = document.getElementById('queue-view');
  const history = document.getElementById('history-view');

  const render = (snapshot) => {
    renderQueueView(queue, snapshot, (entryId) => store.resolveRepair(entryId));
    renderHistoryView(history, snapshot);
    document.getElementById('view-revision').textContent =
      `两视图共享修订号：${snapshot.revision}`;
  };

  store.addEventListener('snapshot', (event) => render(event.detail));
  await store.fetchSnapshot();
  store.connect();

  document.getElementById('simulate-btn').addEventListener('click', async () => {
    await store.simulate(4);
    await store.fetchSnapshot();
  });
  document.getElementById('replay-btn').addEventListener('click', async () => {
    const first = Object.values(store.snapshot.active)[0];
    if (first) {
      await store.replay(first);
      await store.fetchSnapshot();
    }
  });
  document.getElementById('import-btn').addEventListener('click', async () => {
    await store.submitEntries([
      {
        entry_id: `manual-${Date.now()}`,
        slot_name: 'banner',
        kind: 'upsert',
        content: '手动导入的横幅',
        layer: 1,
        source: 'import',
        version: 1,
        at: Date.now(),
      },
      {
        entry_id: `manual-blank-${Date.now()}`,
        slot_name: 'footer',
        kind: 'upsert',
        content: '',
        layer: 1,
        source: 'import',
        version: 1,
        at: Date.now(),
      },
    ]);
  });

  window.__managerStore = store;
}

document.addEventListener('DOMContentLoaded', () => {
  initSlotPlayground();
  initManager().catch((error) => {
    document.getElementById('view-revision').textContent = `管理器加载失败：${error}`;
  });
});

export { SlotHost };
