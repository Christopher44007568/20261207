# 离线搜索索引维护（offlineindex）

离线数据的增量搜索索引，支持新增、更新、删除和重建，由 Go 后端进程提供
异常流程备选数据用于前后端对账。

## 设计要点

- **稳定记录身份**：新增 / 更新 / 删除均按记录 ID 寻址（`record.go`）。
- **不可变快照索引**：每次变更发布新快照，查询只读单一版本，结果不重复；
  旧版本绝不回写（`index.go`、`query.go`）。
- **损坏处理**：索引损坏时原始记录先保留在 `Store`，用户选择后再重建。
- **重建失败**：回滚到最近校验有效的快照恢复原查询能力，并标出缺口
  （`Index.Gaps`）。
- **草稿 ≠ 已同步**：维护器步骤失败后草稿进入 `failed`；`complete` 只表示
  本地完成，必须 `Sync` 成功才是 `synced`（`maintainer.go`）。
- **筛选只调展示范围**：`Filter` 是纯函数，不触碰索引与草稿；`Registry`
  支持快速切换维护目标。

## 后端进程

```sh
go run ./cmd/server -addr 127.0.0.1:8080
```

- `POST /records`、`DELETE /records/{id}`：按稳定 ID 增删记录
- `GET /query?q=...`：快照一致性查询
- `POST /index/rebuild`、`GET /index/status`：重建与状态（含缺口）
- `GET /fallback`：异常流程备选数据（原始记录、索引健康、草稿状态），
  用于前后端对账

## 测试

```sh
go test -race ./...
```
