# 多层插槽与插槽回退内容管理器

一个零第三方依赖的全栈示例：

- 前端：`<slot-host>` Web 组件，多层插槽、空插槽回退内容、增量更新时保留焦点与文本选择；
  浏览器不支持声明式 Shadow DOM（Declarative Shadow DOM, DSD）时用脚本等价渲染。
- 后端：Go 标准库实现的数据模拟器与「插槽回退内容管理器」，通过 HTTP/SSE 输出约定字段，
  支持重复测试（固定种子）、旧数据导入/重放、待修复队列与双视图同步。

## 目录结构

```text
cmd/server/            服务入口（静态托管 + API + SSE）
internal/simulator/    确定性数据模拟器，输出约定字段
internal/manager/      回退内容管理器：跳过/待修复/历史/最终确认
internal/server/       HTTP 路由与 SSE 广播
web/js/
  slot-engine.js       纯逻辑：多层解析、回退、布局 diff
  focus.js             焦点与文本选择的捕获/恢复
  shadow-slot.js       Shadow DOM 构建、DSD 降级、增量渲染
  slot-host.js         <slot-host> 自定义元素
  store.js / views.js  共享 store 与两个同步视图
tests/                 Go 测试、Node 测试（内置测试运行器）、冒烟脚本
```

## 运行

```bash
go run ./cmd/server -web web -addr :8080
# 或
npm start
```

打开 `http://localhost:8080`：

- 左侧对插槽做动态插入、移除、未声明插槽注入、声明式/脚本模式切换，并可观察焦点保持；
- 右侧是管理器的两个同步视图（队列视图、历史视图），跳过项在两个视图都能看到原因与来源。

## 测试

```bash
go test ./...                     # 模拟器、管理器、HTTP 全链路（含双视图同步）
npm test                          # Node 内置测试运行器：插槽引擎、焦点保持、DSD 降级
./tests/smoke.sh                  # 真实 HTTP 端到端冒烟（自动选择空闲端口）
```

## 需求与实现对照

| 需求 | 实现位置 |
| --- | --- |
| 多层插槽，空插槽显示回退内容 | `web/js/slot-engine.js` 的 `resolveLayers`/`buildLayout`，高层优先、空内容向下回退 |
| 动态插入/移除后更新布局 | `diffLayout` + `shadow-slot.js` 的 `applyPlan`，仅更新变化的插槽 |
| 切换内容不破坏焦点和选择 | `web/js/focus.js`，基于稳定 `data-focus-id` 捕获并恢复焦点与选区 |
| 不支持 DSD 时等价渲染 | `supportsDeclarativeShadowDOM` 检测 + `adoptDeclarativeTemplate` 脚本接管，内部结构与脚本模式一致 |
| 缺失命名插槽不阻断渲染 | 引擎在 `missing` 中记录并继续渲染其余插槽；管理器记为 `missing_named_slot` 跳过项 |
| 重复名称进入待修复 | 管理器将同槽位的第二份确认放入 `to_repair`，可通过 `POST /api/repair/{id}` 修复 |
| 模式切换后内容只渲染一次 | `<slot-host>` 复用同一 Shadow Root，`renderCount` 与测试锁定每次切换只增量渲染一次 |
| 事件和样式隔离一致 | 两种模式都生成相同 Shadow DOM 结构与样式；点击事件经 `slot-action` 在宿主边界重定向 |
| Go 模拟器输出约定字段 | `internal/simulator`，字段：`entry_id/slot_name/kind/content/layer/source/version/at/replay_of/focus_id/selection` |
| 旧数据导入/重放，迟到结果入历史并沿用最终确认 | `manager.processReplay`：状态 `replayed` + 原因 `late_result_kept_final`，不改当前确认 |
| 两个视图同步，跳过项可查看原因和来源 | 单一快照派生 `queue`/`history` 两个视图（共享 `revision`），跳过项均带 `reason` 与 `source` |

## HTTP API

- `GET  /api/slots` 声明的插槽名称
- `GET  /api/snapshot` 当前快照（含两个视图、跳过项、待修复、历史）
- `POST /api/simulate` 生成一批确定性模拟数据并处理
- `POST /api/entries` 导入任意条目（支持空内容、未声明插槽等边界数据）
- `POST /api/replay` 对已有确认生成迟到/重放结果
- `POST /api/repair/{entry_id}` 人工修复重复名称
- `GET  /api/stream` SSE，每次状态变更推送同一快照
