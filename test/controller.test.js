import test from 'node:test';
import assert from 'node:assert/strict';
import { attachController, isValidTag } from '../web/js/controller.js';
import { makeHost, trackListeners, StubForm, StubNode, installDomGlobals } from './dom-stub.js';

installDomGlobals();

function keydown(input, key, extra = {}) {
  input.dispatchEvent(
    new KeyboardEventLike('keydown', { key, cancelable: true, ...extra }),
  );
}

class KeyboardEventLike extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.key = init.key;
  }
}

function chips(host) {
  return host.refs.listEl.querySelectorAll('.tag-chip').length;
}

test('isValidTag 规则：中英文、数字、下划线、连字符合法；空格等非法', () => {
  for (const tag of ['a', 'tag-1', '中文标签', 'ABC_xyz', 'Ünïcode_2']) {
    assert.ok(isValidTag(tag), `应合法: ${tag}`);
  }
  for (const tag of ['', '  ', 'bad tag', 'dot.name', 'a'.repeat(25)]) {
    assert.equal(isValidTag(tag), false, `应非法: ${tag}`);
  }
});

test('用户输入：回车添加标签并同步 ElementInternals 表单值', () => {
  const host = makeHost();
  attachController(host);
  host.refs.inputEl.value = 'alpha';
  keydown(host.refs.inputEl, 'Enter');

  assert.deepEqual(host.state.tags, ['alpha']);
  assert.equal(host.state.lastOrigin, 'user');
  assert.equal(host.internals.formValue, 'alpha');
  assert.equal(chips(host), 1);
});

test('逗号键添加标签且不会把逗号残留在输入框', () => {
  const host = makeHost();
  attachController(host);
  host.refs.inputEl.value = 'comma-tag';
  keydown(host.refs.inputEl, ',');
  assert.deepEqual(host.state.tags, ['comma-tag']);
  assert.equal(host.refs.inputEl.value, '');
  assert.equal(host.internals.formValue, 'comma-tag');
});

test('一次粘贴多个逗号分隔值：逐个校验，非法整体不入库', () => {
  const host = makeHost();
  const handle = attachController(host);
  assert.equal(handle.addTag('one,two,bad tag'), false);
  assert.deepEqual(host.state.tags, []);
  assert.equal(host.internals.formValue, null);
});

test('外部赋值与用户输入来源可区分', () => {
  const host = makeHost();
  const handle = attachController(host);
  handle.addTag('external-one');
  assert.equal(host.state.lastOrigin, 'external');

  host.refs.inputEl.value = 'user-one';
  keydown(host.refs.inputEl, 'Enter');
  assert.equal(host.state.lastOrigin, 'user');
});

test('无效值不能进入标签列表和表单数据，并给出原因', () => {
  const host = makeHost();
  attachController(host);
  const invalids = [];
  host.element.addEventListener('tag:invalid', (e) => invalids.push(e.detail));

  host.refs.inputEl.value = 'bad tag!';
  keydown(host.refs.inputEl, 'Enter');

  assert.equal(host.state.tags.length, 0);
  assert.equal(host.internals.formValue, null);
  assert.equal(host.internals.validity.valid, false);
  assert.ok(host.internals.validationMessage.includes('不是合法标签'));
  assert.equal(invalids.length, 1);
  assert.equal(invalids[0].value, 'bad tag!');
});

test('重复标签被拒绝', () => {
  const host = makeHost();
  const handle = attachController(host);
  assert.equal(handle.addTag('dup'), true);
  assert.equal(handle.addTag('dup'), false);
  assert.deepEqual(host.state.tags, ['dup']);
});

test('输入法组合期间：Enter 不提交，未确认文本不进入完成列表', () => {
  const host = makeHost();
  attachController(host);
  const input = host.refs.inputEl;

  input.dispatchEvent(new Event('compositionstart'));
  input.value = 'ni';
  input.dispatchEvent(new Event('input'));
  assert.equal(host.state.composing, true);

  // 组合中的 Enter 是 IME 选词确认，绝不能当提交
  keydown(input, 'Enter');
  assert.deepEqual(host.state.tags, []);
  assert.equal(chips(host), 0);
  assert.equal(host.internals.formValue, null);

  input.value = '你好';
  input.dispatchEvent(new Event('compositionend'));
  assert.equal(host.state.composing, false);

  // 组合结束后用户显式回车才进入完成列表
  keydown(input, 'Enter');
  assert.deepEqual(host.state.tags, ['你好']);
  assert.equal(host.internals.formValue, '你好');
});

