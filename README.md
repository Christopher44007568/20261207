# 本地数据库读写仲裁面板（Local DB Arbitration Panel）

一个可直接运行的本地多标签页读写仲裁面板：浏览器端以 **IndexedDB 为存储层**，
按 **任务优先级 + 锁版本** 仲裁多个标签页的读写请求；高优先级保存不会被低优先级
草稿无限阻塞，高优先级也不会永久饿死草稿；锁版本冲突时**完整保留双方记录与最后
写入时间**，只有用户选择合并后才提交；重试复用同一 `requestId` 与幂等账本，
绝不重复写入；快速切换目标时旧响应转为只读记录，最终确认优先于后到响应；
页面关闭释放队列身份；配套的 **Go 本地服务** 按请求版本返回结构化载荷，
每个操作可独立取消。

## 快速运行

```sh
# 1. 启动 Go 本地服务（同时托管 web/ 静态面板）
go run ./cmd/arbserver -addr 127.0.0.1:18047 -web ./web

# 2. 浏览器打开
#    http://127.0.0.1:18047
```

默认端口 `18047`，被占用时用 `-addr 127.0.0.1:<空闲端口>` 覆盖（也支持
`ARB_ADDR` / `ARB_WEB` 环境变量）。面板所有请求都走同源 `/api/...`，无需 CORS。

打开后点击右上角 **「▶ 一键演示」**，会自动走通：失败重试 → 草稿老化公平 →
快速切换目标 → 高低优先级竞速冲突 → 自动合并提交。左侧还有 5 个独立脚本按钮、
故障注入控制台，以及「新开标签页」用于真实多标签协同验证。

## 测试

```sh
go test -race -count=1 ./...      # Go 服务契约/取消/幂等/故障/身份（httptest）
node --test web/test/engine.test.mjs web/test/race.test.mjs   # 仲裁引擎 13 项确定性测试
node scripts/e2e.mjs              # 可选：puppeteer-core + 本机 Chrome 的真实浏览器 E2E（13 项）
```

`npm run test:js` / `npm run test:go` / `npm run e2e` 为等价脚本。
E2E 会自行 `go build` 并在 `127.0.0.1:18077` 启动测试服务，使用
`~/.cache/ms-playwright/chromium-1255` 的 Chrome（可用 `CHROME_BIN` 覆盖，
`E2E_BASE` 可指向已运行的服务）。验证产物（截图 + `results.json`）写入
`artifacts/e2e/`。

## 目录结构

```text
cmd/arbserver/main.go            # Go 入口：flag、优雅关停
internal/arbapi/
  model.go                       # 结构化信封/请求/操作/记录/故障/身份类型
  service.go                     # 版本化操作服务：独立 context 取消、幂等重放、故障注入、身份
  server.go                      # HTTP 路由、JSON 契约、日志/CORS、静态托管
  server_test.go                 # 全量 HTTP 行为测试（含取消独立性）
web/
  index.html                     # 面板骨架（7 个标签页 + 侧边控制台）
  styles.css                     # 控制台样式（含 1100px 响应式）
  js/
    store.js                     # StoragePort：IDBStore（生产）+ MemoryStore（测试）
    bus.js                       # 事件总线：BroadcastChannel 跨标签 + 本地分发
    locks.js                     # LockManager：IndexedDB 租约 + Web Locks 伴生互斥
    engine.js                    # Arbiter：优先级/老化调度、锁版本仲裁、冲突、重试、代次守卫
    transport.js                 # GoTransport（fetch 客户端）+ FakeTransport（测试）
    demo.js                      # 演示脚本（竞速/老化/切换/重试/多标签）
    app.js                       # UI 渲染、事件、轮询、toast/模态、卸载释放
    util.js                      # 时间/转义/退避等工具
  test/
    engine.test.mjs              # 调度顺序、老化、有界阻塞、冲突合并、幂等重试、取消
    race.test.mjs                # 切换代次、确认优先、身份释放/接管、失效回收
scripts/e2e.mjs                  # 真实 Chrome 端到端验证
```

## 架构与仲裁语义

### 两层职责

- **IndexedDB（权威存储与仲裁层）**：库名 `local-arb-panel`，对象仓
  `meta / docs / versions / requests / locks / identities / conflicts /
  ledger / readonly / journal`。文档 `docs[target].rev` 即**锁版本**，
  `versions` 保存每个不可变版本快照，`ledger` 以 `requestId` 为键做幂等。
- **Go 本地服务（版本化读写操作层）**：`internal/arbapi` 用标准库实现，
  维护种子目标的版本镜像、操作生命周期、故障配置与标签身份；每个操作有独立
  `context.Context` 与 op id，`POST /api/ops/{id}/cancel` 只取消该操作。
  浏览器引擎在目标锁临界区内调用它执行读写并取得结构化回执，随后在一个
  IndexedDB 事务内提交文档/版本/账本/请求状态。

