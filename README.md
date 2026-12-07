# 大表格滚动性能守卫（tableguard）

虚拟化万行大表格的性能守卫：监测滚动期间的渲染次数、可见节点与输入延迟；用户开启严格模式且指标超过预算时，只降级非关键绘制，不删除数据或选择，退出后恢复完整交互、还原当前滚动锚点与键盘位置并重新测量。Go 实现的测试端点按调用先后返回记录并允许切换场景；迟到结果每次重跑都核对版本并隔离；取消流程任务后，暂存记录带任务身份且可续作。

前端是零依赖原生 JavaScript 虚拟表格演示，Go 服务同时提供权威状态机、测试端点和内嵌静态资源，`go build` 出的单个二进制即可运行。

## 需求与实现对照

| 题面要求 | 实现位置 | 可复现验证 |
| --- | --- | --- |
| 监测滚动期间渲染次数、可见节点、输入延迟 | `web/table.js` 的 `VirtualTable.stats` 与虚拟窗口；`web/app.js` 滚动采样；`internal/guard/scroll.go` 折叠结算；`internal/guard/types.go` 预算判定 | `internal/guard/guard_test.go` 的 `TestScrollSettlesExactlyOnceWithFinalMetrics`；`scripts/smoke.mjs` 指标断言 |
| Go 测试端点在“大表格滚动性能守卫”中按调用先后返回记录、允许切换场景 | `internal/server/server.go` 的 `/api/records`、`/api/scenario`、`/api/test/records`、`/api/test/records/next`；`internal/guard/scenario.go` 的 `ScriptPlayer` | `internal/server/server_test.go` 的 `TestScenarioSwitchReturnsRecordsInCallOrder`；smoke 场景脚本 8 条顺序记录 |
| 严格模式超预算降级功能而不是删除数据，退出后恢复完整交互 | `internal/guard/engine.go` 的 `SetStrict`、`FinishScroll`、`planForLocked`；`internal/guard/types.go` 的 `DegradationPlan`；`web/styles.css` 的 `[data-degraded="true"]` 降级规则 | `TestStrictOverBudgetDegradesOnlyDrawsAndKeepsDataAndSelection`、`TestExitStrictRestoresPositionAndStartsNewVersion`；浏览器 30 项 Playwright 检查 |
| 严格模式超预算降级非关键绘制，不删除数据或选择 | `degradedFeaturesFor` 只映射 6 类装饰/冗余绘制（斑马纹、阴影、富单元格、悬停动效、额外缓冲行、渐变）；数据集 `rows` 与 `selected` 独立保存，全仓没有删除数据的接口 | Go 测试断言 `DataRows=10000`、`Selection=[7,42]` 在降级前后不变；浏览器断言 `.draw-rich` 隐藏而行节点仍挂载 |
| 退出严格模式重新测量，滚动锚点和键盘位置恢复 | `Engine.SetStrict(false)` 返回 `RestoreSnapshot`（anchor/keyboard/selection + 新版本）并 `bumpVersion("strict-exit-remeasure")`；`web/app.js` 的 `applyStrictExit` 调 `VirtualTable.restorePosition` | `TestExitStrictRestoresPositionAndStartsNewVersion`；smoke 断言 `firstVisibleIndex=120`、`focusedRow=123`、`run-2`；浏览器实测 `scrollTop≈4080` 且焦点落在 row 123 |
| 一次滚动只结算最终指标，避免旧样本干扰 | 每个手势一个 `ScrollSession`，样本只累积不结算；`Finish` 折叠出唯一 `Metric` 并只追加一条 `scroll.settled`；重复 `Finish` 幂等 | `TestScrollSettlesExactlyOnceWithFinalMetrics` 断言结算记录恰为 1 条；HTTP 测试 `action=scroll.settled` 恰 1 条 |
| 迟到结果核对版本、每次重跑隔离结果 | `Engine.Rerun` 递增版本；`Engine.SubmitResult` 校验 `result.Version==current`，不符进入 `LateResults` 与 `result.late-isolated` 日志；JS 同构实现 `createVersionGate` | `TestRerunEveryTimeChecksVersionAndIsolates`、`TestHTTPFullGuardClauseFlow`；`test/guard-core.test.js` 版本闸门用例 |
| 取消任务后暂存记录带任务身份并可续作 | `internal/guard/tasks.go` 的 `FlowTask`/`StagedRecord`（每条记录服务端盖 `taskId`）、`MemoryTaskStore` 与 `FileTaskStore`；路由 `/api/guard/tasks/{id}/cancel|resume|staged|advance`；前端 `createTaskFlow` 同构 | `TestTaskCancelKeepsIdentityStampedStagedRecordsAndResume`、`TestFileTaskStoreSurvivesRestartAndResumes`、`TestHTTPTaskCancelStagedIdentityAndResume`；smoke 任务段 14 项断言 |
| 可编译、可启动、可验证 | `Makefile`、`scripts/verify.sh`（gofmt+vet+go test+node test+build+66 项 HTTP smoke）、`scripts/smoke.mjs`（零依赖） | `bash scripts/verify.sh` 输出 `VERIFY ALL GREEN` |

