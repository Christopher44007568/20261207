# 长列表切片调度器

百万行级列表的虚拟化切片调度演示：可见区按视口优先级立即加载，邻近切片在浏览器空闲时填充。快速滚动会中止过期请求，回到顶部直接复用已完成缓存，用户输入始终高于后台预取。Go 后端以单通道 FIFO 调度器为每次切片分配调用序号，并在异常或取消时保留原因与待办坐标。

## 运行

```bash
go run ./cmd/server -addr 127.0.0.1:18053
# 浏览器打开 http://127.0.0.1:18053
```

默认数据为 4 个页面，每页 250,000 行，共 1,000,000 行；切片大小 120 行，行高 46px。页面由 Go 内嵌资源提供，不依赖前端构建步骤或第三方运行时。

## 测试

```bash
go test -race ./...
npm test
node --check web/js/app.js
```

- `internal/catalog`：确定性分页数据、边界裁剪、范围错误原因。
- `internal/slicesched`：FIFO 调用序号、并发快照、取消与失败原因、差异坐标。
- `internal/server`：HTTP 契约、异常状态码、调度差异端点。
- `test/scheduler.test.mjs`：视口优先、空闲填充、快速滚动取消、回顶缓存、输入抢占、切页代际隔离、失败重试。
- `test/idle.test.mjs`：原生 `requestIdleCallback`、`setTimeout` 回退与取消。

## 调度语义

- **视口优先**：可见区和过扫区切片进入紧急队列，通过微任务立即发出请求，不等待空闲回调。
- **空闲填充**：邻近切片只在 `requestIdleCallback` 中启动；环境不支持时兼容层使用 `setTimeout` 并构造带 `timeRemaining()` 的 deadline。
- **快速滚动取消**：视口变化后，不再属于当前可见/过扫/预取窗口的排队任务被清除，在途请求通过 `AbortController` 中止。
- **完成缓存保留**：已经成功返回的切片保存在页面级缓存；取消只影响未完成工作，不删除已渲染内容。
- **回到顶部**：顶部缓存命中时同步产生渲染行；旧深度任务即使尚未结束也不会阻塞回顶。
- **输入优先**：`wheel`、`touch`、键盘、跳转输入等事件递增输入代际，中止后台填充并暂停预取；输入静默后才恢复空闲调度。
- **切页身份更新**：切页递增 epoch，替换完整调度身份，取消旧页任务与空闲句柄；每个新请求 ID 同时携带当前 epoch。旧页迟到响应不能写入当前页。
- **失败恢复**：错误切片保留在差异列表，带 `source` 与 `todoCoordinate`；重试以 `recovery` 来源重新进入紧急队列。

## HTTP API

| 方法与路径 | 作用 |
| --- | --- |
| `GET /healthz` | 健康检查 |
| `GET /api/meta` | 页面、切片大小、行高、过扫高度 |
| `GET /api/records?page=audit&start=0&limit=120&source=viewport&requestId=...` | 按调用先后返回切片记录 |
| `GET /api/scheduler` | 调度器完整快照、调用序号、待办与差异 |
| `GET /api/scheduler/differences` | 单独返回失败/取消差异和待办坐标 |

`/api/records` 成功响应包含 `callOrder`、`requestId`、`source`、`slice`、`recordCount` 和 `records`。FIFO 调度器一次只处理一个切片，序号在请求进入调度器时分配，因此调用记录与执行顺序稳定。

错误响应统一为：

```json
{
  "ok": false,
  "source": "recovery",
  "coordinate": {"page": "orders", "slice": 3, "start": 360, "end": 479},
  "callOrder": 12,
  "error": {"code": "slice_failed", "reason": "具体失败原因"}
}
```

未知页面、越界范围、非法 limit 和调度异常都会返回原因。页面内的“注入一次异常”会给下一个切片请求附加 `injectError=1`，让 Go 调度器真实记录一次失败，便于验证恢复列表与重试路径。

## 目录

```text
cmd/server/               Go 服务入口与内嵌静态资源
internal/catalog/         百万行确定性分页数据源
internal/slicesched/      FIFO 切片调度器、调用记录与差异
internal/server/          HTTP 处理器
web/index.html            页面结构
web/js/idle.js            requestIdleCallback 兼容层
web/js/slice-scheduler.js 无 DOM 依赖的调度核心
web/js/app.js             虚拟列表与界面装配
web/styles.css            响应式界面
test/                     Node 调度与空闲层测试
```