### 优先级与公平（不无限阻塞、不永久饿死）

- 同一目标每 250ms 调度一轮；按仲裁分排序：高优先级基础分 `0`、低优先级 `1`，
  分数更低者先执行；低优先级每等待 `agingStepMs`（默认 4s）提升一个台阶，
  等待超过 `starveMs`（默认 10s）进入饥饿天花板（直接置顶）。
- 锁只在**实际提交临界区**持有；用户合并思考、退避等待都不持锁。高优先级
  到达时若某个低优先级提交正在进行，最多等待这一次**有界**临界区（故障慢响应
  也可被取消/有上限），随后即获仲裁，不会被草稿无限阻塞。
- 不同目标可并行；跨标签通过 IndexedDB 租约 CAS + Web Locks 双重互斥，
  请求认领（claim）在事务内完成，避免同一请求被多个标签执行。

### 锁版本冲突与双版本保留

提交前在锁内重读 `docs.rev`：若请求基线 `baseRev !== currentRev`（典型场景：
排队期间另一标签已写入），引擎**不覆盖**当前文档，而是写入 `conflicts`：
`local`（我方内容、requestId、标签、优先级、requestVersion、最后写入时间）与
`remote`（当前 rev、内容、写入标签、最后写入时间）完整保留，原请求置
 `conflict`。冲突面板提供「采用我方 / 采用对方 / 编辑合并结果后提交」；
用户选择后才生成高优先级合并请求（`merge:<conflictId>` 幂等键，基于最新 rev），
提交成功后冲突置 `resolved`、原请求闭环，并记录 `resolution.rev`。

### 失败重试与幂等

- Go 服务可按目标注入 `none / retryable（前 N 次失败）/ always_fail / slow`
  （种子 `notes/meeting` 默认前 2 次可重试失败）。可重试错误按指数退避
  （300ms 起、倍率 1.8、上限 2.5s）+ 抖动自动重试，默认最多 5 次；也可手动
  立即重试。
- 每次重试复用同一 `requestId` / op 身份；Go 侧对已成功的 op 重放缓存结果
  （`replay:true`，锁版本不递增），浏览器侧 `ledger` 事务保证同一 requestId
  最多产生一个文档版本；重复送达只返回 `duplicate` 回执。

### 目标切换代次与最终确认优先

- 面板维护单调 `viewEpoch`，每次切换目标 +1；交互式读取捕获发起时的代次。
  响应返回时代次不符（或目标已不是当前目标），结果不写入活动视图，而是归档到
  `readonly` 仓（原因 `target_switched`），在「只读记录」标签中以只读详情查看。
- 「最终确认」分配更新的 `requestVersion` 并记录
  `latestConfirmVersion[target]`；早于该版本的后到响应归档为
  `late_after_confirmation`，不能覆盖已确认状态。

### 页面关闭释放队列身份

- 每个标签页在 `sessionStorage` 持有独立 `tabId`，心跳写入 IndexedDB
  `identities`（1s/2s）与 Go `/api/identities/heartbeat`（2s）。
- 浏览器 Web Locks 在标签关闭/崩溃时由浏览器自动释放互斥锁；IndexedDB 锁租约
  带心跳与 `leaseMs`，其他标签的回收器把过期锁删除、把失效标签认领的在途请求
  重新排队（requestId 幂等）。
- `pagehide`/`beforeunload` 通过 `navigator.sendBeacon` 调用
  `/api/identities/release` 释放 Go 侧身份，并尽力释放 IndexedDB 身份/锁。
  「锁状态」标签的「释放本页身份」按钮可模拟关闭并由其他标签接管（可重新加入）。

## HTTP API（Go 服务）

