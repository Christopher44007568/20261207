# 多密度排期网格 · Multi-Density Schedule Grid

紧凑 / 标准 / 宽松三档排期网格：密度只调整行高、时间刻度与事件块密度，
不改变事件真实起止时间。本地联调由 **Go 编写的请求代理** `schedproxy`
向“多密度环节”返回**固定字段集合**的确定性数据；前端为零依赖原生 ES Module，
核心布局 / 锚点 / 守卫逻辑均可在 Node 中直接测试。

## 快速开始

```bash
go run ./cmd/schedproxy -addr 127.0.0.1:18013 -web web
# 打开 http://127.0.0.1:18013/
```

或 `npm run serve`（等价命令）。环境变量 `ADDR` / `WEB_DIR` 可覆盖参数。

## 测试与冒烟

```bash
go test ./...            # Go：固定字段、密度几何、稳定车道、三元组、HTTP 生命周期
npm test                 # Node 内置 test runner：43 个前端逻辑/适配用例
bash scripts/smoke.sh     # 单测 + 构建 + 随机端口起服务 + curl 契约冒烟
npm run e2e              # Playwright + 缓存 Chromium：35 项浏览器端到端断言
```

`scripts/e2e.mjs` 会自行构建并启动 Go 代理；也可用 `BASE=http://127.0.0.1:端口 npm run e2e`
对已运行的服务测试（Playwright 从 `/home/hj/pwtest/node_modules` 解析，Chromium 使用
`/home/hj/.cache/ms-playwright/chromium-1255`）。

## 三档密度（只改呈现，不改时间语义）

| 档位 | 行高 | 像素/小时 | 主/次刻度 | 块密度 |
| --- | --- | --- | --- | --- |
| 紧凑 `compact` | 44px | 46 | 120 / 60 分钟 | 11px 字、2px 内边距、仅标题 |
| 标准 `standard` | 72px | 76 | 60 / 30 分钟 | 12px 字、4px 内边距、标题+时间+车道 |
| 宽松 `loose` | 104px | 118 | 30 / 15 分钟 | 13px 字、6px 内边距、更宽车道间距 |

- 事件始终携带真实 `startAt/endAt`（固定时区 +08:00 的 2026-12-07 08:00–20:00 样例日）；
  几何映射 `x = (start - 窗口起点) / 60min * pxPerHour`，切密度只重算像素。
- 重叠事件按 `(开始时间, 结束时间, 稳定 id)` 排序后做贪心车道分配；车道号与车道数
  **与密度无关**，返回原密度时按同一稳定标识重排得到相同结构。端点相接（半开区间）不算重叠。
- 滚动锚点以“时间”为逻辑锚：`AnchorBook` 为每个密度保存精确 `{scrollLeft, scrollTop}`，
  首次进入某密度时用共享时间锚换算像素；回到访问过的密度时恢复该密度的精确滚动位置。

## 状态保持约定

- **密度切换**：`MultiDensityStage.setDensity()` 只改 `density` 与布局，
  `selectedId` 与 `filters`（分类 / 资源 / 状态 / 搜索）原样保留，并产出滚动目标。
- **筛选不删选中**：`setFilters()` 永不清理 `selectedId`；即使选中事件被筛选隐藏，
  详情面板仍展示该事件并提示“被当前筛选隐藏”，重置筛选后块与选中高亮同步恢复。
- **关闭 / 重新进入环节**：每次 `enter()` 都重新拉取环节描述并校验
  `source`（来源）、`version`（版本）、`failureNode`（失败节点）三元组，
  缺一即拒绝进入并写入历史；`?omit=source|version|failureNode` 可在代理侧模拟残缺描述。
- **移除来源对象**：`removeSource()` 先把当前已接受的固定字段响应（含 15 个事件快照）
  以 `response-archived` 记入“多密度环节历史区”，再调用
  `POST /api/sources/{id}/remove`，随后 `StageGuard.invalidate('source-removed')`
  开启新代次（epoch），旧 token 全部判为 `stale`；网格保留归档快照与选中。
  来源移除后 `GET /api/stages/multi-density/grid` 返回 `410 SOURCE_REMOVED`。
- **迟到响应不可覆盖确认**：`confirmSelection()` 锁定当前 token；之后复用该旧 token
  模拟的迟到响应被 `StageGuard.classify()` 判为 `late-after-confirm` 拒收，
  写入 `response-rejected` 历史并提示，已完成确认与网格状态不变。

