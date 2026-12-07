# 交叉观察阅读预算器（Intersection Reading Budgeter）

基于 `IntersectionObserver` 的阅读内容预算器：按段落与视口的**当前交叠比例**
计算预算用量，在接近上限时提前预警、超限时明确提示；配套 Go 测试接口提供
版本比较与边界样例。

## 运行与测试

```bash
# Go 后端 + 静态界面（默认 :8080）
go run ./cmd/server -addr :8080 -web web

# Go 测试（版本比较 / 预算边界 / 任务存储 / HTTP 接口）
go test ./...

# 前端测试（Node 内置 test runner，无需第三方依赖）
node --test web/test/*.test.js
# 或
npm test
```

打开 `http://localhost:8080/` 即可使用界面。

## 关键设计

- **当前交叠比例计量**：`web/js/budget-engine.js` 只用 `intersectionRatio`
  （裁剪到 0..1）求和，预算判断为纯函数，空集合即从零开始，绝不沿用旧集合。
- **稳定集合才提交**：观察回调先写入 `pending`，在 `settleDelayMs` 内无新批次
  才提升为 `stable` 并提交；快速滚动的中间批次永不入账。
- **epoch 失效机制**：每次（重新）观察都自增 epoch，观察回调、settle 定时器
  都携带创建时的 epoch，过期回调直接丢弃。服务端对不匹配 epoch 的快照返回
  `409`，前端收到后重同步而不是重试旧集合。
- **页面隐藏暂停**：监听 `visibilitychange`，hidden 时断开观察者、清空集合、
  自增 epoch 并暂停计数；恢复后以全新 epoch 重新观察。
- **字体替换重观察**：监听 `document.fonts` 的 `loadingdone`，字体加载导致
  段落高度变化后重建观察者，旧可见集合不参与新预算。
- **临时稿随原任务恢复**：草稿以任务 id 为主键存储（服务端 + localStorage），
  恢复时校验 `taskId`，不匹配会被拒绝。
- **过滤条件更新与只读历史**：更新所选对象/过滤条件会创建新任务，已有操作
  继续运行；任务完成后所有写操作（快照、epoch、草稿）返回 `409`，历史只读。

## Go 测试接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/version?client=&required=` | 语义化版本比较与最低版本校验 |
| GET | `/api/samples` | 版本、预算、过期 epoch 的边界样例 |
| POST | `/api/budget/evaluate` | 按当前稳定集合评估预算状态 |
| POST | `/api/tasks` | 按所选对象/过滤条件创建任务 |
| GET | `/api/tasks` | 历史列表（运行中 + 已完成只读） |
| POST | `/api/tasks/{id}/epoch` | 布局/可见性变化后使旧 epoch 失效 |
| POST | `/api/tasks/{id}/snapshots` | 提交稳定集合（旧 epoch 返回 409） |
| POST | `/api/tasks/{id}/complete` | 完成任务，历史转为只读 |
| PUT/GET/DELETE | `/api/tasks/{id}/draft` | 临时稿保存/随原任务恢复/删除 |

边界样例在 `internal/budget/samples.go` 中定义，被单元测试和 `/api/samples`
接口共同消费，保证测试与接口数据同源。

## 目录结构

```
cmd/server/            HTTP 服务入口
internal/budget/       版本比较、预算评估、边界样例
internal/store/        任务/快照/草稿/历史内存存储
internal/server/       HTTP 路由与处理器（含接口测试）
web/js/                前端引擎、API 客户端、任务管理、界面主控
web/test/              Node 原生测试（假观察者/假时钟/假存储）
```
