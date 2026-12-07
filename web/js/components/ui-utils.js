export function $(selector, root = document) {
  const element = root.querySelector(selector);
  if (!element) throw new Error(`Missing required element: ${selector}`);
  return element;
}

export function $$(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}

export function createElement(tagName, className = '', text = null) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  if (text !== null) element.textContent = text;
  return element;
}

export function formatTime(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return String(value ?? '');
  return date.toLocaleTimeString('zh-CN', { hour12: false }) + '.' + String(date.getMilliseconds()).padStart(3, '0');
}

export function showToast(message, kind = 'info', timeoutMs = 3600) {
  const region = $('#toastRegion');
  const toast = createElement('div', `toast ${kind}`, message);
  region.appendChild(toast);
  window.setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(6px)';
    window.setTimeout(() => toast.remove(), 180);
  }, timeoutMs);
  return toast;
}

export function setText(element, text) {
  element.textContent = String(text ?? '');
}

export function clearNode(element) {
  while (element.firstChild) element.removeChild(element.firstChild);
}
