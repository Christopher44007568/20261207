// tag-input.js —— 只定义一次的自定义元素外壳（FormAssociatedCustomElement）。
// 业务逻辑放在版本化的 controller.js 中；模块重载时通过 window.__TAG_INPUT_HMR__
// 重新挂载控制器，旧控制器的全部监听器和表单关联随之失效。
import { attachController, CONTROLLER_VERSION, isValidTag } from './controller.js';

// registry 挂在 globalThis 上，模块重载产生新实例时也复用同一份，
// 已注册的 attach 不被新实例覆盖，保证 HMR 前后宿主集合连续。
const registry = (globalThis.__TAG_INPUT_HMR__ ||= {
  hosts: new Set(),
  attach: null,
  controllerVersion: null,
});

function parseInitialTags(element) {
  const raw = element.getAttribute('value');
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((tag) => Boolean(tag) && isValidTag(tag));
}

export class TagInputElement extends HTMLElement {
  static formAssociated = true;
  static observedAttributes = ['disabled', 'required', 'readonly'];

  constructor() {
    super();
    // 控制器统一以 host.element 访问自定义元素节点；元素把自己作为 host 传入
    this.element = this;
    this.internals = this.attachInternals();
    this.state = {
      tags: [],
      initialTags: [],
      draft: '',
      composing: false,
      disabled: false,
      readonly: false,
      lastOrigin: 'init',
      validationMessage: '',
    };
    this.api = null;
    this.controllerHandle = null;
  }

  connectedCallback() {
    if (!this.shadowRoot) {
      const shadow = this.attachShadow({ mode: 'open' });
      shadow.innerHTML = `
        <style>
          :host { display: inline-block; font: inherit; }
          .tag-list {
            display: flex; flex-wrap: wrap; gap: 4px; align-items: center;
            min-height: 38px; padding: 4px 8px;
            border: 1px solid #888; border-radius: 6px; background: #fff;
          }
          :host([invalid]) .tag-list { border-color: #c0392b; }
          :host([disabled]) .tag-list { background: #eee; opacity: .65; }
          .tag-chip {
            display: inline-flex; align-items: center; gap: 4px;
            padding: 2px 6px; border-radius: 999px;
            background: #e8f0fe; color: #1a4fa0; font-size: 13px;
          }
          .tag-remove {
            border: 0; background: none; cursor: pointer;
            color: inherit; font-size: 14px; line-height: 1; padding: 0;
          }
          input {
            flex: 1 1 80px; min-width: 80px; border: 0; outline: none;
            font: inherit; padding: 4px; background: transparent;
          }
        </style>
        <div class="tag-list" part="list">
          <input type="text" part="input" autocomplete="off"
                 aria-label="输入标签，回车或逗号添加" />
        </div>
      `;
      this.refs = {
        listEl: shadow.querySelector('.tag-list'),
        inputEl: shadow.querySelector('input'),
        form: null,
      };
    }
    this.state.disabled = this.hasAttribute('disabled');
    this.state.readonly = this.hasAttribute('readonly');
    this.refs.inputEl.disabled = this.state.disabled;
    this.refs.inputEl.readOnly = this.state.readonly;
    if (!this.state.tags.length) {
      this.state.initialTags = parseInitialTags(this);
      this.state.tags = [...this.state.initialTags];
    }
    this._mountController();
    registry.hosts.add(this);
  }

  disconnectedCallback() {
    registry.hosts.delete(this);
    this._unmountController();
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (!this.refs || oldValue === newValue) return;
    if (name === 'disabled') {
      this.state.disabled = newValue !== null;
      this.refs.inputEl.disabled = this.state.disabled;
    } else if (name === 'readonly') {
      this.state.readonly = newValue !== null;
      this.refs.inputEl.readOnly = this.state.readonly;
    }
  }

  _mountController() {
    this.refs.form = this.internals.form;
    // registry.attach 在模块首次加载时注册；HMR 后由 __hmrTakeover__ 替换为新版本
    this.controllerHandle = registry.attach(this);
  }

  _unmountController() {
    if (this.controllerHandle) {
      this.controllerHandle.detach();
      this.controllerHandle = null;
    }
    // 表单关联失效：清空 ElementInternals 上的提交值与校验锚点
    if (this.internals && this.internals.setFormValue) {
      this.internals.setFormValue(null);
      this.internals.setValidity({});
    }
  }

  // HMR：由新版本模块调用，旧监听先全部摘除再接管
  __reloadController(attachFn, version) {
    this._unmountController();
    this.controllerHandle = attachFn(this);
    this.dispatchEvent(
      new CustomEvent('tag:reloaded', {
        bubbles: true,
        composed: true,
        detail: { version },
      }),
    );
  }

  syncFormValue() {
    if (!this.internals?.setFormValue) return;
    // 无效值不会进入提交数据：只有通过校验、已确认的标签才写入 FormData
    const value = this.state.tags.join(',');
    this.internals.setFormValue(value || null);
  }

  getValue() {
    return this.state.tags.join(',');
  }

  get value() {
    return this.state.tags.join(',');
  }

  set value(next) {
    if (!this.state) return; // 基类构造期间 state 尚未初始化
    this.state.lastOrigin = 'external';
    const tags = String(next ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    this.state.tags = [];
    let accepted = 0;
    for (const tag of tags) {
      if (this.api && this.api.addTag(tag)) accepted += 1;
    }
    if (!accepted) this.syncFormValue();
  }

  get values() {
    return [...this.state.tags];
  }

  get lastOrigin() {
    return this.state.lastOrigin;
  }

  get composing() {
    return this.state.composing;
  }

  get form() {
    return this.internals.form;
  }

  get validity() {
    return this.internals.validity;
  }

  get validationMessage() {
    return this.internals.validationMessage;
  }

  checkValidity() {
    return this.internals.checkValidity();
  }

  reportValidity() {
    return this.internals.reportValidity();
  }

  formDisabledCallback(disabled) {
    this.state.disabled = disabled;
    if (this.refs) this.refs.inputEl.disabled = disabled;
  }

  formResetCallback() {
    // 值恢复由控制器的 form reset 监听统一处理（含事件派发与渲染），
    // 这里仅保留回调以确认浏览器正确识别本元素为表单关联控件。
  }

  formStateRestoreCallback(state, mode) {
    // 浏览器自动填充 / 往返恢复：恢复的值同样要经过校验
    if (typeof state !== 'string') return;
    const restored = state.split(',').map((item) => item.trim()).filter(Boolean);
    this.state.tags = restored.filter((tag) => isValidTag(tag));
    this.state.lastOrigin = mode === 'restore' ? 'restore' : 'autocomplete';
    this.syncFormValue();
  }
}

registry.attach ||= attachController;
registry.controllerVersion ||= CONTROLLER_VERSION;

if (!customElements.get('tag-input')) {
  customElements.define('tag-input', TagInputElement);
}

export function __hmrTakeover__(attachFn = attachController, version = CONTROLLER_VERSION) {
  registry.attach = attachFn;
  registry.controllerVersion = version;
  for (const host of registry.hosts) {
    host.__reloadController(attachFn, version);
  }
}
