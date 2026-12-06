# 跨标签页草稿协调器（Web Locks API）

基于 Web Locks API 的跨标签页草稿编辑协调演示，配套 Go 接口模拟器。

## 运行

```bash
cd server
go build -o draftmock .
./draftmock -addr :8080 -latency 300 -web ../web
```

打开 `http://localhost:8080/`，并在多个标签页中打开同一地址观察协调行为。

## 功能对照

- **编辑锁与草稿版本绑定**：锁名 `draft-edit:{draftId}`，租约记录持有者、绑定版本与心跳（`web/js/lock-coordinator.js`）。
- **获取失败只读**：展示持有者、绑定版本、在线状态与只读原因；持有者在线时不显示接管按钮。
- **接管申请**：仅在旧页面心跳停止（确认失联）后，通过 `steal` 锁接管。
- **异常关闭安全恢复**：心跳租约过期才可被接管；保存走 `If-Version-Match` CAS，过期版本返回 409，绝不覆盖新草稿。
- **冲突差异展示**：重复保存动作会被合并；版本冲突时展示行级 diff，由用户选择采用服务器版本或基于新版本重存。
- **关闭清理**：`pagehide` / 重新进入模块时释放锁、中止等待队列、移除全部监听器；会话代际令牌保证旧会话回调不影响当前内容。

## 接口模拟器

- `GET /api/drafts/{id}`：草稿与元数据（版本、作者、时间、历史）。
- `PUT /api/drafts/{id}`：需 `If-Version-Match` 头；冲突返回 409 与服务器当前状态。
- `GET /api/drafts/{id}/history`：历史版本元数据。
- 延迟：`-latency` 默认值，请求可用 `X-Mock-Latency` 头或 `?latency=`（毫秒）覆盖。

## 测试

```bash
node tests/coordinator.test.mjs   # 协调器逻辑（锁/接管/会话隔离）
cd server && go vet ./...         # 模拟器静态检查
```
