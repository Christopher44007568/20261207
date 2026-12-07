# 版本化组件事件契约自环台

一个零前端依赖、Go 标准库后端的本地全栈样例，用于演示嵌套组件之间的版本化、可取消、带来源信息的自定义事件体系。旧组件发送不兼容事件时会被总线隔离并提示，不会阻断其他事件；修复版本后只重建相关来源绑定，中继转发带共享去重账本；组件自环节通过 Go 接口模拟器获取可消费样例并做前后端哈希对账；检查点回滚会恢复契约版本，但保留检查点之后更新或新增的数据。

## 快速运行

```sh
npm run serve
# 或
go run ./cmd/eventcontract-server -addr 127.0.0.1:18025 -web web
```

打开 <http://127.0.0.1:18025>。默认端口为 `18025`，可用 `-addr 127.0.0.1:<端口>` 或 `EVENT_CONTRACT_ADDR` 覆盖；静态目录可用 `-web web` 或 `EVENT_CONTRACT_WEB` 覆盖。

页面中的推荐路径：

1. 点击“一键演示完整修复链路”，观察合法 v2 事件、旧版 v1 隔离、OperationBar 合法事件、LegacyCatalog 定向重绑和修复后转发。
2. 在“组件自环节 · Go 样例对账”中依次运行标准样例、占位数据、缺依赖场景。
3. 在“并发修改与检查点回滚”中点击“一键并发 + 回滚”，查看 `demo-preserve` 等比检查点更新的数据被保留。

## 测试

```sh
npm test          # Node 内置 test runner：17 项事件/契约/自环节/检查点测试
npm run test:go   # Go race 测试：样例契约、HTTP、并发存储与回滚
npm run test:live # 自动构建并启动 Go 服务，执行真实 HTTP + Node 哈希对账
npm run check:js  # 对全部浏览器 ES Module 做语法检查
npm run test:all  # 依次运行前端单测、Go race 测试和 live 集成测试
```

无需 `npm install`：前端只使用浏览器原生 ES Module 和 Node 内置测试能力；Go 服务只使用标准库。

## 目录结构

```text
cmd/eventcontract-server/main.go     # Go HTTP 服务入口、flag、优雅关停
internal/contractapi/types.go      # 样例、依赖、检查点、回滚 JSON 契约
internal/contractapi/sample.go      # 确定性页面样例与规范化 SHA-256 对账
internal/contractapi/store.go       # 互斥锁保护的状态、检查点、乐观并发修改
internal/contractapi/rollback.go    # 检查点回滚与“保留更新数据”合并
internal/contractapi/server.go     # 路由、JSON 错误、静态托管、访问日志
web/index.html                      # 演示控制台结构
web/styles.css                      # 响应式控制台样式
web/js/core/event-contract.js       # ContractEvent、版本/载荷契约注册表
web/js/core/event-bus.js            # 嵌套作用域、冒泡、隔离台账、监听器异常隔离
web/js/core/bindings.js             # 可定向重绑注册表、来源过滤中继、转发去重
web/js/core/self-loop.js            # 自环节运行器、依赖缺口、占位数据拒绝、对账
web/js/core/checkpoint-store.js     # 前端镜像检查点合并语义与 CAS
web/js/core/api-client.js           # 带超时和结构化错误的 Fetch 客户端
web/js/components/                  # 事件实验室、自环节面板、检查点面板和视图
web/test/                           # Node 确定性测试与真实 Go 服务 live 测试
```

## 事件契约语义

每个事件都是 `ContractEvent` 信封，核心字段包括：

- `id` / `correlationId`：事件唯一标识与链路关联；中继转发默认保留原事件 ID，并在 `forwardedFrom` 记录原事件、类型、版本和 `relayKey`。
- `type` / `version`：事件类型和该类型的契约版本。当前 `catalog:selection` 与 `workspace:selection`、`workspace:operation` 均为 v2；注册表只放行明确支持的版本和必需载荷。
- `source`：`componentId`、`componentName`、`instanceId`、`scopeId`、`layer` 和嵌套路径，说明事件由哪个组件实例、在哪条组件树路径发出。
- `cancelable` 与 `cancel(reason)` / `preventDefault()` / `stopPropagation()` / `stopImmediatePropagation()`：取消只标记默认动作被取消，不强行吞掉后续监听器；操作执行器检查 `event.canceled` 后跳过真实动作。

总线按目标作用域到祖先作用域投递，即子组件 target 阶段后进入父容器 bubble 阶段。每个监听器单独 try/catch，一个监听器抛错会写入诊断和 `handlerErrors`，但同一事件的其他监听器和后续事件继续处理。

## 旧事件隔离与修复重绑

不兼容事件在进入普通监听前由 `ContractRegistry.validate` 判定为以下类别之一：

- `INCOMPATIBLE_VERSION`：例如旧 `legacy-catalog` 发送 `catalog:selection v1`，而契约只支持 v2。
- `INVALID_PAYLOAD`：版本正确但缺少 `selectionId`、`catalogId`、`items[].id/label` 等字段。
- `UNKNOWN_EVENT_TYPE` / `INVALID_VERSION` / `INVALID_ENVELOPE`：未登记类型、非法版本或无法构造信封。