## 目录结构

```
cmd/tableguard/main.go          服务入口：-addr / -state-dir / TABLEGUARD_ADDR
internal/guard/
  types.go                      指标、预算、降级计划、锚点、任务/迟到结果类型
  recorder.go                   有序调用/事件记录日志（seq 递增，并发安全）
  scenario.go                   6 个场景脚本与按序游标的 ScriptPlayer
  scroll.go                     滚动手势样本累积与单次最终结算
  tasks.go                      任务流、身份戳记暂存、内存/文件存储、取消/续作
  engine.go                     守卫状态机：严格模式、降级、恢复、版本、结果隔离
  *_test.go                     18 个 Go 测试函数覆盖全部条款
internal/server/server.go       HTTP 路由、JSON 处理、调用日志中间件
internal/server/*_test.go       httptest 端到端路由与条款流程测试
web/
  index.html styles.css         演示页面与降级样式
  guard-core.js                 与 Go 同构的纯逻辑（预算/计划/版本闸门/任务流/窗口数学）
  table.js                       虚拟表格 DOM：窗口渲染、选择、键盘、锚点恢复
  app.js                        页面装配：真实滚动采样、场景播放、任务面板、记录日志
  assets.go                     go:embed 打包前端资源
test/guard-core.test.js         8 个 Node 用例（node --test，零依赖）
scripts/smoke.mjs               对运行中服务的 66 项黑盒断言
scripts/verify.sh              一键全量验证（临时端口 + 临时状态目录）
```

## 快速开始

要求 Go 1.23+ 与 Node 18+（仅测试用，无第三方依赖）。

```sh
go build -o bin/tableguard ./cmd/tableguard
./bin/tableguard            # 默认监听 :18055，任务暂存写入 ./.tableguard-state/tasks.json
# 也可以：go run ./cmd/tableguard -addr :18055 -state-dir /tmp/tg-state
```

打开 http://127.0.0.1:18055 即可看到万行虚拟表格与守卫面板。端口可用 `-addr :PORT` 或环境变量 `TABLEGUARD_ADDR` 覆盖；前端全部使用相对路径请求，不存在写死端口。

一键验证（自动格式化检查、`go vet`、`go test`、`node --test`、构建、起临时端口服务并跑 66 项 HTTP 断言）：

```sh
bash scripts/verify.sh      # 或 make verify
```

也可以分步执行：

```sh
go test ./... -count=1       # Go 单元 + httptest 端到端
node --test                 # 前端纯逻辑用例
./bin/tableguard &          # 先启动服务
node scripts/smoke.mjs http://127.0.0.1:18055
```

## Go 测试端点

所有接口返回 JSON。`/api/records` 是统一的有序记录日志：每次 `/api/*` 调用（`/api/health` 与轮询的 `/api/records` 自身除外）在完成后追加一条 `kind:"http"` 记录；守卫关键结果追加 `kind:"event"` 记录（`scroll.settled`、`guard.degraded`、`strict.exited`、`position.restore`、`guard.rerun`、`result.late-isolated`、`task.canceled`、`task.resumed`、`task.completed` 等）。`seq` 严格递增，支持 `?after=<seq>&kind=&action=&limit=` 增量读取。

场景与顺序记录（题面指定的“测试端点按调用先后返回记录、允许切换场景”）：

```sh
curl -s http://127.0.0.1:18055/api/scenarios | jq '.scenarios[].name'
curl -s -X POST http://127.0.0.1:18055/api/scenario \
  -H 'Content-Type: application/json' -d '{"name":"over-budget"}'
curl -s http://127.0.0.1:18055/api/test/records                 # 当前场景完整脚本
curl -s -X POST http://127.0.0.1:18055/api/test/records/next   # 每次按顺序返回下一条，游标到尾 done:true
```

守卫状态机接口（页面与 `scripts/smoke.mjs` 驱动的同一套契约）：

| 方法与路径 | 作用 |
| --- | --- |
| `GET /api/health` | 健康检查与服务名 |
| `GET /api/guard/state` | 严格开关、模式、当前版本、预算、计划、锚点、键盘、选择、计数 |
| `POST /api/guard/position` | 更新当前滚动锚点 `anchor` 与键盘位置 `keyboard` |
| `POST /api/guard/scroll/begin` | 开始一次滚动，返回 `scrollId/version/runId`，记录手势起点位置 |
| `POST /api/guard/scroll/sample` | 追加帧样本（扁平字段 `renderCalls/visibleNodes/inputLatencyMs`） |
| `POST /api/guard/scroll/finish` | 折叠并结算唯一最终指标，返回 `metric + plan`；重复调用幂等 |
| `POST /api/guard/strict` | `{"enabled":true}` 按严格预算重评最新指标并决定降级；`false` 恢复完整交互、返回 `restore` 快照并递增测量版本 |
| `POST /api/guard/rerun` | 每次重跑递增版本，返回新 `runId`；旧版本结果随即成为迟到结果 |
| `POST /api/guard/result` | 提交异步结果；版本不符返回 `isolated:true,reason:"version_mismatch"` 并进入隔离区 |
| `GET /api/guard/late` | 被版本核对隔离的迟到结果 |
| `GET /api/table/info`、`GET /api/table/rows?from=&limit=` | 10000 行数据集的信息与窗口读取 |
| `POST /api/table/selection` | 校验并替换选择（越界返回 400）；降级期间照常可用 |
| `POST /api/guard/tasks` | 创建流程任务 `{kind,total}`，返回服务端身份 `taskId` |
| `GET /api/guard/tasks`、`GET /api/guard/tasks/{id}` | 任务列表/详情 |
| `GET /api/guard/tasks/{id}/staged` | 暂存记录投影，每条记录都带 `taskId` |
| `POST /api/guard/tasks/{id}/advance` | 生成下一段暂存记录（`{count}`），到 `total` 自动完成 |
| `POST /api/guard/tasks/{id}/stage` | 提交自定义暂存记录 `{kind,records:[...]}`，身份由服务端盖戳 |
| `POST /api/guard/tasks/{id}/cancel` | 取消运行中任务，已暂存记录全部保留；重复取消幂等 |
| `POST /api/guard/tasks/{id}/resume` | 仅取消态可续作，沿用同一 `taskId` 与游标 |

