# 渲染帧预算分析器（Frame Budget Analyzer）

把拖拽、滚动和弹层动画的每一帧拆分为 `input / script / style / layout / paint / composite`
六个渲染阶段，按 16.7ms 帧预算标记超预算场景，并严格处理采样生命周期。

## 运行

```bash
go run ./cmd/server -addr 127.0.0.1:19092
# 浏览器打开 http://127.0.0.1:19092
```

## 测试

```bash
go test ./...                 # Go 模拟器单元/并发/HTTP 测试（含 -race 可跑）
node --test test/analyzer.test.js                 # 前端分析器逻辑测试（假 fetch + 假定时器）
node --test test/analyzer.test.js test/integration.test.js  # 需先启动 Go 服务，集成测试不可达时自动 skip
```

## 关键行为约定

- **暂停即冻结**：`pause()` 递增 generation、清轮询并 abort 在途请求，旧采样不再增长，迟到响应被丢弃。
- **切换页面**：`switchPage()` 先结束上一页会话（DELETE）、中止监听与在途请求，再创建全新会话，上一页数据不带入。
- **缺失样本**：阶段 `cost` 为 `null` 表示未采到，统计时跳过，均值为 `null` 而不是按 0ms 处理。
- **失败不伪装**：采样/会话接口失败时进入 `error` 状态并保留原因，绝不写入伪造的完整帧；`/api/flush/{id}` 固定返回 409 验证收尾错误路径。
- **收尾清理**：`destroy()`/`pagehide` 释放临时句柄、清空监听器与定时器，并结束后端会话。

## 目录

- `cmd/server`：HTTP 服务入口
- `internal/simulator`：并发安全的帧数据模拟器与 API
- `static`：前端界面（`analyzer.js` 为无 DOM 依赖的可测核心）
- `test`：Node 单元测试与端到端集成测试