隔离记录进入 `QuarantineLedger` 和页面隔离区，包含事件快照、来源、错误码、原因、支持版本和修复提示；同时发出 `contract:diagnostic` 系统事件。隔离不会中断总线，后续合法 v2 事件仍正常传播。

修复时调用 `BindingRegistry.rebindSource('legacy-catalog')`：只销毁并重建 `sourceId` 匹配的版本过滤监听和中继绑定；`catalog-picker`、`operation-bar` 等其他来源的 `generation` 不变。每个中继还使用共享 `ForwardDedupe`，键为 `relayKey + eventId`；即使旧监听未及时移除、同一事件被重复调用或重绑后重放，同一中继也只转发一次。来源过滤进一步保证 `legacy-catalog` 的中继不会消费 `catalog-picker` 的事件。

## 组件自环节与依赖缺口

`SelfLoopRunner` 按“解析契约 → 请求 Go 样例 → 校验依赖 → 校验载荷 → 检查占位标记 → 计算 SHA-256 → 生成报告”执行。依赖缺口统一放在报告的 `dependencyGaps` 中，与事件流、隔离记录分开显示，代码包括：

- `CONTRACT_MISSING`：事件契约未注册。
- `API_UNAVAILABLE` / `INVALID_RESPONSE`：Go 模拟器不可用或响应不是对象。
- `DEPENDENCY_MISSING` / `DEPENDENCY_UNAVAILABLE`：依赖清单中的 HTTP/事件契约依赖不可用。
- `PLACEHOLDER_DATA_NOT_FINAL`：`placeholder=true`、`dataStatus=placeholder`、`provenance=placeholder` 或 `PLACEHOLDER-*` 数据。
- `CONTRACT_PAYLOAD_INVALID` / `COUNT_MISMATCH` / `CHECKSUM_MISMATCH`。

只要存在 blocker 缺口，报告状态就是 `gaps` 或 `blocked`，`finalAnswer` 为 `null`，`acceptedItems` 为空；页面不会把占位数据渲染成最终业务数据，只在原始 JSON 和缺口说明中保留排查证据。标准 Go 样例返回 3 条页面可直接消费的目录项，Go 与前端使用同一规范化规则：按 `id|label|category|quantity|selectable` 生成行、按行排序后计算 SHA-256。

## 并发修改与检查点回滚

Go 服务和前端 `CheckpointStore` 使用相同合并策略：

1. 创建检查点时深拷贝当前契约和记录，记录 `revision`、时间和记录版本。
2. 并发修改通过互斥锁/串行队列提交，并支持 `expectedRevision` 与 `expectedRecordVersion` 乐观冲突，冲突返回 `409 VERSION_CONFLICT` 且不改变状态。
3. 回滚到检查点时恢复检查点中的 `contract`（例如实验性 v3 回到 v2）。
4. 对每条数据记录按记录版本和更新时间比较：检查点之后新增的记录保留；同一记录在检查点之后有更高版本或更晚更新时间时保留新值；否则恢复检查点副本；检查点中存在但回滚前被删除的记录会恢复。
5. 回滚本身追加历史并递增状态 revision，响应中的 `preserved` 逐项列出 `newer_than_checkpoint` 或 `created_after_checkpoint`。

Go 测试用 12 个并发 HTTP 写请求和 `-race` 验证串行提交；存储测试额外验证同一记录在检查点后更新为 v2 时，回滚后仍保留新值。

## HTTP 接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /healthz` | 服务健康检查和时间戳 |
| `GET /api/contract/self-loop/sample?componentId=catalog-picker&version=2&scenario=standard` | 页面可消费样例、依赖清单和对账哈希；`scenario` 支持 `placeholder`、`missing-dependency`、`invalid-payload` |
| `GET /api/self-loop/state` | 当前契约、记录、检查点数量和最近历史 |
| `GET /api/self-loop/checkpoints` | 列出检查点 |
| `POST /api/self-loop/checkpoints` | 创建检查点，请求体可带 `label`、`id` |
| `POST /api/self-loop/modify` | 修改 `contract` 或 `record`，支持乐观版本 |
| `POST /api/self-loop/checkpoints/{id}/rollback` | 回滚契约并合并保留较新数据 |
| `GET /` 与静态资源 | 托管 `web/` 演示页面 |

## 验收对照

- 版本、取消、来源：`web/js/core/event-contract.js`、`web/test/event-contract.test.mjs`、页面事件表。
- 旧事件隔离且不阻断：`web/js/core/event-bus.js`、`web/test/event-bus.test.mjs`。
- 定向重绑与重复转发一次：`web/js/core/bindings.js`、`web/test/relay-rebind.test.mjs`、真实 Chromium 冒烟。
- 依赖缺口单列与占位非最终答案：`web/js/core/self-loop.js`、`web/test/self-loop.test.mjs`。
- Go 样例与前后端对账：`internal/contractapi/sample.go`、`internal/contractapi/server_test.go`、`web/test/live-api.test.mjs`。
- 并发修改和回滚保留新数据：`internal/contractapi/store.go`、`internal/contractapi/rollback.go`、`internal/contractapi/store_test.go`、`web/test/checkpoint-store.test.mjs`。
