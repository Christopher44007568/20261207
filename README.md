# 自定义元素生命周期清理器

原生 Web Components 样例：反复挂载、移动、收养与断开 `<lifecycle-widget>`，
演示 connected / disconnected / adopted 状态下监听器、定时器与观察器
按实例归属清理。所有生命周期阶段写入 `performance.mark/measure`，
可在 DevTools Performance 面板检查。

## 运行

```sh
go run ./cmd/server -addr 127.0.0.1:8080 -web web
```

打开 `http://127.0.0.1:8080`：

- 页签切换 / “快速切页 ×30”：旧实例断开后释放全部资源，不能更新新 DOM
- “同文档移动元素”：同步断开+重连，资源保留，一次性初始化不重复执行
- “收养到 iframe 文档”：`adoptedCallback` 释放旧文档资源并按新文档重建
- “重放一次超时调用”：Go 服务对最近登记的超时**只重放一次**（SSE 推送），
  归属校验拦截已断开实例；服务不持有、也不改变页面选择
- “泄漏检查”：诊断表按实例定位未释放的监听器 / 定时器 / 观察器

## 测试

```sh
go test ./...                          # 服务端：重放恰好一次、不携带页面选择
node web/test/lifecycle-widget.test.mjs # 元素：连接/移动/断开/收养/重放/泄漏
```

## 结构

- `cmd/server/main.go` — 本地服务入口（静态托管 + API 挂载）
- `server/replay.go` — 超时登记、恰好一次重放、SSE 广播（无页面选择状态）
- `web/lifecycle-widget.js` — 自定义元素：AbortController 监听器、
  追踪式定时器、观察器、代际（generation）过期守卫
- `web/diagnostics.js` — 资源获取/释放登记、泄漏定位、Performance 标记
- `web/app.js` — SPA 页签、快速切页、移动/收养演示、重放调度
