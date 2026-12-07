# 20261207

Repository initialized for 20261207.

## 可访问拖拽排序演示

- `internal/accessible/`：Go 编写的“可访问环节模块”，生成边界数据并支持场景切换。
- `cmd/server/`：HTTP 服务，暴露 `/api/scenarios`、`/api/scenario/{name}`、`/api/boundary` 并托管前端。
- `web/`：前端，支持鼠标/触摸/键盘三种拖拽排序、合法放置高亮、
  取消恢复（顺序/选择/焦点）、单事务批量撤销、双视图同步与版本恢复比对。

### 运行

```sh
go run ./cmd/server -addr :8080 -web web
# 打开 http://localhost:8080
```

### 测试

```sh
go test ./...
node web/js/model.test.mjs
```
