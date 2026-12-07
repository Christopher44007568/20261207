# 表单关联自定义控件 TagInput

一个参与原生表单提交的 Web Component 输入控件（`<tag-input>`），基于
**ElementInternals 表单关联 API（FACE）**实现，支持值同步、校验状态、禁用、
重置、表单数据收集，并针对移动端输入法（IME）组合状态与模块重载（HMR）做了专门处理。

## 需求对照

| 需求 | 实现位置 | 说明 |
| --- | --- | --- |
| 参与原生表单提交 | `web/js/tag-input.js` | `static formAssociated = true` + `attachInternals()`，通过 `setFormValue()` 写入 FormData |
| 值同步 | `syncFormValue()` / 控制器 `render()` | 标签变化立即同步到 ElementInternals，外部 `el.value =` 赋值走 `external` 来源 |
| 校验状态 | 控制器 `setValidity()` | `setValidity({customError}, message, anchor)`，无效时 `invalid` 属性与 `is-invalid` 类联动 |
| 禁用 | `formDisabledCallback` + `disabled` 属性 | 禁用后拒绝新增；原生表单不会提交禁用字段 |
| 重置 | 控制器监听 form `reset` + `formResetCallback` | 恢复 `value` 属性中的初始标签，来源标记为 `reset` |
| 表单数据收集 | Go `/api/submit` | 服务端二次校验，无效值返回 422 与具体原因，不入库 |
| 区分用户输入/外部赋值/重置 | `state.lastOrigin` | `user` / `external` / `reset` / `restore`，随 `change` 事件 detail 透出 |
| 无效值不能进入提交数据 | 控制器 + 服务端双重保证 | 非法标签不进入 `state.tags`，`setFormValue` 只写已确认标签；服务端再次拦截 |
| IME 组合期间状态稳定 | `compositionstart/end` + `composing` 标志 | 组合中的 Enter 只用于选词，不触发提交；未确认候选词不进入完成列表与 FormData |
| 模块重载后无残留监听 | `controller.detach()` + `window.__TAG_INPUT_HMR__` | 重载时旧控制器逐个 `removeEventListener`，再由新控制器接管；有计数测试验证 |
| 重载后旧表单关联失效 | `_unmountController()` | detach 同时 `setFormValue(null)`、`setValidity({})` |
| 禁用不影响已提交历史 | Go 内存存储 `Store` | 历史一旦入库即保留，禁用只影响后续编辑与提交 |
| 待确认内容不进完成列表 | 组合状态守卫 | 组合期间标签列表、FormData 均不含草稿；提交瞬间仍在组合则丢弃草稿 |

## 目录结构

```
web/
  index.html          本地演示页面（原生 form + 两个 tag-input）
  js/
    tag-input.js      只定义一次的自定义元素外壳（表单关联、HMR 注册中心）
    controller.js     版本化控制器（值、校验、IME、监听全部在此，可整体替换）
    hmr-client.js     无打包器依赖的模块重载模拟（cache-busting 动态 import）
server/
  main.go             Go 测试端点：静态服务 + 样例 + 提交校验 + 历史
  main_test.go        端点单元测试
test/
  controller.test.js  控制器行为测试（17 个用例）
  element.test.js     元素外壳与 HMR 接管测试（7 个用例）
  dom-stub.js         最小 DOM/ElementInternals 桩
  smoke.sh            真实 HTTP 端到端冒烟脚本
```

## 本地运行演示

```bash
# 方式一：go run
go run ./server -addr :8080 -web web

# 方式二：npm 脚本
npm run serve
```

打开 http://localhost:8080 即可：

- 回车或逗号添加标签，Backspace 删除最后一个标签；
- “切换禁用 / 外部赋值 / 模拟模块重载”按钮覆盖关键场景；
- 提交后页面展示 Go 端点返回的结构化结果，失败时包含 `reason`。

## Go 测试端点

| 方法与路径 | 作用 |
| --- | --- |
| `GET /api/sample` | 固定种子 `tag-control-20261207` 的可复现样例，多次请求字节一致 |
| `POST /api/submit` | 表单校验：标题长度、必填标签、标签字符集/长度/重复数；失败返回 422 与中文原因 |
| `GET /api/history` | 成功提交历史，验证禁用状态不影响已入库记录 |
| `GET /api/health` | 健康检查 |

标签规则（前后端一致）：1-24 位，允许 Unicode 字母、数字、下划线、连字符，
最多 10 个，不可重复。

## 测试

```bash
# Go 端点测试
go test ./...

# 控件单元测试（Node 内置 test runner，无需浏览器）
npm test

# 真实 HTTP 端到端冒烟（自动启停服务）
./test/smoke.sh 127.0.0.1:18377
```

控件测试覆盖的关键场景：

- 用户输入与外部赋值的 `origin` 区分；
- 非法/重复/超长标签被拒绝，表单值保持 `null` 并带校验原因；
- IME 组合期间 Enter 不提交、草稿不进列表，组合结束后正常确认；
- 组合期间触发表单提交，未确认草稿被丢弃；
- reset 恢复初始值并标记 `origin=reset`；
- 禁用拒绝新增但保留已确认值；
- HMR：`detach` 后监听器计数归零，重新接管后功能恢复，且同一事件不会被新旧控制器重复处理。

## 浏览器兼容说明

控件依赖 `ElementInternals`（Chrome 90+、Edge 90+、Safari 16.4+、Firefox 127+）。
当前容器无外网且未安装浏览器，DOM 行为通过 Node 测试桩验证，HTTP 行为通过 Go
测试与冒烟脚本验证；在具备浏览器的环境中直接打开演示页即可做人工确认。
