# Resize Observer 布局守卫（Layout Guard）

基于 `ResizeObserver` 的多容器布局守卫，配合 Go 编写的 mock API。高频容器尺寸变化会被合并到动画帧，
布局重算期间保持滚动锚点、键盘焦点和已选项目；极端尺寸进入紧凑布局并隐藏次要面板，退出后恢复完整布局；
互相矛盾的布局输入会显式报错而不是被静默合并。

## 目录结构

```
.
├── main.go                       # 服务入口，go:embed 托管前端静态资源
├── internal/mockapi/
│   ├── server.go                 # mock API：成功/空结果/失败/flaky/slow 等场景
│   └── server_test.go            # Go 单元测试
├── web/static/
│   ├── index.html                # 三个可拖拽容器的演示页面
│   ├── styles.css
│   └── js/
│       ├── layout-guard.js       # 核心：ResizeObserver + rAF 合并、状态保持、冲突检测
│       ├── layout-coordinator.js # 多容器共享帧时钟，批量测量
│       ├── api-client.js         # 可中止/超时/重试的 mock API 客户端
│       └── app.js                # 演示装配与渲染
└── web/static/tests/             # 零依赖 Node 测试（假 DOM / 假 ResizeObserver）
```

## 运行

```bash
go run .
# 默认监听 :8080，可用 ADDR=:18080 覆盖
```

打开 `http://127.0.0.1:8080/`，拖动卡片右下角调整尺寸；顶部可切换 mock 场景、注入矛盾输入、
触发外部变更后的完整重算。

## Mock API 场景

`GET /api/items?scenario=<场景>`（也支持请求头 `X-Mock-Scenario`）：

| 场景 | 行为 |
| --- | --- |
| `success` / 缺省 | 返回示例数据，支持 `limit` |
| `empty` | 200 且显式返回 `"items":[]`，前端进入空结果状态 |
| `error` | 500 结构化错误，前端映射为错误状态 |
| `bad-request` / `unauthorized` | 400 / 401，不触发重试 |
| `flaky` | 奇偶交替返回 200 与 503（带 `Retry-After`），用于验证重试 |
| `slow` | 延迟响应（`delayMs`，上限 5s），用于验证超时与请求取代 |

失败响应统一为 `{"ok":false,"error":{"code","message"}}`；空结果是合法响应而非错误。

## 测试

```bash
go test ./...                       # mock API 测试
npm test                            # 布局守卫与 API 客户端的 Node 单元测试（17 个）
go vet ./...                        # 静态检查
```

## 需求与实现映射

- 尺寸观测使用 `ResizeObserver`，回调只记录最新尺寸，由 `requestAnimationFrame` 每帧合并一次测量，
  连续快速拖动窗口不会触发无穷重排。
- 相同布局签名（宽×高×模式）的重复投递走 no-op 通道，不触碰 DOM；连续 no-op 超阈值会触发
  `LayoutLoopError` 熔断，新尺寸到来后自动解锁。
- 每帧重算前捕获滚动锚点（距视口中心最近的 `[data-anchor-id]`）、活动焦点和 `aria-selected` 选项，
  重算后恢复，保证拖动期间滚动位置、焦点和选择不跳变。
- 宽或高低于容器阈值（`data-min-width` / `data-min-height`）进入紧凑模式，次要面板加
  `hidden` + `inert` + `aria-hidden`；焦点在面板隐藏前移出，并由捕获阶段 `focusin` 兜底，
  键盘焦点无法落到隐藏面板。退出极端尺寸后经 `invalidate()` 重新计算完整布局。
- `destroy()` 断开观察器、取消待执行帧并清空监听；之后到达的迟到回调与帧不再产生任何状态变化，
  销毁后再请求布局会抛出 `LayoutConflictError`。
- 矛盾输入不静默合并：同一帧内同来源但模式/尺寸互斥的显式请求立即抛 `LayoutConflictError`；
  显式请求尺寸与实测容器尺寸冲突时在帧执行阶段抛错并发出 `conflict` 事件。
- 外部代码修改容器 DOM 时调用 `notifyMutation()`，守卫不会用过期签名吞掉变更，而是标记
  `externalMutation` 并重新计算。
- API 客户端以 key 管理在途请求，新请求取代并中止旧请求，过期响应无法再写入 DOM；超时、中止、
  HTTP 错误分别归类，5xx/超时/网络错误按指数退避重试，4xx 与已中止请求不重试。
