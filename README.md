# 触控交互实验室（touchlab）

实现支持**滑动、长按、拖拽**的触控交互，并为每个手势提供完整的**键盘与鼠标等价路径**。
嵌套滚动区域按边界协商手势归属；手势取消后不会误触发点击；页面隐藏时结束手势并释放指针捕获。
前端联调数据由 Go 样例接口提供，失败时渲染明确的错误态而不是空列表。

## 目录结构

```
.
├── main.go                     # HTTP 服务：托管静态资源 + 挂载 /api
├── internal/mockapi/           # Go 样例接口（可注入延迟与失败）
│   ├── types.go                # 可渲染数据与结构化错误类型
│   ├── store.go                # 并发安全的内存数据源
│   ├── handlers.go             # feed / mark / reorder / health
│   └── handlers_test.go        # Go 处理器测试
└── web/
    ├── index.html
    ├── css/styles.css
    ├── js/
    │   ├── gestures/logic.js          # 纯逻辑：状态机、滚动协商、归属校验
    │   ├── gestures/engine.js         # Pointer Events 手势引擎
    │   ├── gestures/nested-scroller.js# 嵌套滚动控制器
    │   ├── api/client.js              # API 客户端与四态视图模型
    │   ├── feed-view.js               # 列表渲染与等价动作绑定
    │   ├── context-menu.js            # 三种输入共用的上下文菜单
    │   ├── logger.js                  # 事件/归属审计日志
    │   └── app.js                     # 装配入口
    └── tests/                         # Node 单元 + jsdom 集成测试
```

## 运行

```bash
# 启动 Go 服务（默认 127.0.0.1:8080）
go run .
# 或指定端口与前端目录
go run . -addr 127.0.0.1:8080 -web web
```

浏览器打开 `http://127.0.0.1:8080/`。

## 测试

```bash
go test ./...                       # Go 接口测试
cd web && npm test                  # 前端纯逻辑 + jsdom 集成测试
# 等价于：node --test 'tests/**/*.test.mjs'
```

## 手势归属与状态机

- 所有手势先进入 `pending`，超过触摸 slop 才判定方向；垂直 → 滚动，水平 → 滑动，长按后移动 → 拖拽。
- 嵌套滚动链按 `内层 → 外层` 协商：内层在移动方向上未到边界时始终持有手势，到达边界后父区域才接管（`logic.js#negotiateScroll`）。
- 取消（`pointercancel`、页面 `visibilitychange=hidden`）统一进入 `cancelled`，释放 `setPointerCapture`，并通过 `suppressNextClick` 拦截随后的兼容 `click`，取消后不会触发点击或其他动作。
- 页面隐藏时手势引擎与嵌套滚动控制器都会结束当前手势并释放捕获；上下文菜单同步关闭。

## 等价输入路径

| 语义动作 | 触摸 | 鼠标 | 键盘 |
| --- | --- | --- | --- |
| 打开 | 轻点 | 单击 | Enter / Space |
| 上下文动作 | 长按 | 右键菜单 | Shift+F10 / Menu 键 |
| 拖拽排序 | 长按后移动 | 按住左键拖动 | Alt+↑ / Alt+↓ |
| 归档 | 横向滑动 | Shift+点击 | Delete |
| 区域滚动 | 触摸滑动 | 滚轮/拖动 | ↑ ↓ PageUp PageDown Home End |

## 迟到结果与归属核对

- 每个手势动作携带创建时的归属（`child`/`parent`）与会话 id。
- 异步结果返回后，`FeedStore.stillCurrent` / `verifyOwnership` 同时核对会话是否仍为最新、回显归属是否等于原归属；任一不满足则丢弃迟到结果，不恢复旧内容。
- 页面“迟到结果演练”按钮会先发起慢请求，再切换归属并重新加载，可观察原 `child` 的迟到响应被拒绝。

## Go 样例接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/feed?latencyMs=&owner=&fail=` | 返回可渲染列表；`fail=timeout|500` 返回结构化错误 |
| `POST /api/items/{id}/mark` | 长按动作，回显 owner |
| `POST /api/items/{id}/reorder?toOrder=` | 拖拽排序并重排兄弟节点 |
| `GET /api/health` | 健康检查 |

失败响应 HTTP 状态码为 4xx/5xx 且包含 `error.code/message`，前端据此进入 `error` 态并展示重试，**不会把失败显示成空列表**；`loading / error / empty / ready` 是四个互不混淆的渲染状态。
