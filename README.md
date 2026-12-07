# 长文档阅读完成度标记器

本项目使用 Go 标准库实现长文档段落阅读标记、身份重映射、章节汇总、并发数据模拟、编辑会话保护、检查点回退和待确认区，并附带无需构建步骤的中文 Web 控制台。

## 运行服务

要求 Go 1.24 或更高版本，不依赖第三方 Go 模块。

```sh
go run ./cmd/server
```

默认监听 `http://127.0.0.1:18016`，Web 目录为 `web`，状态文件为 `.runtime/state.json`。可通过环境变量覆盖：

```sh
ADDR=:18016 WEB_DIR=web STATE_FILE=.runtime/state.json go run ./cmd/server
```

打开 `http://127.0.0.1:18016/` 即可使用控制台。首次启动会载入 5 个章节、25 个段落和 10 条带历史来源的演示标记。

## 并发模拟器命令行

```sh
go run ./cmd/simulator
go run ./cmd/simulator --json
go run ./cmd/simulator --json --no-retry
```

模拟器启动四个确定性分支：两个成功分支分别下发 8 条段落标记，`branch-gamma` 与 `branch-delta` 按计划失败。报告独立列出成功分支和失败分支，并输出跨分支状态差异。重试时只提取首轮失败分支，清除失败注入后并发补做。

## 验证

```sh
gofmt -w cmd internal e2e
go vet ./...
go test -race ./...
```

浏览器冒烟脚本位于 `e2e/smoke.mjs`，覆盖 25 段初始渲染、筛选切换保留草稿、章节筛选、并发双结果、失败分支重试、合并冲突保护、草稿提交、检查点回退、旧版指纹重映射、待确认区和删除段落。运行前需要可用的 Playwright 与 Chromium：

```sh
# 在仓库根目录，且本机已安装 playwright
node e2e/smoke.mjs

# 或指定服务地址和浏览器
BASE=http://127.0.0.1:18016 \
PLAYWRIGHT_CHROMIUM=/path/to/chrome \
node e2e/smoke.mjs
```

## 核心规则

- 段落身份使用稳定 `ParagraphID`，例如 `p-ch1-02`；状态按段落身份保存，不按数组下标保存。
- 三种主状态为 `read`（已读）、`skipped`（显式跳过）、`review`（待复核）；没有标记的段落为 `unmarked`。
- 每次状态变化追加 `History`，保留前后状态、来源、时间和备注。来源包括 `manual`、`simulator:<branch>`、`import:legacy-v1`、`checkpoint` 和编辑会话。
- 插入段落获得新身份且初始未标记；既有标记按身份保留，顺序只影响展示。
- 删除带标记的段落后，标记进入待确认区，保留旧身份、原状态、来源、摘要和历史。
- 旧版标记先按稳定身份匹配；身份缺失时使用归一化文本的 SHA-256 指纹寻找唯一候选。指纹匹配到多个候选或没有候选时进入待确认区，不猜测写入。
- 重映射报告独立统计 `kept`、`remapped`、`orphaned` 和 `new`。
- 筛选条件只决定可见段落，不拥有状态；未提交草稿保存在编辑会话和浏览器 `localStorage` 中，切换状态筛选或章节不会清空。
- 后台合并对同一段落执行基线、编辑内容、后台值三方比较。同一字段被双方同时修改且取值不同时生成冲突证据；合并过程不覆盖编辑会话草稿，用户可选择保留编辑内容或采用后台值。
- 检查点保存当时的标记和待确认项快照；回退后恢复快照并记录回退历史，之后的新操作继续执行。
- 批量模拟结果按成功分支和失败分支独立展示；重试只执行失败分支，同一运行结果重复落库时按运行、分支和段落幂等跳过。

## HTTP API

所有响应使用统一信封：

```json
{ "apiVersion": "readingmarker.rm.v1", "data": {} }
```

主要接口：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/healthz` | 健康检查 |
| `GET` | `/api/state` | 文档、标记、汇总、待确认、冲突、检查点和运行记录快照 |
| `GET` | `/api/document` | 当前长文档与章节 |
| `GET` | `/api/summary` | 按章节汇总和总体进度 |
| `PUT` | `/api/markers/{paragraphId}` | 直接设置段落标记 |
| `POST` | `/api/markers/batch` | 批量写入标记 |
| `POST` | `/api/document/ops` | 插入、删除、更新或移动段落 |
| `DELETE` | `/api/document/paragraphs/{paragraphId}` | 删除段落并触发标记重映射 |
| `POST` | `/api/markers/legacy-import` | 导入内置或请求提供的旧版标记包 |
| `GET` | `/api/markers/pending` | 待确认区列表 |
| `POST` | `/api/markers/pending/{id}/resolve` | 附着到段落或废弃待确认标记 |
| `POST` | `/api/markers/sessions` | 创建或取得当前编辑会话 |
| `GET` | `/api/markers/sessions/active` | 取得活动编辑会话 |
| `POST` | `/api/markers/sessions/{id}/drafts/{paragraphId}` | 保存段落草稿 |
| `DELETE` | `/api/markers/sessions/{id}/drafts/{paragraphId}` | 丢弃单条草稿 |
| `POST` | `/api/markers/sessions/{id}/commit` | 提交会话中的全部草稿 |
| `POST` | `/api/markers/merge/probe` | 探测并记录后台合并冲突 |
| `GET` | `/api/markers/conflicts` | 冲突证据列表 |
| `POST` | `/api/markers/conflicts/{id}/resolve` | 选择保留编辑值或采用后台值 |
| `POST` | `/api/checkpoints` | 创建检查点 |
| `GET` | `/api/checkpoints` | 检查点列表 |
| `POST` | `/api/checkpoints/{id}/rollback` | 回退到指定检查点 |
| `GET` | `/api/rollbacks` | 回退记录 |
| `POST` | `/api/simulator/run` | 并发下发四轮模拟分支结果 |
| `POST` | `/api/simulator/runs/{id}/retry` | 只重试指定运行中的失败分支 |
| `GET` | `/api/simulator/runs` | 模拟运行历史 |
| `GET` | `/api/simulator/runs/{id}` | 单次运行与差异报告 |

## 目录结构

- `cmd/server`：HTTP 服务入口和静态控制台托管。
- `cmd/simulator`：命令行并发模拟器与完整业务故事线。
- `internal/document`：文档、章节、段落身份、指纹、编辑操作和重映射计划。
- `internal/marker`：标记、历史、草稿会话、待确认区、冲突、检查点、批量运行和 JSON 持久化。
- `internal/sim`：确定性并发分支、失败注入和跨分支差异计算。
- `internal/server`：HTTP 路由、JSON 信封和端到端测试。
- `web`：原生 HTML、CSS、JavaScript 控制台，无构建步骤。
- `e2e/smoke.mjs`：Playwright 浏览器冒烟脚本。