## Go 代理 HTTP 契约

所有 `/api/*` 响应带 `X-Stage-Id: multi-density-grid`、`X-Version: sched-grid/v1.3.0`、
`X-Data-Source: fixture://sched-grid/multi-density/v1.3.0` 与 `X-Request-Id`。

| 路由 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查 |
| `GET /api/stages/multi-density` | 环节描述：`source/version/failureNode` + `fieldSet` + 故障节点列表；`?omit=` 模拟缺字段 |
| `GET /api/stages/multi-density/grid?density=&delay=&fail=` | 固定字段信封：`requestId/stageId/source/version/failureNode/fieldSet/density/window/resources/events/layout/history/confirmation/generatedAt`；`delay` 模拟迟到（≤5000ms），`fail=<node>` 注入 500（带 `failureNode/atStep`） |
| `GET /api/sources` | 注册的来源对象列表（主来源 + 2 个样例来源） |
| `POST /api/sources/{id}/remove`（亦支持 `DELETE`） | 移除来源对象；主来源移除后网格接口 410 |
| `POST /api/reset` | 恢复固定来源与样例，便于重复测试 |

事件固定字段集合（每个事件严格 9 个键）：
`id, title, resourceId, resourceName, category, status, startAt, endAt, priority`。

## 目录

```
cmd/schedproxy/main.go          # HTTP 入口（-addr / -web / ADDR / WEB_DIR）
internal/schedule/types.go      # 领域类型与固定字段清单
internal/schedule/density.go    # 三档预设、时间刻度、过滤、稳定车道布局（Go 参照实现）
internal/schedule/fixture.go    # 确定性 15 事件 / 4 资源 / 来源 / 描述 / 信封组装与三元组校验
internal/schedule/proxy.go      # 来源注册表、路由、延迟/故障注入、移除/重置
internal/schedule/*_test.go     # Go 测试（契约、几何、车道、HTTP 生命周期）
web/index.html                   # 页面骨架与全部控件（稳定 id）
web/styles.css                   # 三档密度 CSS 变量、粘性表头/行标、类别配色、响应式
web/js/density.js                # 三档预设与 CSS 变量
web/js/grid-core.js              # 纯几何：时间映射、刻度、过滤、车道布局、AnchorBook
web/js/guard.js                  # StageGuard 代次/确认锁 + HistoryStore
web/js/api.js                    # Go 代理客户端与 StageApiError（failureNode 归一化）
web/js/stage.js                  # MultiDensityStage 编排（进入/关闭/密度/筛选/选中/确认/归档）
web/js/dom-adapter.js           # DOM 渲染与事件绑定（网格/详情/历史/错误/通知）
web/js/app.js                    # 浏览器装配与控件联动
web-tests/                       # node:test 用例 + helpers（假 DOM、固定夹具、假 API）
scripts/smoke.sh                 # 单测 + 构建 + curl 契约冒烟
scripts/e2e.mjs                  # Playwright 端到端 35 项断言
```

## 页面操作脚本（可复现验收路径）

1. 页面加载后自动进入环节，右侧显示来源 / 版本 / 失败节点，网格渲染 15 个块。
2. 依次点「紧凑 / 宽松 / 标准」：块宽随刻度变化，`data-start-ms` 不变；
   在标准档滚动到 120px 后切紧凑再切回，`#gridScroll.scrollLeft` 恢复 120。
3. 点 `evt-03`「灯光调整与试拍」：详情与选中高亮出现；切换分类筛选为「会议」，
   网格只剩 4 块但详情仍显示 evt-03 与隐藏提示；「重置筛选」恢复 15 块与选中。
4. 「关闭环节」→「进入 / 重新进入环节」：三元组重新加载，历史区增加进入记录。
5. 「残缺环节描述」选「缺少失败节点」→「按所选描述重新进入」：红色错误面板提示
   缺少 `failureNode`；改回「完整描述」再进入即恢复。
6. 选中 evt-03 后点「确认选中事件」：详情出现 `已确认 cfm-*`；点「模拟迟到响应」
   （服务端延迟 1.2s）：历史区出现「响应拒收 · late-after-confirm」，确认不被覆盖。
7. 点「移除来源对象」：橙色横幅出现，历史区出现「响应归档」（含 15 事件快照）；
   「注入失败并加载」（可选节点）显示失败节点；「重置代理数据」恢复来源与网格。
