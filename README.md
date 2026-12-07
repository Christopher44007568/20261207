# Still · 浏览器能力权限引导

一个无构建依赖的权限引导页，覆盖剪贴板、通知、全屏和设备方向。页面同时提供
真实浏览器检测与 Go 本地模拟器，用于稳定复现授权、拒绝、错误和超时分支。

## 运行

```bash
go run ./cmd/mock
```

打开 <http://127.0.0.1:8090/>。可用参数：

```bash
go run ./cmd/mock -addr 127.0.0.1:18090 -static web
```

无需安装前端依赖。Go 服务会同时提供 `web/` 静态资源和模拟器 API。

## 引导行为

- 四项能力分别显示 `可用`、`待申请`、`已拒绝`，状态变化仅重绘对应卡片。
- 申请事务携带当前页面 `pageId`；页面切换或事务结束后返回的旧结果会被丢弃。
- 拒绝后不再展示申请按钮，改为手动粘贴、站内提醒、专注模式或指针视角。
- 手动关闭引导会写入当前页面路径的本地偏好；刷新及能力变化都不会自动重开。
- 等待确认或超时的操作会留在“可撤销操作”栏；继续操作其他能力不会丢失撤销入口。
- 每次申请、超时和撤销都会回收当前事务注册的权限监听器。

## 模拟器 API

模拟器接口均为 JSON，可直接用于本地联调：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/health` | 前端探测模拟器可用性 |
| `POST` | `/api/simulations` | 创建一次能力申请模拟 |
| `GET` | `/api/simulations/{id}` | 轮询结果；超时包含失败分支候选 |
| `DELETE` | `/api/simulations/{id}` | 撤销未确认的模拟申请 |
| `GET` | `/api/failure-branches` | 预览某项能力的超时分支 |

创建请求示例：

```bash
curl -sS -X POST http://127.0.0.1:8090/api/simulations \
  -H 'content-type: application/json' \
  -d '{
    "pageId": "page_local",
    "pageUrl": "http://127.0.0.1:8090/",
    "capability": "orientation",
    "outcome": "timeout",
    "delayMs": 1400
  }'
```

`outcome` 可取 `granted`、`denied`、`timeout`、`error`、`unsupported`。超时响应会
保留 `status: pending` 与 `undoable: true`，并在 `failureBranches` 中输出
`prompt_not_rendered`、`identity_changed`、`permission_event_missed`、
`listener_leak`、`simulator_budget` 五个候选，附带排查探针。

无需启动服务也可直接打印超时分支：

```bash
go run ./cmd/mock -print-scenario notifications
```

## 测试

```bash
go test ./...
npm test
```

Go 测试覆盖模拟器状态映射、超时保留撤销、取消和输入校验。Node 测试覆盖
单项更新、拒绝后不重复申请、页面身份守卫、继续操作时保留撤销，以及事务监听器回收。

## 结构

```text
cmd/mock/                 Go HTTP 服务与静态资源托管
internal/simulator/       模拟事务、超时分支与状态映射
web/js/capability-store.js   页面身份、状态仓库、事务作用域
web/js/guide-controller.js   申请、撤销、超时与旧页面结果守卫
web/js/native-adapter.js     真实浏览器能力检测与申请
web/js/simulator-client.js   Go 模拟器客户端与混合适配器
tests/js/                    前端核心行为测试
```

真实授权行为仍受浏览器安全策略约束：权限提示通常要求 HTTPS/localhost、直接用户
手势，且部分浏览器不允许页面主动关闭已弹出的系统提示。撤销会关闭页面侧事务和
监听器，并恢复申请前状态。
