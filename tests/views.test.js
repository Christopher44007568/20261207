import { test } from 'node:test';
import assert from 'node:assert/strict';

import { renderHistoryView, renderQueueView } from '../web/js/views.js';

// Minimal DOM just sufficient for the view renderers.
class StubNode {
  constructor(tag = '#text', text = '') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.textContent = text;
    this.className = '';
    this.listeners = {};
  }

  appendChild(child) {
    this.children.push(child);
  }

  append(...nodes) {
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  replaceChildren() {
    this.children = [];
  }

  addEventListener(type, fn) {
    this.listeners[type] = fn;
  }

  // Plain text serialization for assertions.
  get text() {
    const own = this.textContent || '';
    return own + this.children.map((child) => child.text).join('|');
  }
}

globalThis.document = {
  createElement: (tag) => new StubNode(tag),
};

const snapshot = {
  revision: 9,
  declared_slots: ['header', 'footer'],
  active: {
    header: {
      slot_name: 'header', entry_id: 'e-1', content: '标题', layer: 1, version: 1,
    },
  },
  to_repair: [
    { entry_id: 'e-2', slot_name: 'header', content: '重复', reason: 'duplicate_slot_name' },
  ],
  skipped: [
    {
      entry_id: 'e-3', slot_name: 'blank', status: 'skipped',
      reason: 'empty_content', source: 'import',
    },
    {
      entry_id: 'e-4', slot_name: 'ghost', status: 'skipped',
      reason: 'missing_named_slot', source: 'replay',
    },
  ],
  history: [
    {
      entry_id: 'e-1', slot_name: 'header', status: 'applied',
      source: 'feed', reason: '', times_seen: 1,
    },
    {
      entry_id: 'e-5', slot_name: 'header', status: 'replayed',
      source: 'replay', reason: 'late_result_kept_final', times_seen: 2,
    },
  ],
  views: [],
};

test('queue view shows active, repair and skipped reasons with sources', () => {
  const container = new StubNode('div');
  let repaired = null;
  renderQueueView(container, snapshot, (id) => {
    repaired = id;
  });
  const text = container.text;
  assert.match(text, /标题/);
  assert.match(text, /重复/);
  assert.match(text, /内容为空/);
  assert.match(text, /来源：import/);
  assert.match(text, /命名插槽缺失/);
  assert.match(text, /来源：replay/);

  const walk = (node) => [
    node,
    ...(node.children || []).flatMap(walk),
  ];
  const button = walk(container).find((node) => node.tagName === 'BUTTON');
  assert.ok(button);
  button.listeners.click();
  assert.equal(repaired, 'e-2');
});

test('history view shows timeline and the same skipped reason/source list', () => {
  const container = new StubNode('div');
  renderHistoryView(container, snapshot);
  const text = container.text;
  assert.match(text, /已并入历史/);
  assert.match(text, /迟到结果，已沿用最终确认/);
  assert.match(text, /出现 2 次/);
  assert.match(text, /内容为空/);
  assert.match(text, /命名插槽缺失/);
  assert.match(text, /来源：import/);
  assert.match(text, /来源：replay/);
});
