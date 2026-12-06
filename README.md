# 流体字号比例实验台 · Fluid Typography Lab

标题、正文、注释三类文本的**流体字号比例实验台**：在多个视口范围预览
字号比例与行宽，内置 200% 文本缩放可读性/溢出校验，并由 Go 请求处理器
提供带版本标识、并发隔离的保存接口。

## 运行

```bash
go run ./cmd/server            # 默认监听 :8080，静态目录 web/
ADDR=:9000 go run ./cmd/server # 自定义端口
```

打开 `http://localhost:8080`。运行测试：

```bash
go test -race ./...
```

## 目录结构

- `internal/fluid`：流体字号领域模型、区间校验、200% 缩放行宽/溢出计算、
  按实验隔离的并发存储与修订版本。
- `internal/stage`：流体字环节记录、来源移除、跨入口冲突依据、批量处理与
  终态保护。
- `internal/server`：HTTP 处理器，每个响应都带版本标识。
- `web`：无构建步骤的原生 HTML/CSS/JS 实验台。
- `cmd/server`：进程入口。

## 需求对照

- **多视口预览比例和行宽**：`web/index.html` 提供 360/768/1280px 视口，
  实时显示每类文本的字号、CPL（每行字符数）与是否溢出。
- **响应版本标识**：所有响应写入头 `X-FluidLab-API-Version` 与响应体
  `apiVersion`，值为 `fluidlab.fluid.v2`。
- **并发隔离**：每个实验/环节拥有独立锁（`Store.lockFor`），不同实验的
  请求互不竞争；同一实验的写入串行化并单调递增 `revision`。
- **200% 文本缩放保持顺序与可读性**：预览以 rem 驱动，勾选 200% 后根字号
  翻倍；DOM 顺序即阅读顺序，不使用改变顺序的布局。
- **非法尺度/溢出阻止保存**：`fluid.Validate` 汇总所有违规（`ILLEGAL_SCALE`、
  `ILLEGAL_INTERVAL`、`RATIO_ORDER`、`ZOOM_OVERFLOW`、`ZOOM_LINE_WIDTH`），
  服务端返回 `422` 且不写入任何状态。
- **比例调整检查 200% 行宽与溢出**：`EvaluateZoom` 在最小/中点/最大视口对
  三类角色计算 CPL 区间与最长不可断词宽度。
- **预览切换视口保留当前文本位置**：切换前记录滚动比例，重渲染后恢复
  （`captureScrollPosition` / `restoreScrollPosition`）。
- **恢复默认只清除本实验**：`Store.Reset` 仅删除目标实验覆盖，其它实验
  保持不变（见 `TestResetOnlyClearsTargetExperiment`）。
- **移除来源后跨入口修改记录冲突依据**：来源被移除后，任意入口修改都会
  写入 `ConflictEvidence`，并区分同入口/跨入口原因码，保留修改前快照。
- **批量处理拒绝重写已结束请求**：终态 `ended` 记录的写入返回
  `STAGE_ENDED`，批量结果中 `applied=false` 且状态不被改写（见
  `TestBatchSkipsEndedRecordsButAppliesOpenOnes`）。
