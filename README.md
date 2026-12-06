# 20261207

Repository initialized for 20261207.

## searchmerge — 增量搜索结果合并后端

Go 实现的本地联调后端，负责增量搜索结果的合流与去重。

### 运行

```sh
go build ./... && go test ./...
SEARCHMERGE_ADDR=127.0.0.1:8080 go run ./cmd/searchmerge
```

所有响应携带 `X-Response-Version` 标明响应版本，并回显请求的
`X-Request-ID` 以保留原请求身份。

### 语义

- 分页批次按稳定记录 ID 合并去重，较新记录（更大 `seq`）胜出。
- 晚到的批次按页号插入稳定位置，不打乱既有顺序。
- 用户改变查询后，旧查询或旧版本的批次进入隔离（`GET /v1/quarantine`）。
- 错误批次（`status=error`）不会替换已成功合并的内容。
- 每个查询只保留一个滚动锚点，滚动到新位置即替换旧锚点。
- 清理（`POST /v1/cleanup`）不删除仍在使用中的缓存。
- 移除来源对象（`POST /v1/sources/remove`）回退时保护较新的未合并内容。
- 批量对比（`POST /v1/compare`）在两处结果不一致时并列展示双方原因。

### 接口

- `POST /v1/query` 切换当前查询（`query_id`, `version`）
- `POST /v1/batches` 提交分页批次
- `GET /v1/results` 获取合并后的稳定有序结果
- `GET /v1/quarantine` 查看被隔离的批次
- `POST /v1/anchor` / `GET /v1/anchor` 设置/读取滚动锚点
- `POST /v1/cleanup` 清理未使用的缓存
- `POST /v1/sources/remove` 移除来源并回退
- `POST /v1/compare` 批量对比并并列展示原因
