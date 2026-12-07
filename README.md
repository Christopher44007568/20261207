# 动态区域焦点接力（Dynamic Region Focus Relay）

多个动态区域更新后，把焦点自动接力到最相关的新控件，并通过 aria-live
向屏幕阅读器说明变化原因。仓库包含两个语言实现、共享同一份决策规则：

- `internal/simulator` + `cmd/simulator`：Go 编写的**确定性数据模拟器**，
  为动态区环节生成可稳定重放、可在本地重试的测试场景。
- `focusrelay/src`：JavaScript 焦点接力库（纯决策引擎 + DOM 适配器），
  直接重放 Go 生成的场景并逐条比对裁决结果。

## 需求到实现的对应关系

| 需求 | 实现位置 |
| --- | --- |
| 保存、筛选、翻页后焦点落到最相关新控件 | `oracle.go` / `relay.js` 的业务优先级裁决 |
| 目标控件被移除时不跳到页面顶部 | 移除类操作先走 `nearestSameKind`，再退到区域容器 |
| 原控件被移除时进入最近同类区域 | `nearestSameKind` 按展示顺序计算最近距离 |
| 屏幕阅读器说明变化原因 | `announcer.js`（aria-live `role=status`），中文播报 |
| 保存/筛选失败回到触发操作 | `return_trigger` 裁决，assertive 播报 |
| 多区域同时更新只有一个最终焦点 | `focus-relay.js` 批量队列 + `flushBatch` 单次落焦 |
| 动态区环节可稳定重放、本地重试 | Go 固定种子 + SHA-256 校验和，`retry`/`replay` |
| 失败后筛选只调整展示范围 | `FilterSteps` 只返回视图区间，不修改场景与校验和 |
| 快速切换目标使用独立运行身份 | `beginRun` 生成新 runId，旧 runId 更新按 stale 丢弃 |

## 决策顺序（Go 与 JS 完全一致）

1. **过期更新（stale）**：runId 不属于当前运行 → 不移动焦点、不播报。
2. **失败回退**：`save_failed` / `filter_failed` → 焦点返回触发控件并说明失败原因。
3. **原控件存活**：仍可聚焦且所在区域本轮更新 → 保留原焦点。
4. **移除接力**：`remove_control` / `remove_region` → 进入最近的同类存活区域。
5. **业务优先级**：在本轮更新的存活区域中选 `priority` 最小（再按 `order`）。
6. **区域兜底**：区域内只剩容器 → 聚焦容器，永远不跳到 `body`/页面顶部。

每个非 stale 步骤都恰好产生一个最终焦点（`finalFocusCount=1`）和一条播报。

## 运行方式

```bash
# Go：生成确定性场景（固定种子，输出含 SHA-256 校验和）
go run ./cmd/simulator generate -seed 20261207 -out testdata/scenarios

# Go：本地重试 N 次，校验和必须始终一致
go run ./cmd/simulator retry -seed 20261207 -attempts 5

# Go：重放已保存的场景并比对校验和
go run ./cmd/simulator replay -file testdata/scenarios/focus-relay-20261207.json

# Go：只调整展示范围（不修改场景，校验和保持不变）
go run ./cmd/simulator filter -file testdata/scenarios/focus-relay-20261207.json \
  -ops filter,filter_failed,remove_region

# Go 单元测试
go test ./...

# JS：重放 Go 场景并校验跨语言裁决一致（node:test，零依赖）
cd focusrelay && npm test
```

浏览器演示：在 `focusrelay/demo/index.html` 所在目录启动静态服务器后打开，
例如 `python3 -m http.server`，点击工具栏即可观察焦点接力与 aria-live 播报。

## 目录结构

```
cmd/simulator/            Go CLI：generate / replay / retry / filter
internal/simulator/       类型、确定性生成器、裁决 oracle、校验和、展示筛选
testdata/scenarios/       生成的可重放场景与 manifest
focusrelay/src/           relay.js 纯引擎、tree.js 规则、announcer、DOM 适配器
focusrelay/test/          node:test：跨语言一致性、运行隔离、批量仲裁、DOM
focusrelay/demo/          浏览器演示页面
```
