import test from 'node:test';
import assert from 'node:assert/strict';
import { installDomGlobals, StubElement, StubInput, StubInternals, StubNode, StubForm, trackListeners } from './dom-stub.js';

installDomGlobals();
globalThis.HTMLElement = StubElement;

// tag-input.js 依赖的浏览器全局，在加载模块前准备好
class FakeCustomElementRegistry {
  constructor() {
    this.definitions = new Map();
  }
  define(name, ctor) {
    if (this.definitions.has(name)) throw new Error(`重复定义: ${name}`);
    this.definitions.set(name, ctor);
  }
  get(name) {
    return this.definitions.get(name);
  }
}

globalThis.customElements = new FakeCustomElementRegistry();

const moduleUrl = new URL('../web/js/tag-input.js', import.meta.url);
const { TagInputElement, __hmrTakeover__ } = await import(moduleUrl);

TagInputElement.prototype.attachInternals = function attachInternals() {
  const internals = new StubInternals();
  this.internals = internals;
  return internals;
};

TagInputElement.prototype.attachShadow = function attachShadow() {
  const shadow = new StubNode();
  const listEl = new StubNode();
  const inputEl = new StubInput();
  listEl.append(inputEl);
  shadow.append(listEl);
  shadow.querySelector = (selector) =>
    selector === '.tag-list' ? listEl : selector === 'input' ? inputEl : null;
  this.shadowRoot = shadow;
  return shadow;
};

function createElement(attributes = {}) {
  const element = new TagInputElement();
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, value);
  }
  return element;
}

test('自定义元素只定义一次，重复模块执行不会抛错', async () => {
  assert.ok(customElements.get('tag-input') === TagInputElement);
  // 重新执行模块（模拟 HMR 重新加载）
  const reloaded = await import(`${moduleUrl.href}?hmr=${Date.now()}`);
  assert.equal(customElements.get('tag-input'), TagInputElement);
  assert.equal(typeof reloaded.__hmrTakeover__, 'function');
});

test('connectedCallback 挂载控制器并同步初始表单值', () => {
  const form = new StubForm();
  const element = createElement({ name: 'tags', value: 'alpha,beta' });
  element.internals.form = form;
  element.connectedCallback();

  assert.deepEqual(element.state.tags, ['alpha', 'beta']);
  assert.equal(element.internals.formValue, 'alpha,beta');
  assert.ok(element.api, '控制器 API 已挂载');

  element.disconnectedCallback();
  assert.equal(element.api, null, '断开后控制器卸载');
  assert.equal(element.internals.formValue, null, '表单关联值被清除');
});

test('value setter 走外部赋值来源并过滤非法值', () => {
  const element = createElement({});
  element.connectedCallback();

  element.value = 'one,two,bad tag!';
  assert.equal(element.lastOrigin, 'external');
  assert.deepEqual(element.state.tags, ['one', 'two']);
  assert.equal(element.internals.formValue, 'one,two');

  element.disconnectedCallback();
});

test('HMR 接管：旧监听全部摘除后新控制器工作，且无重复响应', () => {
  const form = trackListeners(new StubForm());
  const element = createElement({ value: 'seed' });
  element.internals.form = form;
  element.connectedCallback();

  let changeCount = 0;
  element.addEventListener('change', () => {
    changeCount += 1;
  });

  const formCounts = { ...form.__counts };
  assert.ok(formCounts.reset >= 1 && formCounts.submit >= 1);

  // 触发接管：window registry 中的所有宿主被重新挂载
  __hmrTakeover__();

  const afterReload = { ...form.__counts };
  assert.deepEqual(afterReload, formCounts, '卸载与重挂数量抵消，无监听残留');

  element.api.addTag('after-hmr');
  assert.equal(changeCount, 1, '只触发一次 change，证明旧控制器已失效');
  assert.deepEqual(element.state.tags, ['seed', 'after-hmr']);

  element.disconnectedCallback();
});

test('formDisabledCallback 同步禁用状态', () => {
  const element = createElement({});
  element.connectedCallback();
  element.formDisabledCallback(true);
  assert.equal(element.state.disabled, true);
  assert.equal(element.refs.inputEl.disabled, true);
  element.formDisabledCallback(false);
  assert.equal(element.state.disabled, false);
  element.disconnectedCallback();
});

test('formStateRestoreCallback 恢复值并标记来源', () => {
  const element = createElement({});
  element.connectedCallback();
  element.formStateRestoreCallback('restored,one', 'restore');
  assert.deepEqual(element.state.tags, ['restored', 'one']);
  assert.equal(element.lastOrigin, 'restore');
  assert.equal(element.internals.formValue, 'restored,one');
  element.disconnectedCallback();
});

test('初始 value 属性中的非法标签在挂载时被过滤', () => {
  const element = createElement({ value: 'valid,bad tag!,also-good' });
  element.connectedCallback();
  assert.deepEqual(element.state.tags, ['valid', 'also-good']);
  assert.equal(element.internals.formValue, 'valid,also-good');
  element.disconnectedCallback();
});