错误响应统一为 `{"error":{"code":"...","message":"..."}}`，任务/滚动不存在为 404，状态冲突（向已取消任务写入、续作运行中任务等）为 409，请求体或选择越界为 400。

## 场景清单

| 场景 | 讲述的条款 |
| --- | --- |
| `normal` | 预算内健康滚动，保持完整绘制 |
| `scroll-settle` | 3 个中间样本只产生 1 条结算，重复结算被幂等忽略 |
| `over-budget` | 严格模式 + 260 渲染/120 节点/48ms 延迟触发降级，计划列出超预算项、被关闭的 6 类非关键绘制，以及 `dataRows=10000`、`selection=[7,42]` 保留 |
| `exit-strict` | 退出严格 → 恢复锚点 row 120/scrollTop 4080 与键盘 row 123 → 新版本 `run-2` 重新测量 → 全部绘制恢复 |
| `late-result` | 连续重跑到 v3，v2 迟到结果被隔离，v3 结果正常接收 |
| `cancel-resume` | 任务 `task-demo-0001` 暂存 2 条后取消、记录保留且带身份、同身份续作 2 条至完成 |

页面上的场景按钮会先调用 `POST /api/scenario` 切换 Go 端点脚本，再按同一条契约驱动真实状态机（页面表格、指标卡、降级样式、任务面板与记录日志随之变化）；「取下一条记录」按钮单独演示测试端点的游标读取。

## 关键语义约定

- 一次滚动一个 `scrollId`：样本只累积，`finish` 时取最后样本的累计渲染次数、整段峰值可见节点与峰值输入延迟作为唯一结算指标；一次手势在日志中只有一条 `scroll.settled`。
- 预算分两档：默认 `renderCalls≤120 / visibleNodes≤48 / inputLatency≤24ms`；严格 `≤60 / ≤32 / ≤16ms`。边界值（等于上限）算通过。
- 降级是纯绘制开关：关闭 `row-stripes、row-shadows、rich-cells、hover-effects、overscan-buffer、decorative-gradient`（页面在 `data-degraded="true"` 下隐藏头像/迷你图等 `.draw-rich`、去除斑马纹/阴影/动效并把 overscan 收到 0）。虚拟滚动、键盘导航、行选择、核心数据渲染与锚点恢复始终保留；服务端不提供任何删除/清空数据的接口。
- 版本号从 1 开始：退出严格与手动重跑都递增；异步结果必须携带当前版本，旧版本进入 `late` 隔离区，不写入当前运行状态。
- 任务身份 `taskId` 由服务端生成并写到每条 `StagedRecord.taskId`；取消不删暂存；`resume` 复用同一任务与游标。默认 `FileTaskStore` 把任务快照原子写入 `-state-dir/tasks.json`，重启后仍能查到取消态暂存并续作（`TestFileTaskStoreSurvivesRestartAndResumes` 覆盖）；测试与嵌入场景使用内存存储。

## 浏览器实测

除 Go/Node 自动化外，已用本机缓存的 Chromium + Playwright 对构建后的服务做过 32 项真实页面检查：首屏仅挂载约 30 个行节点（而非 10000 行）、方向键移动焦点、点击行选择并同步 Go、滚动到 4080 锚定 row 120、超预算场景出现 `data-degraded` 且富绘制隐藏而数据/选择保留、退出场景后 `scrollTop≈4080` 且焦点回到 row 123、任务取消/续作 UI 与身份戳记、记录日志无重复序号、指标面板在退出后重置待重测、无控制台错误。

## 设计取舍

核心规则只在 Go 中实现一次并由 HTTP 测试覆盖；`web/guard-core.js` 是同构的浏览器侧纯逻辑（供页面即时计算与 Node 测试），页面的权威状态仍来自 Go 端点。前端不引入任何框架或 npm 依赖，`node --test` 与 `scripts/smoke.mjs` 都可在离线环境运行；Go 模块仅使用标准库，`go test` 不需要下载依赖。
