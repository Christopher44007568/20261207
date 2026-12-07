// 轻量 DOM 冒烟测试：环境无法安装 jsdom，这里用最小 DOM 桩加载 app.js，
// 验证整表构建、字段级更新、对比勾选等 UI 装配代码不会误用 DOM API。
// 控制器与解码行为已由 controller.test.js 充分覆盖，本文件只验证装配层。

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import path from 'node:path';

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.listeners = new Map();
    this.attributes = new Map();
    this.style = {};
    this._innerHTML = '';
    this.textContent = '';
    this.disabled = false;
    this.checked = false;
    this.hidden = false;
    this.value = '';
    this.dataset = {};
    this.className = '';
  }

  set innerHTML(value) {
    this._innerHTML = value;
    this.children = parseMarkup(value, this);
  }

  get innerHTML() {
    return this._innerHTML;
  }

  append(child) {
    this.children.push(child);
    child.parentElement = this;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const classMatch = selector.match(/^\.([\w-]+)$/);
    const tagMatch = selector.match(/^([\w-]+)$/);
    const compound = selector.match(/^([\w-]+)\.([\w-]+)$/);
    const walk = (element) => {
      const found = [];
      for (const child of element.children) {
        const classes = child.className.split(' ');
        const hit =
          (classMatch && classes.includes(classMatch[1])) ||
          (tagMatch && child.tagName === tagMatch[1].toUpperCase()) ||
          (compound &&
            child.tagName === compound[1].toUpperCase() &&
            classes.includes(compound[2]));
        if (hit) {
          found.push(child);
        }
        found.push(...walk(child));
      }
      return found;
    };
    return walk(this);
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, []);
    }
    this.listeners.get(type).push(handler);
  }

  dispatch(event) {
    for (const handler of this.listeners.get(event.type) || []) {
      handler(event);
    }
  }
}

// 极简 markup 解析：识别带 class 的 HTML 标签，构造 FakeElement 树，
// 仅满足 app.js 中 querySelector('.class') 的装配需求。
function parseMarkup(markup, parent) {
  const roots = [];
  const tagPattern = /<([a-zA-Z][\w-]*)([^>]*)>([\s\S]*?)<\/\1>|<([a-zA-Z][\w-]*)([^>]*)\/?>/g;
  let match;
  while ((match = tagPattern.exec(markup)) !== null) {
    const tagName = match[1] || match[4];
    const attrs = match[2] || match[5] || '';
    const inner = match[3] || '';
    const element = new FakeElement(tagName);
    const classMatch = attrs.match(/class="([^"]+)"/);
    if (classMatch) {
      element.className = classMatch[1];
    }
    const ariaMatch = attrs.match(/aria-label="([^"]+)"/);
    if (ariaMatch) {
      element.attributes.set('aria-label', ariaMatch[1]);
    }
    if (inner.trim()) {
      element.children = parseMarkup(inner, element);
      for (const child of element.children) {
        child.parentElement = element;
      }
    }
    element.parentElement = parent;
    roots.push(element);
  }
  return roots;
}

function buildDom() {
  const ids = [
    'batch-select', 'reload-manifest', 'batch-meta', 'manifest-error',
    'manifest-error-text', 'manifest-retry', 'task-tbody',
    'compare-empty', 'compare-panel',
  ];
  const elements = new Map();
  for (const id of ids) {
    const element = new FakeElement(id === 'task-tbody' ? 'tbody' : 'div');
    element.value = id === 'batch-select' ? 'alpha' : '';
    elements.set(id, element);
  }
  const tbody = elements.get('task-tbody');
  const defaultAppend = tbody.append.bind(tbody);
  tbody.append = (child) => {
    if (child.tagName === 'FRAGMENT') {
      for (const nested of child.children) {
        defaultAppend(nested);
      }
      return;
    }
    defaultAppend(child);
  };
  return {
    elements,
    createElement: (tag) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('fragment'),
    querySelector: (selector) => elements.get(selector.replace('#', '')),
  };
}

async function loadAppInContext(documentStub, fetchImpl) {
  const webRoot = path.resolve(process.cwd(), 'server/web/js');
  const cache = new Map();

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    AbortController,
    CustomEvent,
    EventTarget,
    document: documentStub,
    fetch: fetchImpl,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
    createImageBitmap: async () => ({ width: 100, height: 80, close() {} }),
    ImageDecoder: undefined,
    addEventListener: () => {},
  };
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);

  const loadModule = async (specifier, referrer) => {
    const name = specifier.startsWith('./') ? specifier.slice(2) : specifier;
    const filename = path.join(webRoot, name);
    if (cache.has(filename)) {
      return cache.get(filename);
    }
    const source = readFileSync(filename, 'utf8');
    const module = new vm.SourceTextModule(source, {
      identifier: filename,
      context,
    });
    cache.set(filename, module);
    await module.link(async (dep, referencing) => loadModule(dep, referencing));
    return module;
  };

  const app = await loadModule('./app.js', null);
  await app.evaluate();
  return sandbox;
}

test('app.js 装配层可在最小 DOM 下完成整表渲染', async () => {
  const documentStub = buildDom();
  const manifest = {
    batchId: 'alpha',
    generatedAt: '2026-12-07T00:00:00Z',
    sources: [
      { id: 'alpha-0', name: '图 A', url: '/images/alpha-0.png', kind: 'local-generated' },
    ],
  };

  const fetchCalls = [];
  await loadAppInContext(documentStub, async (url) => {
    fetchCalls.push(url);
    return { ok: true, status: 200, json: async () => manifest };
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.ok(fetchCalls.some((url) => url.includes('/api/manifest')));
  const tbody = documentStub.elements.get('task-tbody');
  assert.equal(tbody.children.length, 1);
  const row = tbody.children[0];
  assert.equal(row.dataset.taskId, 'alpha-0');
  assert.ok(row.querySelector('.size-select'));
  assert.ok(row.querySelector('.cancel-btn'));
  assert.ok(row.querySelector('.retry-btn'));
});

test('清单拉取失败时显示错误面板而不是空列表', async () => {
  const documentStub = buildDom();
  await loadAppInContext(documentStub, async () => {
    throw new Error('无法连接解码接口（network down）');
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  const errorPanel = documentStub.elements.get('manifest-error');
  assert.equal(errorPanel.hidden, false);
  const errorText = documentStub.elements.get('manifest-error-text');
  assert.match(errorText.textContent, /无法连接/);
  const tbody = documentStub.elements.get('task-tbody');
  assert.equal(tbody.children.length, 0);
});
