// Builds the REAL controls used by the preview stage: native <button> and
// <a> elements plus accessible composite widgets (tabs, segmented radio,
// switch, combobox). Every root carries data-focus-target / coordinate and
// is the element the focus round focuses and measures.

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") { node.className = value; continue; }
    if (key === "text") { node.textContent = value; continue; }
    if (key === "hidden") { node.hidden = Boolean(value); continue; }
    if (key === "disabled") { if (value) node.disabled = true; continue; }
    const isAttr = key.startsWith("data-") || key.startsWith("aria-") ||
      ["role", "href", "type", "id", "tabindex", "title", "target", "rel"].includes(key);
    if (isAttr && value !== undefined && value !== null && value !== false) {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of [].concat(children)) {
    if (child == null) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

export function buildControl(target) {
  const baseAttrs = {
    "data-focus-target": target.id,
    "data-section": target.section,
    "data-kind": target.kind,
    "data-coordinate": target.coordinate,
    "data-testid": target.testid,
    "aria-label": target.label,
  };
  switch (target.kind) {
    case "button":
      return buildButton(target, baseAttrs);
    case "link":
      return buildLink(target, baseAttrs);
    case "tabs":
      return buildTabs(target, baseAttrs);
    case "segmented":
      return buildSegmented(target, baseAttrs);
    case "switch":
      return buildSwitch(target, baseAttrs);
    case "combobox":
      return buildCombobox(target, baseAttrs);
    default:
      return buildButton(target, baseAttrs);
  }
}

function buildButton(target, attrs) {
  const classes = ["fo-btn", `fo-btn--${target.id.replace("btn-", "")}`];
  const button = el("button", {
    ...attrs, class: classes.join(" "), type: "button",
    ...(target.focusable === false ? { disabled: true } : { tabindex: "0" }),
  }, [target.label]);
  if (target.focusable === false) button.setAttribute("aria-disabled", "true");
  button.addEventListener("click", () => {
    button.dispatchEvent(new CustomEvent("fo:control-activated", { bubbles: true, detail: { target } }));
  });
  return { root: button, focusEl: button, target };
}

function buildLink(target, attrs) {
  const link = el("a", {
    ...attrs, class: "fo-link", href: target.href || "#stage",
    ...(target.external ? { target: "_blank", rel: "noopener noreferrer" } : {}),
  }, [target.label, target.external ? " ↗" : ""]);
  link.addEventListener("click", (event) => {
    if ((target.href || "").startsWith("#")) {
      event.preventDefault();
      link.dispatchEvent(new CustomEvent("fo:control-activated", { bubbles: true, detail: { target } }));
    }
  });
  return { root: link, focusEl: link, target };
}

function buildTabs(target, attrs) {
  const names = target.children || ["概览", "轮廓", "指标"];
  const labels = { "tab-overview": "概览", "tab-outline": "轮廓", "tab-metrics": "指标" };
  const root = el("div", { ...attrs, class: "fo-tabs", role: "tablist", tabindex: "0", "aria-label": target.label });
  const tabs = names.map((id, i) => {
    const tab = el("button", {
      class: "fo-tab", type: "button", role: "tab", id,
      "aria-selected": i === 0 ? "true" : "false", tabindex: i === 0 ? "0" : "-1",
    }, [labels[id] || id]);
    return tab;
  });
  const select = (idx) => {
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", i === idx ? "true" : "false");
      tab.tabIndex = i === idx ? 0 : -1;
    });
    root.dataset.activeTab = names[idx];
  };
  root.addEventListener("keydown", (event) => {
    const current = tabs.findIndex((t) => t.getAttribute("aria-selected") === "true");
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = (current + 1) % tabs.length;
      select(next); tabs[next].focus();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      const prev = (current - 1 + tabs.length) % tabs.length;
      select(prev); tabs[prev].focus();
    } else if (event.key === "Home") {
      event.preventDefault(); select(0); tabs[0].focus();
    } else if (event.key === "End") {
      event.preventDefault(); select(tabs.length - 1); tabs[tabs.length - 1].focus();
    }
  });
  tabs.forEach((tab, i) => tab.addEventListener("click", () => select(i)));
  root.append(...tabs);
  return { root, focusEl: root, target };
}

