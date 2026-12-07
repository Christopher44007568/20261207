// Tiny DOM helpers shared by the UI modules (zero dependencies).
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") { node.className = value; continue; }
    if (key === "text") { node.textContent = value; continue; }
    if (key === "html") { node.innerHTML = value; continue; }
    if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
      continue;
    }
    if (key === "hidden") { node.hidden = Boolean(value); continue; }
    if (key === "disabled") { if (value) node.disabled = true; continue; }
    const isAttr = key.startsWith("data-") || key.startsWith("aria-") ||
      ["role", "href", "type", "id", "tabindex", "title", "target", "rel", "for", "value", "min", "max", "step", "rows", "cols", "placeholder", "accept", "name", "checked", "open"].includes(key);
    if (isAttr && value !== undefined && value !== null && value !== false) {
      node.setAttribute(key, String(value));
    }
    if (key === "value" && value !== undefined && value !== null) node.value = String(value);
    if (key === "checked" && value) node.checked = true;
  }
  for (const child of [].concat(children)) {
    if (child == null || child === false) continue;
    node.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
  }
  return node;
}

export function $(selector, root = document) { return root.querySelector(selector); }
export function $$(selector, root = document) { return Array.from(root.querySelectorAll(selector)); }

export function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}