test('组合期间提交表单：未确认草稿被丢弃，已确认标签正常提交', () => {
  const form = new StubForm();
  const host = makeHost({ form });
  const handle = attachController(host);
  handle.addTag('confirmed');

  host.refs.inputEl.dispatchEvent(new Event('compositionstart'));
  host.refs.inputEl.value = '未确认候选词';

  const submitEvent = new Event('submit', { cancelable: true });
  form.dispatchEvent(submitEvent);

  assert.deepEqual(host.state.tags, ['confirmed']);
  assert.equal(host.internals.formValue, 'confirmed');
  assert.equal(host.refs.inputEl.value, '');
  assert.equal(host.state.composing, false);
});

test('表单 reset 恢复初始值并标记 origin=reset', () => {
  const form = new StubForm();
  const host = makeHost({ form, initialValue: '前端,web-component' });
  attachController(host);
  assert.deepEqual(host.state.tags, ['前端', 'web-component']);

  host.refs.inputEl.value = 'extra';
  keydown(host.refs.inputEl, 'Enter');
  assert.equal(host.state.tags.length, 3);

  form.dispatchEvent(new Event('reset'));
  assert.deepEqual(host.state.tags, ['前端', 'web-component']);
  assert.equal(host.state.lastOrigin, 'reset');
  assert.equal(host.internals.formValue, '前端,web-component');
});

test('禁用状态：拒绝新增，已确认的值保留', () => {
  const host = makeHost();
  const handle = attachController(host);
  handle.addTag('kept');
  host.state.disabled = true;

  assert.equal(handle.addTag('blocked'), false);
  host.refs.inputEl.value = 'blocked2';
  keydown(host.refs.inputEl, 'Enter');
  assert.deepEqual(host.state.tags, ['kept']);
  assert.equal(host.internals.formValue, 'kept');
});

test('required 且无标签时校验失败', () => {
  const host = makeHost({ required: true });
  attachController(host);
  assert.equal(host.internals.validity.valid, false);
  assert.ok(host.internals.validationMessage.includes('至少添加一个'));
});

test('模块重载：detach 摘除全部监听，重新 attach 后功能恢复', () => {
  const form = trackListeners(new StubForm());
  const host = makeHost({ form });
  trackListeners(host.refs.inputEl);
  trackListeners(host.refs.listEl);

  const first = attachController(host);
  const inputCountsAfterAttach = { ...host.refs.inputEl.__counts };
  const formCountsAfterAttach = { ...form.__counts };
  assert.ok(Object.values(inputCountsAfterAttach).reduce((a, b) => a + b, 0) > 0);
  assert.ok(formCountsAfterAttach.submit >= 1 && formCountsAfterAttach.reset >= 1);

  // 模拟 HMR：旧控制器卸载
  first.detach();
  const totalInput = Object.values(host.refs.inputEl.__counts).reduce((a, b) => a + b, 0);
  const totalForm = Object.values(form.__counts).reduce((a, b) => a + b, 0);
  assert.equal(totalInput, 0, '输入框监听应全部摘除');
  assert.equal(totalForm, 0, '表单监听应全部摘除');
  assert.equal(host.api, null);

  // 新控制器接管
  const second = attachController(host);
  host.refs.inputEl.value = 'after-reload';
  keydown(host.refs.inputEl, 'Enter');
  assert.deepEqual(host.state.tags, ['after-reload']);

  // 旧实例不会重复响应：reset 只触发一次恢复
  form.dispatchEvent(new Event('reset'));
  assert.equal(host.state.lastOrigin, 'reset');
  second.detach();
});

test('重载后旧监听器不残留：同一事件只被新控制器处理一次', () => {
  const form = trackListeners(new StubForm());
  const host = makeHost({ form });
  let changeCount = 0;
  host.element.addEventListener('change', () => changeCount += 1);

  const first = attachController(host);
  first.detach();
  attachController(host);

  host.refs.inputEl.value = 'once';
  keydown(host.refs.inputEl, 'Enter');
  assert.equal(changeCount, 1, 'change 事件只应触发一次');
});

test('Backspace 在空输入框删除最后一个标签', () => {
  const host = makeHost();
  const handle = attachController(host);
  handle.addTag('a');
  handle.addTag('b');
  host.refs.inputEl.value = '';
  keydown(host.refs.inputEl, 'Backspace');
  assert.deepEqual(host.state.tags, ['a']);
});

test('blur 时提交草稿', () => {
  const host = makeHost();
  attachController(host);
  host.refs.inputEl.value = 'onblur';
  host.refs.inputEl.dispatchEvent(new Event('blur'));
  assert.deepEqual(host.state.tags, ['onblur']);
});

test('移除标签按钮可用', () => {
  const host = makeHost();
  const handle = attachController(host);
  handle.addTag('removable');
  const chip = host.refs.listEl.querySelectorAll('.tag-chip')[0];
  const button = chip.childNodes.find((node) => node.tagName === 'BUTTON');
  assert.ok(button instanceof StubNode);
  button.dispatchEvent(new Event('click', { bubbles: true }));
  assert.deepEqual(host.state.tags, []);
});