function buildSegmented(target, attrs) {
  const options = [
    { id: "seg-light", label: "浅色" },
    { id: "seg-dark", label: "深色" },
    { id: "seg-hc", label: "高对比" },
  ];
  const root = el("div", { ...attrs, class: "fo-segmented", role: "radiogroup", tabindex: "0", "aria-label": target.label });
  const items = options.map((opt, i) => {
    const radio = el("button", {
      class: "fo-seg-item", type: "button", role: "radio", id: opt.id,
      "aria-checked": i === 0 ? "true" : "false", tabindex: i === 0 ? "0" : "-1",
    }, [opt.label]);
    radio.addEventListener("click", () => select(i));
    return radio;
  });
  const select = (idx) => {
    items.forEach((item, i) => {
      item.setAttribute("aria-checked", i === idx ? "true" : "false");
      item.tabIndex = i === idx ? 0 : -1;
    });
    root.dataset.selected = options[idx].id;
    root.dispatchEvent(new CustomEvent("fo:segmented-change", { bubbles: true, detail: { value: options[idx].id } }));
  };
  root.addEventListener("keydown", (event) => {
    const current = items.findIndex((i) => i.getAttribute("aria-checked") === "true");
    if (["ArrowRight", "ArrowDown"].includes(event.key)) {
      event.preventDefault(); const n = (current + 1) % items.length; select(n); items[n].focus();
    } else if (["ArrowLeft", "ArrowUp"].includes(event.key)) {
      event.preventDefault(); const p = (current - 1 + items.length) % items.length; select(p); items[p].focus();
    }
  });
  root.append(...items);
  return { root, focusEl: root, target };
}

function buildSwitch(target, attrs) {
  const button = el("button", {
    ...attrs, class: "fo-switch", type: "button", role: "switch",
    "aria-checked": "true",
  }, [el("span", { class: "fo-switch-track", "aria-hidden": "true" }, [el("span", { class: "fo-switch-thumb" })])]);
  const label = el("span", { class: "fo-switch-label" }, [target.label]);
  const wrap = el("span", { class: "fo-switch-wrap" }, [button, label]);
  button.addEventListener("click", () => {
    const next = button.getAttribute("aria-checked") !== "true";
    button.setAttribute("aria-checked", String(next));
    button.dispatchEvent(new CustomEvent("fo:switch-change", { bubbles: true, detail: { checked: next } }));
  });
  return { root: wrap, focusEl: button, target, ringEl: button };
}

function buildCombobox(target, attrs) {
  const options = [
    { id: "opt-light", label: "浅色规则" },
    { id: "opt-dark", label: "深色规则" },
    { id: "opt-hc", label: "高对比系统优先" },
  ];
  const button = el("button", {
    ...attrs, class: "fo-combobox", type: "button", role: "combobox",
    "aria-expanded": "false", "aria-haspopup": "listbox",
  }, [el("span", { class: "fo-combobox-value" }, ["选择轮廓方案"]), el("span", { class: "fo-combobox-caret", "aria-hidden": "true" }, ["▾"])]);
  const list = el("div", { class: "fo-listbox", role: "listbox", hidden: true });
  const opts = options.map((opt) => el("button", {
    class: "fo-option", type: "button", role: "option", id: opt.id, tabindex: "-1",
  }, [opt.label]));
  list.append(...opts);
  const wrap = el("div", { class: "fo-combobox-wrap" }, [button, list]);
  const setOpen = (open) => {
    button.setAttribute("aria-expanded", String(open));
    list.hidden = !open;
  };
  button.addEventListener("click", () => setOpen(button.getAttribute("aria-expanded") !== "true"));
  button.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault(); setOpen(true); opts[0].focus();
    } else if (event.key === "Escape") { setOpen(false); }
  });
  opts.forEach((opt, i) => opt.addEventListener("click", () => {
    button.querySelector(".fo-combobox-value").textContent = opt.textContent;
    setOpen(false); button.focus();
    button.dispatchEvent(new CustomEvent("fo:combobox-change", { bubbles: true, detail: { value: options[i].id } }));
  }));
  list.addEventListener("keydown", (event) => {
    const current = opts.indexOf(document.activeElement);
    if (event.key === "ArrowDown") { event.preventDefault(); opts[(current + 1) % opts.length].focus(); }
    if (event.key === "ArrowUp") { event.preventDefault(); opts[(current - 1 + opts.length) % opts.length].focus(); }
    if (event.key === "Escape") { setOpen(false); button.focus(); }
  });
  return { root: wrap, focusEl: button, target, ringEl: button };
}
