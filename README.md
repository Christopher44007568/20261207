# 20261207

Repository initialized for 20261207.

## 高对比度文本差异查看器（hcdiff）

前后端一体的高对比度文本差异查看方案：Go 请求代理按版本返回“高对比环节”数据，
前端在浅色 / 深色 / 高对比度三套主题下保持新增、删除、选中状态可辨认。

### 运行

```bash
go run ./cmd/hcdiff -addr :8080 -web web
# 打开 http://localhost:8080/
```

### 测试

```bash
go test ./...          # 后端：diff 引擎、幂等存储、版本化 HTTP
npm test               # 前端：主题保持、键盘跳转、滚动同步、关闭恢复
```

### 目录结构

- `internal/diff` — LCS 行级 diff、hunk 分组、来源（Source）与未处理项元数据
- `internal/store` — 线程安全存储；以 `importId` 为幂等键，重复导入复用原业务结果
- `internal/server` — 版本化路由（`/api/v1/highcontrast/...`）、版本协商、对账信封
- `web` — 三主题差异查看器（`index.html` / `styles.css` / `app.js`）及 Node 逻辑测试

### 需求对照

- 三主题可辨认：主题仅切换 `data-theme` 与 CSS 变量，不重建行 DOM，差异位置与
  选中状态在切换后保持不变。
- 颜色不是唯一识别方式：高对比度主题下新增/删除额外使用 `+`/`-` 符号、粗描边、
  下划线、加粗；选中使用双层 outline 与 `▸` 标记。
- 键盘跳转：`n`/`p` 在可见差异间移动，过滤或隐藏的差异不会成为跳转目标；`Esc`
  关闭查看并恢复打开前的主题与焦点。
- 滚动同步：两侧视图按行对齐并双向同步滚动，带防乒乓帧锁；同步失败时状态栏显示
  左右两侧当前偏移与首行，便于手动对齐。
- 版本化代理：所有高对比环节接口位于 `/api/v1/highcontrast/`，支持路径版本与
  `Accept-Version` 头协商；响应信封携带 `stage`、`apiVersion`、`checksum`、
  `reused`、`unhandledCount` 便于前后端对账。
- 幂等导入/重放：相同 `importId` 重复导入返回原业务结果（HTTP 200 + `reused:true`），
  已处理状态随之保留。
- 差异清单关联来源：每个 hunk 携带导入 ID、会话、文件、左右版本，并区分
  已处理/未处理，支持“仅看未处理”过滤与双击标记处理。

### HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/v1/highcontrast/imports` | 导入/重放高对比环节数据（幂等） |
| GET | `/api/v1/highcontrast/imports` | 列出全部记录与未处理统计 |
| GET | `/api/v1/highcontrast/imports/{id}` | 取单条高对比环节结果 |
| PATCH | `/api/v1/highcontrast/imports/{id}/hunks/{hid}` | 标记 hunk 已处理/未处理 |
