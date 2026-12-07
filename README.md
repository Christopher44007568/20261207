# DOM 变化审计器

基于 `MutationObserver` 的局部 DOM 变化审计工具，配套一个始终返回失败响应的本地 Go HTTP 服务。
审计页面为纯静态页面，可通过 Go 服务访问，也可以直接用 `file://` 双击离线运行。

## 目录结构

```
.
├── server.go            # Go 本地服务：静态托管 + 失败校验接口
├── server_test.go       # Go 服务测试
├── web/
│   ├── index.html       # 审计页面
│   ├── styles.css
│   ├── auditor.js       # 核心审计库（无框架，可 file:// 运行）
│   └── app.js           # 页面交互
└── tests/
    ├── fake-dom.js      # 零依赖 fake DOM / MutationObserver
    ├── auditor.test.js  # Node 逻辑测试（node:test）
    └── e2e-cdp.js       # 真实 Chrome DevTools Protocol 端到端测试
```

## 启动

```bash
go run . -addr 127.0.0.1:8080 -web web
# 打开 http://127.0.0.1:8080/
```

离线使用：直接在浏览器打开 `web/index.html`。此时校验接口不可达，步骤会以
`service_unreachable` 记为失败，审计与回放功能不受影响。

## 审计语义

- 记录三类变化：`added` / `attribute` / `removed`，每条包含递增 `seq`（最终顺序）、
  节点身份（`data-audit-node-id` + WeakMap）、属性前后快照、DOM 路径与来源标签。
- 来源通过 `auditor.withSource(label, fn)` 标注；DOM 方法钩子在同步操作瞬间写入来源环，
  即使 `MutationObserver` 微任务批量投递，也能按节点/属性键逐 mutation 对齐。
- 暂停：观察器不断开，变化继续入缓冲并标记 `paused`，UI 不高频刷新；恢复后一次性合并渲染，
  缓冲记录按原 `seq` 保留最终顺序。
- 回放：`replayType('added' | 'attribute' | 'removed')` 只重放一类变化；回放期间的 DOM
  修改处于自身守卫内，不会再次产生审计记录。
- 清理：`destroy()` 断开观察器、恢复被包装的原型方法、清空记录与校验运行，三者一起结束。
- 校验运行：调整筛选或替换审计对象会封存当前运行并新建独立运行；通过与失败记录分栏，
  永不合并；重试只执行 `pending` 步骤，已通过/已失败步骤保持冻结。

## Go 失败服务

- `POST /api/audit/verify` 始终返回 `500` 与 `audit_verify_failed` 失败信封。
- `GET /api/health` 返回服务健康状态。
- 其它路径回退到静态单页应用。

## 测试

```bash
go test ./...
node --test tests/*.test.js
```

真实浏览器端到端（需要 Chrome/headless shell 开启远程调试）：

```bash
chrome-headless-shell --remote-debugging-port=18090 about:blank &
go run . -addr 127.0.0.1:18080 &
node tests/e2e-cdp.js "" http://127.0.0.1:18080/
```
