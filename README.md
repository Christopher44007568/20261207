# 20261207

Repository initialized for 20261207.

## 离线模式切换器

显式离线模式切换示例：Go 接口桩 + 单页面前端。

### 运行

```sh
go run ./cmd/server        # 默认 :8080，可用 PORT 环境变量覆盖
```

打开 `http://localhost:8080/` 即可操作"离线模式切换器"页面。

### 测试（可重复验证）

```sh
go test ./...
```

### 行为说明

- **显式切换**：页面右上角开关；`GET /api/page?offline=true|false` 按离线
  模式切换字段返回页面样例，外部依赖模块（外部资讯流、云端搜索）标记为
  "已降级"，本地模块（草稿、历史、双视图）保持可用。
- **暂停外部依赖**：`GET /api/external/feed?offline=1` 返回 503，模拟外部
  依赖在离线期间暂停。
- **退出恢复**：`POST /api/restore` 只返回客户端缺少的必要增量
  （`knownRevs` 之外的差异）；离线期间新增草稿优先于旧缓存，绝不覆盖；
  `POST /api/restore?fail=1` 模拟恢复失败，前端失败后继续使用本地版本。
- **提示横幅不重复叠加**：页面只有唯一 `#banner` 元素，就地更新文本。
- **历史只读**：`POST /api/history/import` 导入/重放的旧数据进入只读历史，
  `PUT/DELETE /api/history` 返回 409；当前草稿操作不受影响。
- **双视图同步**：`POST /api/views/sync` 按对象 ID 合并，已有对象更新
  （`updated`）而非复制（`inserted`）。
