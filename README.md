# 可访问排序结果播报

一个零前端依赖的 Go + 原生 ES Module 示例，用于可排序、可筛选列表的结果播报。

## 运行

```bash
go run ./cmd/server -addr 127.0.0.1:8080
# 打开 http://127.0.0.1:8080/
```

也可使用环境变量：

```bash
ADDR=127.0.0.1:18002 WEB_DIR=web go run ./cmd/server
```

## 验证

```bash
go test -race ./...
npm test
```

## 无障碍行为

- **合并连续变化**：排序、方向、筛选和搜索共用 `StableAnnouncer` 的稳定窗口；
  只发布最后一个快照，摘要包含结果数、选择数、当前焦点及“第几项 / 共几项”。
- **取消排序**：恢复 `rank` 原始顺序；先作废旧计时器，再立即播报恢复后的焦点。
- **恢复筛选**：清空筛选条件并按当前排序重建视图；旧筛选摘要不会落地。
- **分别可读**：结果数量、选择数量、分组边界是三个独立 DOM 输出；分组边界也作为
  列表的 `aria-describedby` 说明。
- **隐藏页面**：`visibilitychange` 清除待播内容，返回后只接受新的稳定快照，不补播。
- **切换目标不丢件**：目标变化时先显式播报旧目标的未处理快照（标记
  `target-switch`），再发布新目标结果。
- **后台数据增量更新**：行节点按 ID 复用，只更新变化行；摘要、焦点和播报区不重建。

主要实现位于：

- `web/js/announcer.js`：稳定窗口、过期 token、隐藏页面和切目标保留。
- `web/js/list-model.js`：排序、筛选、原始顺序、焦点与摘要快照。
- `web/js/row-patch.js`：按键行 diff 与节点复用。
- `web/js/app.js`：页面事件、播报落点、样例核对与后台增量演示。

## Go 样例接口

```text
GET /api/accessibility/sort-results
GET /api/accessible-sort-results   （同义别名）
```

参数：

| 参数 | 值 |
| --- | --- |
| `sort` | `manual`、`title`、`status`、`updated` |
| `direction` | `asc`、`desc` |
| `filter` | `all`、`available`、`review`、`archived`、`selected` |
| `search` | 标题、状态或分组子串 |
| `selected` | 逗号分隔的条目 ID；空值表示“未选择任何项” |
| `focus` | 当前焦点条目 ID |
| `cancel` | `1` 时强制恢复原始顺序 |
| `delay_ms` | 可选，0–2000，用于联调响应时间 |

响应分别给出 `resultCount`、`selectedCount`、`groupBoundaries`、`focus` 和
`announcement`。`sampleToken` 由规范化查询与结果内容生成，同一查询可重复核对；
`responseTimeMs` 与 `X-Response-Time-Ms` 保留实际响应耗时。

```bash
curl -s 'http://127.0.0.1:8080/api/accessibility/sort-results?sort=title&focus=a11y-03' \
  | jq '{sampleToken,resultCount,selectedCount,groupBoundaries,focus,responseTimeMs}'
```

## 演示步骤

1. 连续快速切换排序、方向、状态筛选或输入搜索词。
2. 等待稳定窗口结束：只出现一条包含最终数量和当前焦点位置的播报。
3. 在摘要出现前点击“取消排序”：旧摘要作废，按原始顺序播报当前焦点。
4. 切换“可访问目标”：旧目标尚未处理的播报会带 `target-switch` 标记保留。
5. 点击“模拟后台单行更新”：只有对应行及其计数发生更新，列表不会整体重建。
6. 隐藏页面后返回：隐藏期间不积累、也不补播旧摘要。
