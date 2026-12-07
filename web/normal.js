// Normal consumer page: applies ONLY the published theme fetched from Go.
// It never loads the editor bundle and never sees the editor draft.
import { api } from "./js/api.js";
import { el } from "./js/dom.js";
import { outlineVars } from "./js/theme-model.js";

function buildPage(theme) {
  const main = document.querySelector('[data-testid="normal-page"]');
  main.innerHTML = "";
  const modeId = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  const spec = theme.outlines[modeId] || theme.outlines.light;
  Object.entries(outlineVars(spec)).forEach(([key, value]) => main.style.setProperty(key, value));
  main.dataset.themeVersion = String(theme.version);
  main.dataset.mode = modeId;

  const skip = el("a", { class: "skip-link", href: "#main-content", text: "跳到主要内容" });
  const header = el("header", { class: "site-header" }, [
    el("a", { class: "site-logo", href: "/normal", "data-normal-target": "normal-logo", text: "轮廓示例站" }),
    el("nav", { class: "site-nav", "aria-label": "主导航" }, [
      navLink("/normal", "首页", "normal-nav-home"),
      navLink("/normal#features", "功能", "normal-nav-features"),
      navLink("/", "主题编辑器", "normal-nav-editor"),
      el("a", { class: "fo-normal-link", href: "https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html", target: "_blank", rel: "noopener", "data-normal-target": "normal-nav-wcag", text: "WCAG 焦点外观 ↗" }),
    ]),
  ]);

  const hero = el("section", { class: "hero", id: "main-content" }, [
    el("p", { class: "eyebrow", text: "普通页面 · 仅应用已发布主题" }),
    el("h1", { text: "这是一个真实的普通产品页面" }),
    el("p", { class: "hero-copy", text: "本页面不加载焦点轮廓编辑器，也不会应用编辑器里未发布的草稿轮廓。键盘 Tab 遍历时，焦点环来自服务端保存的已发布主题。" }),
    el("div", { class: "hero-actions" }, [
      el("button", { class: "fo-normal-btn fo-normal-btn--primary", type: "button", "data-normal-target": "normal-primary", "data-testid": "normal-primary", text: "立即开始" }),
      el("button", { class: "fo-normal-btn fo-normal-btn--secondary", type: "button", "data-normal-target": "normal-secondary", "data-testid": "normal-secondary", text: "查看文档" }),
    ]),
    el("p", { class: "normal-version-line" }, [
      document.createTextNode("当前已发布主题："),
      el("code", { "data-testid": "normal-theme-version", text: `v${theme.version}` }),
      document.createTextNode(` · 环境 ${modeId}`),
    ]),
  ]);

  const features = el("section", { class: "features", id: "features" }, [
    featureCard("真实按钮", "原生 button 承载主/次操作，焦点环使用已发布的颜色、宽度、样式与偏移。", "normal-feature-buttons"),
    featureCard("真实链接", "站内与外链均为原生 a[href]，外链在新标签打开。", "normal-feature-links"),
    featureCard("复合控件", "开关与分段选择等自定义控件同样保留清晰的焦点轮廓。", "normal-feature-composites"),
  ]);

  const switchRow = el("label", { class: "normal-switch-row" }, [
    el("input", { type: "checkbox", "data-normal-target": "normal-switch", checked: "checked" }),
    el("span", { text: "启用焦点轮廓增强（普通页面始终使用已发布规则）" }),
  ]);

  const footer = el("footer", { class: "site-footer" }, [
    el("p", { text: "焦点轮廓主题编辑器 · Go mock server 提供主题与焦点轮 API · 本页为普通消费页面" }),
    switchRow,
  ]);

  main.append(skip, header, hero, features, footer);
  document.title = `普通页面 · 已发布主题 v${theme.version}`;
  console.info("[normal] published theme applied", theme.version, modeId);
}

function navLink(href, text, targetId) {
  return el("a", { class: "fo-normal-link", href, "data-normal-target": targetId, "data-testid": targetId, text });
}

function featureCard(title, body, targetId) {
  return el("article", { class: "feature-card", "data-normal-target": targetId }, [
    el("h2", { text: title }),
    el("p", { text: body }),
    el("a", { class: "fo-normal-link", href: "/", text: "回到编辑器调整轮廓 →" }),
  ]);
}

api.getTheme()
  .then((res) => buildPage(res.theme))
  .catch((err) => {
    const main = document.querySelector('[data-testid="normal-page"]');
    main.appendChild(el("p", { class: "normal-error", role: "alert", text: `无法加载已发布主题：${err.message}（请确认 Go 服务正在运行）` }));
  });
