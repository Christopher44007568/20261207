# 20261207

有并发上限的浏览器下载队列，配合 Go 语言请求代理完成本地联调。

## 目录结构

- `web/download-queue.js`：下载队列核心（无框架依赖的 ES Module）
- `web/app.js`、`web/index.html`、`web/styles.css`：联调演示页面
- `cmd/proxy`、`internal/proxy`：Go 请求代理，托管页面并在每个响应上标明版本
- `test/queue.test.js`：队列单元测试（Node 内置 test runner）
- `test/integration.test.js`：队列直连 Go 代理的集成测试
- `testdata/`：mock 下载文件

## 快速开始

```bash
# 1. 启动 Go 代理（同时托管 web/ 页面与 mock 数据）
go run ./cmd/proxy -addr 127.0.0.1:19077 -flaky-first-n 2

# 2. 浏览器打开
#    http://127.0.0.1:19077/

# 3. 队列单元测试
node --test test/queue.test.js

# 4. 集成测试（保持代理运行）
PROXY_BASE=http://127.0.0.1:19077 node --test test/integration.test.js

# Go 代理测试
go test ./...
```

## 需求与实现对照

### 并发上限与暂停

- `DownloadQueue` 用 `_active`（运行集合）+ `_waitQueue`（FIFO 等待队列）控制并发，
  `_pump()` 只在 `active.size < concurrency` 且未暂停时派发任务。
- `pause()` 只停止派发新任务，运行中的任务继续，已完成结果保留；`resume()` 恢复派发。

### 取消单项与对象 URL 释放

- `cancel(id)`：等待中任务直接移出等待队列；运行中任务调用 `AbortController.abort()`。
- 成功任务通过 `URL.createObjectURL` 生成对象 URL；取消、关闭都会调用
  `revokeObjectURL` 释放，避免内存泄漏（见 `_revokeObjectUrl` 与 `close()`）。
- `close()` 关闭后清空等待队列、中止全部在途任务、释放全部对象 URL，并拒绝新入队。

### 按任务身份去重的重试

- 任务 ID 由 `method|url|body|identityKey` 经 FNV-1a 哈希得到（`buildTaskId`）。
- 相同身份重复 `enqueue` 返回既有任务（`duplicated: true`），不会发起第二次下载。
- 自动重试走指数退避，重试复用同一任务记录；手动 `retry()` 对进行中任务返回同一
  Promise，重复调用不产生重复下载，并重置尝试计数。

### 失败隔离与完成汇总

- 每个任务独立结算，单个任务失败只标记自身状态，不影响其他独立下载。
- `getSummary()` 汇总总数、成功/失败/取消/运行/等待数量、总尝试次数与下载字节数；
  队列空闲时派发 `queue-drained` 事件并携带汇总。

### 来源移除后仍可定位输入来源与版本

- 入队时对来源做不可变快照（`source: {id,label,version,url}`）存进任务。
- 页面“移除来源”只删除界面引用（`app.js` 的 `removeSource` 保留快照），
  任务失败时错误对象仍带 `sourceId`/`sourceVersion`，界面显示“来源已移除（快照定位）”。

### Go 代理与响应版本

- 代理在每个响应写入 `X-Proxy-Version`（版本常量 `proxy.Version`）与
  `X-Response-Version`（版本 + 单次请求 ID），队列读取后记录在 `task.version`，供页面比较。
- 失败注入：`?fail=500|404|429|503` 强制失败；`?flaky=key` 同一身份前 N 次返回 500，
  之后成功，用于验证重试；`?delay=400ms` 附加延迟以便观察并发。
- `/proxy?url=...` 支持转发到可选上游并透传响应头，转发响应仍保留代理版本戳。
