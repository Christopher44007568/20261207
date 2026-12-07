# 记录冲突三方合并（Three-Way Record Merge）

本地 Go API：以**共同基线（common base）**、**本地标签页版本**、**另一标签页版本**做字段级
三方比较，支持逐字段选择、派生字段依赖重算、原子提交与撤销，并保证字段顺序稳定。

## 构建与测试

```bash
make build      # go build ./...
make test       # go test ./...
make race       # go test -race ./...
make run        # 启动 API，默认 127.0.0.1:8080，-state 为空时仅内存态
go run ./cmd/merged -addr 127.0.0.1:8080 -state data/state.json
```

## 三方判定规则

每个字段以共同基线为准判断“真实修改”，产生明确状态：

| 状态 | 含义 | 合并取值 |
| --- | --- | --- |
| `unchanged` | 两侧都未改 | 基线值 |
| `local_only` | 仅本地标签页修改 | 本地值 |
| `remote_only` | 仅另一标签页修改 | 远端值 |
| `conflict` | 两侧都改且取值不同，需用户逐字段选择 | 暂存基线值，选择后更新 |
| `identical_change` | 两侧做了**相同**修改，只产生一个结果 | 该共同修改值 |
| `derived` | 派生字段，按依赖拓扑重算，不可直接选择 | 重算值 |

冲突被用户选择后字段状态变为 `resolved`；会话级状态为
`open / resolved / committed / canceled / stale / superseded`。

## 派生字段与依赖

- Schema 中 `kind=derived` 的字段声明 `formula`（`sum`、`product`、`concat`、`copy`）
  与 `depends_on`；注册时校验依赖存在且无环。
- 任一标签页提交与最终提交时，派生字段都由服务端按拓扑顺序重算，提交派生值会被拒绝
  （HTTP 422）。
- 用户在冲突字段上选择一侧后，依赖它的派生字段立即重算，暂存结构始终自洽，
  不会留下半合并状态。

## 原子性与版本

- 记录写入使用乐观锁 `expected_version`，不匹配返回 409 `record version mismatch`，不写入。
- 合并提交时若仍有冲突（409 `unresolved conflicts remain`）、基线版本已过期
  （409 `merge session is stale`，会话标记 `stale`）或持久化失败，均整体拒绝，
  已存储记录保持原样，绝不写回部分结果。
- 重试通过 `.../retry` 创建**绑定当前记录版本的新任务**（新会话 ID、空撤销栈），
  旧会话标记为 `superseded`。

## 撤销与对象隔离

- 每次字段选择前压入快照；`undo` 恢复该字段集合的三方原值（base/local/remote）与
  当时的全部选择，并重新派生重算。
- 会话严格绑定 `object_id + record_id + base_version`：跨对象读取/选择返回 409，
  列表接口只返回当前对象的会话，跨对象切换不会混用暂存内容。

## HTTP 接口

| 方法与路径 | 说明 | 成功状态 |
| --- | --- | --- |
| `PUT /v1/objects/{objectID}/schema` | 注册有序字段布局 | 200 |
| `GET /v1/objects/{objectID}/schema` | 查询 schema | 200 |
| `PUT /v1/objects/{objectID}/records/{recordID}` | 乐观锁写入（派生字段服务端重算） | 200 |
| `GET /v1/objects/{objectID}/records/{recordID}` | 记录与完整版本历史 | 200 |
| `POST /v1/objects/{objectID}/records/{recordID}/merge-sessions` | 开启三方合并 | 201 |
| `GET /v1/objects/{objectID}/merge-sessions` | 列出该对象的会话 | 200 |
| `GET /v1/objects/{objectID}/merge-sessions/{sessionID}` | 会话详情（字段顺序稳定） | 200 |
| `POST .../merge-sessions/{sessionID}/choices` | 逐字段选择 `local`/`remote` | 200 |
| `POST .../merge-sessions/{sessionID}/undo` | 撤销上一次选择 | 200 |
| `POST .../merge-sessions/{sessionID}/commit` | 原子提交合并结果 | 200 |
| `POST .../merge-sessions/{sessionID}/cancel` | 放弃合并 | 200 |
| `POST .../merge-sessions/{sessionID}/retry` | 基于当前版本新建重试任务 | 201 |

错误响应统一为 `{"error": "...", "status": "<HTTP 状态短语>"}`，
映射：404 不存在、422 校验/不可写字段、409 版本冲突/会话过期/未解决冲突/跨对象访问。

## 代码结构

- `internal/store`：带互斥锁的内存态 + JSON 原子快照持久化，字段按 schema 顺序存储。
- `internal/engine`：三方分类、公式依赖重算、会话暂存/撤销/提交/重试、对象隔离。
- `internal/api`：`net/http` 路由、稳定 JSON 响应与明确状态码。
- `cmd/merged`：服务入口。
