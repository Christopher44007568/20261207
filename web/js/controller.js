// 版本化的 TagInput 控制器。模块重载时旧控制器调用 detach() 清理全部监听，
// 新控制器调用 attach() 重新接管同一个宿主元素。
export const CONTROLLER_VERSION = '1.0.0';

const MAX_TAGS = 10;
const TAG_RE = /^[\p{L}\p{N}_-]{1,24}$/u;

export function isValidTag(value) {
  return TAG_RE.test(String(value ?? '').trim());
}

export function attachController(host) {
  const listeners = [];

  // 首次挂载时，若宿主尚未加载初始值，则从 initialTags 灌入；
  // HMR 接管时宿主通常已有标签，保持现状不重复灌入
  if (
    host.state.lastOrigin === 'init' &&
    !host.state.tags.length &&
    host.state.initialTags.length
  ) {
    host.state.tags = [...host.state.initialTags];
  }

  function on(target, type, handler, options) {
    target.addEventListener(type, handler, options);
    listeners.push({ target, type, handler, options });
  }

  function off(target, type, handler, options) {
    target.removeEventListener(type, handler, options);
  }

  function emit(type, detail) {
    host.element.dispatchEvent(
      new CustomEvent(type, { bubbles: true, composed: true, detail }),
    );
  }

  function renderTag(tag) {
    const chip = document.createElement('span');
    chip.className = 'tag-chip';
    chip.textContent = tag;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'tag-remove';
    remove.setAttribute('aria-label', `移除 ${tag}`);
    remove.textContent = '×';
    on(remove, 'click', () => removeTag(tag, 'user'));
    chip.append(remove);
    return chip;
  }

  function render() {
    const { listEl, inputEl } = host.refs;
    listEl.querySelectorAll('.tag-chip').forEach((node) => node.remove());
    for (const tag of host.state.tags) {
      listEl.insertBefore(renderTag(tag), inputEl);
    }
    host.syncFormValue();
  }

  function setValidity(message) {
    host.state.validationMessage = message;
    host.internals.setValidity(
      message ? { customError: true } : {},
      message || '',
      host.refs.inputEl,
    );
    host.element.toggleAttribute('invalid', Boolean(message));
    host.element.classList.toggle('is-invalid', Boolean(message));
  }

  function addTag(raw, origin) {
    if (host.state.disabled || host.state.readonly) return false;
    const value = String(raw ?? '').trim();
    if (!value) return false;
    if (!isValidTag(value)) {
      setValidity(`“${value}” 不是合法标签：仅允许 1-24 位字母、数字、下划线或连字符`);
      emit('tag:invalid', { value, origin });
      return false;
    }
    if (host.state.tags.includes(value)) {
      setValidity(`“${value}” 已存在`);
      return false;
    }
    if (host.state.tags.length >= MAX_TAGS) {
      setValidity(`最多只能添加 ${MAX_TAGS} 个标签`);
      return false;
    }
    host.state.tags.push(value);
    host.state.lastOrigin = origin;
    setValidity('');
    host.refs.inputEl.value = '';
    render();
    emit('change', { value: host.getValue(), origin });
    return true;
  }

  function removeTag(tag, origin) {
    if (host.state.disabled || host.state.readonly) return;
    const next = host.state.tags.filter((item) => item !== tag);
    if (next.length === host.state.tags.length) return;
    host.state.tags = next;
    host.state.lastOrigin = origin;
    render();
    emit('change', { value: host.getValue(), origin });
  }

  function commitDraft(origin) {
    const draft = host.refs.inputEl.value.trim();
    host.refs.inputEl.value = '';
    if (draft) addTag(draft, origin);
  }

  function handleInput(event) {
    host.state.draft = event.target.value;
    if (host.state.composing) {
      emit('tag:composing', { draft: event.target.value });
    } else {
      emit('tag:input', { draft: event.target.value });
    }
  }

  function handleCompositionStart() {
    host.state.composing = true;
    host.element.classList.add('is-composing');
    emit('tag:compositionstart', { draft: host.refs.inputEl.value });
  }

  function handleCompositionEnd(event) {
    host.state.composing = false;
    host.element.classList.remove('is-composing');
    host.state.draft = event.target.value;
    emit('tag:compositionend', { draft: event.target.value });
  }

  function handleKeydown(event) {
    if (event.key === 'Enter' || event.key === ',') {
      if (host.state.composing) return; // IME 确认 Enter 不能触发提交
      event.preventDefault();
      const draft = host.refs.inputEl.value.trim();
      host.refs.inputEl.value = '';
      if (draft) addTag(draft, 'user');
    } else if (
      event.key === 'Backspace' &&
      !event.target.value &&
      host.state.tags.length
    ) {
      removeTag(host.state.tags[host.state.tags.length - 1], 'user');
    }
  }

  function handleBlur() {
    if (!host.state.composing && host.refs.inputEl.value.trim()) {
      commitDraft('user');
    }
  }

  function handleFormReset() {
    host.state.tags = [...host.state.initialTags];
    host.state.lastOrigin = 'reset';
    host.refs.inputEl.value = '';
    setValidity('');
    render();
    emit('change', { value: host.getValue(), origin: 'reset' });
  }

  function handleFormSubmit(event) {
    if (host.state.composing) {
      // 提交瞬间仍在组合：先强制结束组合，未确认草稿不进入数据
      host.state.composing = false;
      host.element.classList.remove('is-composing');
      host.refs.inputEl.value = '';
    }
    if (host.refs.inputEl.value.trim()) commitDraft('user');
    host.syncFormValue();
    if (host.element.hasAttribute('required') && !host.state.tags.length) {
      setValidity('请至少添加一个标签');
    }
    if (host.internals.validity && !host.internals.validity.valid && event.cancelable) {
      event.preventDefault();
    }
  }

  // 输入框监听（组件重建节点时随控制器一起清理）
  const { inputEl, listEl, form } = host.refs;
  on(inputEl, 'input', handleInput);
  on(inputEl, 'keydown', handleKeydown);
  on(inputEl, 'blur', handleBlur);
  on(inputEl, 'compositionstart', handleCompositionStart);
  on(inputEl, 'compositionend', handleCompositionEnd);
  on(listEl, 'click', (event) => {
    if (event.target === listEl) inputEl.focus();
  });
  // 表单级监听：reset / submit
  if (form) {
    on(form, 'reset', handleFormReset);
    on(form, 'submit', handleFormSubmit);
  }

  host.api = {
    version: CONTROLLER_VERSION,
    addTag: (raw) => addTag(raw, 'external'),
    removeTag: (tag) => removeTag(tag, 'external'),
    clear: () => {
      host.state.tags = [];
      host.state.lastOrigin = 'external';
      render();
      emit('change', { value: host.getValue(), origin: 'external' });
    },
    reset: handleFormReset,
    get composing() {
      return host.state.composing;
    },
  };

  render();
  if (host.element.hasAttribute('required') && !host.state.tags.length) {
    setValidity('请至少添加一个标签');
  }

  return {
    version: CONTROLLER_VERSION,
    detach() {
      for (const entry of listeners.splice(0)) {
        off(entry.target, entry.type, entry.handler, entry.options);
      }
      host.api = null;
    },
    addTag: (raw) => addTag(raw, 'external'),
    removeTag: (tag) => removeTag(tag, 'external'),
    reset: handleFormReset,
  };
}