所有响应为统一信封：`{ ok, version:2, opId, requestId, requestVersion, kind,
serverTs, servedVersion, error?, payload? }`。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /healthz`（兼 `/health`） | 健康检查与服务名/协议版本 |
| `POST /api/ops/execute` | 执行一次版本化读写；体见 `OpRequest`；长操作在服务端独立 context 中运行，响应为最终结构化载荷 |
| `GET /api/ops` | 最近操作列表（新→旧，最多 100） |
| `GET /api/ops/{id}` | 查询单个操作的结构化状态/结果 |
| `POST /api/ops/{id}/cancel` | 独立取消该 op（只影响这一个操作） |
| `GET /api/targets` | 目标版本镜像 + 各目标故障配置 |
| `GET /api/faults` / `POST /api/faults` | 读取/设置故障（`{target, config}` 或 `{configs}`） |
| `POST /api/identities/heartbeat` | 标签身份心跳 `{tabId, targets?}` |
| `POST /api/identities/release` | 释放标签身份（兼容 sendBeacon 空 Content-Type） |
| `GET /api/identities` | 身份列表（超过 8s 无心跳标记 stale） |
| `GET /` 及静态资源 | 托管 `web/` 面板 |

`OpRequest` 关键字段：`opId?`（默认=requestId，取消/轮询用）、`requestId`
（幂等键）、`requestVersion`（客户端单调版本，信封原样回显）、`target`、
`kind:"read"|"write"`、`priority`、`content`、`baseVersion`（锁版本；不匹配
返回 `version_conflict`）、`tabId`、`delayMs?`。错误体
`{code,message,retryable,currentVersion?}`，代码包括 `bad_request / not_found /
write_failed（可重试）/ write_fatal / version_conflict / canceled`。

示例：

```sh
curl -s http://127.0.0.1:18047/api/targets | jq .
curl -s -X POST http://127.0.0.1:18047/api/ops/execute \
  -H 'Content-Type: application/json' \
  -d '{"requestId":"r1","requestVersion":1,"target":"notes/daily","kind":"write","priority":"high","content":"你好","baseVersion":1,"tabId":"curl"}' | jq .
curl -s -X POST http://127.0.0.1:18047/api/ops/op-r1/cancel
```

## 面板标签页

- **写入请求**：跨标签全部请求、状态/优先级/仲裁分/尝试次数/版本/来源标签、
  当前仲裁顺序条、状态筛选、取消/重试/查看载荷。
- **锁状态**：每目标锁版本、持有标签/请求、心跳租约进度；标签身份表与释放/重加入。
- **失败重试**：失败原因、尝试次数、退避倒计时、requestId、立即重试/取消；
  IndexedDB 幂等账本。
- **冲突合并**：待处理冲突的双方版本/时间/来源 + 可编辑合并区与三种提交决策；
  已解决冲突归档。
- **只读记录**：切换代次/确认后到的旧响应快照（只读详情）。
- **服务载荷**：Go 服务健康、故障编辑器、操作表与完整 JSON 载荷、独立取消、Go 身份。
- **仲裁日志**：只增审计时间线（入队、排序、加锁/回收、重试、冲突、提交、释放）。

## 验收对照

| 需求要点 | 实现位置 / 验证 |
| --- | --- |
| 多标签页写入请求、锁状态、失败重试面板 | `web/index.html` 标签结构、`web/js/app.js` 各 render*；E2E 13 项 |
| 存储层使用 IndexedDB | `web/js/store.js` `IDBStore`（10 个对象仓）；引擎全部经 StoragePort |
| 按任务优先级和锁版本仲裁 | `web/js/engine.js` `score/pickNext/tick/claim`；`web/js/locks.js`；Go `baseVersion` 守卫 |
| 高优先级保存不被低优先级草稿无限阻塞 | 锁仅覆盖有界临界区 + 调度不等待持锁外操作；`engine.test.mjs`「bounded in-flight」 |
| 高优先级不永久阻塞草稿 | 老化台阶 + 饥饿天花板；`engine.test.mjs` aging/starvation 用例 |
| 冲突保留双方记录和最后写入时间 | `raiseConflict` 写 `conflicts.local/remote`（含 updatedAt）；E2E 断言 |
| 用户选择合并后才提交 | `submitMerge` + 冲突面板三动作；E2E merge 断言 |
| 等待页面关闭释放队列身份 | `pagehide` beacon + `engine.shutdown/releaseIdentity` + Web Locks 自动释放 + 租约回收；E2E beacon 断言、`race.test.mjs` |
| 重试不重复写入 | 稳定 requestId + Go 重放 + IDB `ledger` 事务；`engine.test.mjs` 幂等用例、Go `TestIdempotentReplay...` |
| 快速切换目标，旧结果转只读 | `viewRead/switchTarget` 代次守卫 + `readonly` 仓；`race.test.mjs`、E2E |
| 最终确认优先于后到响应 | `confirmWrite` + `latestConfirmVersion`；`race.test.mjs` confirmation 用例、E2E |
| Go 服务按请求版本返回结构化载荷、可独立取消 | `internal/arbapi` 信封/`Execute`/`Cancel`；`server_test.go` 覆盖版本回显、取消独立性、故障重试 |
| 交付中状态 | 顶栏 `交付中 x/y` 脉冲徽章与交付计数（`renderChrome`） |

## 说明

- 本项目零第三方运行时依赖：Go 仅用标准库；前端为原生 ES 模块，无需构建。
  `puppeteer-core` 仅用于可选 E2E（`npm install` 时安装，不影响运行）。
- 演示用的故障/延迟均为显式注入，不会影响真实数据；IndexedDB 数据只存在于
  浏览器本地，清除站点数据即可重置播种。
- 仓库内 `artifacts/e2e/` 为本地验证截图与结果，可安全删除。
