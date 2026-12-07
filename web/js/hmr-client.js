// hmr-client.js —— 极简的模块重载模拟，不依赖打包工具。
// 每次调用 reload() 都给 controller 模块加新的 cache-busting 查询参数重新导入，
// 触发 tag-input.js 中 __hmrTakeover__ 对页面已有实例的重新接管。
export async function reloadTagInput() {
  // 连同 tag-input.js 一起加 cache-busting 参数，保证浏览器重新执行模块；
  // 模块内部的 customElements.define 有防重复定义保护，registry 挂在 window 上跨重载保留。
  const url = new URL('./tag-input.js', import.meta.url);
  url.searchParams.set('hmr', `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const module = await import(url.href);
  module.__hmrTakeover__();
  return module.CONTROLLER_VERSION;
}

globalThis.reloadTagInput = reloadTagInput;
