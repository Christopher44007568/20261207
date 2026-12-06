# 20261207

Repository initialized for 20261207.

## 审批单屏幕/打印双模式预览

### 运行

```bash
cd server && go build -o /tmp/approval-stub . && /tmp/approval-stub
# 打开 http://localhost:28090/
```

### 结构

- `server/`：Go 接口桩（本地联调）
  - `GET /api/records` 打印审环节批量记录
  - `GET /api/records/{id}/content` 版本化审批内容（屏幕/打印共用同一版本）
  - `POST /api/print-preview` 打印预览结果，按内容版本区分（`resultVersion` 递增）
  - `GET/PUT /api/records/{id}/draft` 按记录隔离的草稿
  - `GET /api/module/checkpoints`、`POST /api/module/rollback` 检查点回退（历史只读，当前操作继续）
  - 请求头 `X-Stub-Fail: n` 注入前 n 次瞬时 500，用于验证前端重试
- `web/`：前端
  - `pagination.js` 分页核心（纯函数，表格跨页重复表头、签名区避分页、超高签名区标记跨页）
  - `app.js` 双模式切换、缺失字段突出、滚动恢复、失败重试（指数退避）、草稿隔离
  - `print.css` 真实打印规则（`thead` 重复、`break-inside: avoid`）

### 测试

```bash
node web/pagination.test.mjs   # 分页核心单元测试
```
