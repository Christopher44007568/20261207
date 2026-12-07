#!/usr/bin/env bash
# End-to-end replay for the pagination cache version manager.
# Usage:
#   go run . -addr :8080 &
#   bash scripts/replay.sh
# Override target with: BASE=http://127.0.0.1:8080 BIZ=order-page bash scripts/replay.sh
set -u

BASE="${BASE:-http://127.0.0.1:8080}"
BIZ="${BIZ:-order-page}"
PS=5
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILED=0
PASS=0

say() { printf '\n== %s ==\n' "$1"; }

# ok <json-file> <jq-expression> <description>
ok() {
  local file="$1" expr="$2" desc="$3"
  if jq -e "$expr" "$file" >/dev/null 2>&1; then
    printf '  PASS  %s\n' "$desc"; PASS=$((PASS+1))
  else
    printf '  FAIL  %s\n' "$desc"
    jq . "$file" 2>/dev/null | head -24 | sed 's/^/        /'
    FAILED=1
  fi
}

# http <method> <path> <out-file> [json-body]
http() {
  local method="$1" path="$2" out="$3" body="${4:-}"
  if [ -n "$body" ]; then
    curl -sS -X "$method" -H 'Content-Type: application/json' -d "$body" \
      -o "$out" -w '%{http_code}' "$BASE$path"
  else
    curl -sS -X "$method" -o "$out" -w '%{http_code}' "$BASE$path"
  fi
}

code() { curl -sS -o /dev/null -w '%{http_code}' "$@"; }

say "0. 健康检查与业务标识样例 ($BASE, biz=$BIZ)"
http GET /healthz "$TMP/health.json" > "$TMP/code"
[ "$(cat "$TMP/code")" = "200" ] && ok "$TMP/health.json" '.ok == true' 'healthz 200' || { echo '  FAIL healthz'; FAILED=1; }
http GET /api/biz "$TMP/biz.json" > "$TMP/code"
ok "$TMP/biz.json" "[.biz[].bizId] | index(\"$BIZ\") != null" "业务列表包含 $BIZ"
http GET "/api/samples/$BIZ" "$TMP/sample.json" > "$TMP/code"
ok "$TMP/sample.json" '.bizId == "'"$BIZ"'" and .currentVersion == 3' '按业务标识返回完整回放样例（v3）'

say "1. 回放起点重置到数据版本 v1"
http POST /api/versions/reset "$TMP/reset.json" "{\"bizId\":\"$BIZ\",\"version\":1}" > "$TMP/code"
ok "$TMP/reset.json" '.reset == true and .version == 1' '场景重置为 v1 并清空该业务缓存'

say "2. 首次访问第 1 页：回源并写入带版本/过期时间的缓存"
curl -sS -G "$BASE/api/pages" --data-urlencode "biz=$BIZ" --data-urlencode 'page=1' \
  --data-urlencode "page_size=$PS" -o "$TMP/p1-v1.json"
ok "$TMP/p1-v1.json" '.cache.hit == false and .cache.servedFrom == "origin"' '首次访问回源'
ok "$TMP/p1-v1.json" '.page.dataVersion == 1' '缓存页记录数据版本 v1'
ok "$TMP/p1-v1.json" '.page.records[0].id == "O-1001" and .page.records[0].fields.status == "paid"' 'v1 首页首条 O-1001=paid'
ok "$TMP/p1-v1.json" '.cache.expiresAt != null' '缓存条目带过期时间'

say "3. 再次回到第 1 页：优先显示缓存且为新鲜"
curl -sS -G "$BASE/api/pages" --data-urlencode "biz=$BIZ" --data-urlencode 'page=1' \
  --data-urlencode "page_size=$PS" -o "$TMP/p1-cache.json"
ok "$TMP/p1-cache.json" '.cache.hit == true and .cache.servedFrom == "cache"' '回溯命中缓存'
ok "$TMP/p1-cache.json" '.cache.state == "fresh" and .cache.updateAvailable == false' 'TTL 与版本均未变化时为 fresh'

say "4. 数据版本推进到 v2，只声明失效第 1 页"
ADV_BODY="$(jq -nc --arg b "$BIZ" --argjson ps "$PS" '{bizId:$b,version:2,affected:[{page:1,pageSize:$ps}]}')"
http POST /api/versions/advance "$TMP/advance.json" "$ADV_BODY" > "$TMP/code"
ok "$TMP/advance.json" '.markedPages == 1 and (.markedKeys | length == 1)' '只失效受影响的 1 个页作用域'

say "5. 回到已访问的第 1 页：先显示旧缓存并提示可能有新版本，旧页不被混入"
curl -sS -G "$BASE/api/pages" --data-urlencode "biz=$BIZ" --data-urlencode 'page=1' \
  --data-urlencode "page_size=$PS" -o "$TMP/p1-stale.json"
ok "$TMP/p1-stale.json" '.cache.hit == true and .cache.updateAvailable == true' '缓存优先 + 新版本提示'
ok "$TMP/p1-stale.json" '.cache.cachedDataVersion == 1 and .page.dataVersion == 1' '展示的仍是 v1 缓存页'
ok "$TMP/p1-stale.json" '.page.records[0].fields.status == "paid"' '旧页保持 v1 内容（O-1001 仍 paid），未混入 v2'

say "6. 显式重新校验：生成独立 v2 修订，旧修订保留"
curl -sS -G "$BASE/api/pages" --data-urlencode "biz=$BIZ" --data-urlencode 'page=1' \
  --data-urlencode "page_size=$PS" --data-urlencode 'revalidate=1' -o "$TMP/p1-v2.json"
ok "$TMP/p1-v2.json" '.page.dataVersion == 2 and .page.records[0].fields.status == "shipped"' '新修订为 v2（O-1001=shipped）'
ok "$TMP/p1-v2.json" '.cache.revision == 2' '同一页键产生第 2 个修订'
curl -sS -G "$BASE/api/pages" --data-urlencode "biz=$BIZ" --data-urlencode 'page=1' \
  --data-urlencode "page_size=$PS" -o "$TMP/p1-current.json"
ok "$TMP/p1-current.json" '.cache.revision == 2 and .cache.updateAvailable == false' '之后访问命中 v2 新缓存'
http GET /api/cache "$TMP/cache.json" > "$TMP/code"
ok "$TMP/cache.json" '[.entries[] | select(.key | contains("||p1|s'"$PS"'")) | .revisionCount][0] == 2' '缓存中保留 v1/v2 两个修订'

say "7. 筛选变化只影响相关筛选页"
curl -sS -G "$BASE/api/pages" --data-urlencode "biz=$BIZ" --data-urlencode 'page=1' \
  --data-urlencode "page_size=$PS" --data-urlencode 'filter={"status":"paid"}' -o "$TMP/filter-paid.json"
ok "$TMP/filter-paid.json" '.page.total == 5 and (.page.records | length == 5)' 'v2 下 status=paid 共 5 条'
ok "$TMP/filter-paid.json" '[.page.records[].fields.status] | all(. == "paid")' '筛选结果全部满足条件'
FILTER_KEY='{"status":"paid"}'
INV_BODY="$(jq -nc --arg b "$BIZ" --arg fk "$FILTER_KEY" '{selector:{bizId:$b,filterKey:$fk},reason:"filter_changed"}')"
http POST /api/cache/invalidate "$TMP/filter-invalidate.json" "$INV_BODY" > "$TMP/code"
ok "$TMP/filter-invalidate.json" '.markedEntries == 1' '按筛选作用域只标记 1 个页'
http GET /api/cache "$TMP/cache2.json" > "$TMP/code"
ok "$TMP/cache2.json" '[.entries[] | select(.filterKey == "{\"status\":\"paid\"}") | .stale] | length == 1' 'paid 筛选页已失效'
ok "$TMP/cache2.json" '[.entries[] | select(.filterKey == "" and .page == 1) | .stale] | all(. == false)' '无筛选第 1 页不受筛选失效影响'

say "8. 旧检查点回退：只隐藏不符合条件的记录，缓存不删除"
CP_BODY="$(jq -nc --arg b "$BIZ" '{bizId:$b,name:"回放检查点·已支付 v1",conditions:{status:"paid"},dataVersion:1}')"
http POST /api/checkpoints "$TMP/cp.json" "$CP_BODY" > "$TMP/code"
CP_ID="$(jq -r '.checkpoint.id' "$TMP/cp.json")"
http POST "/api/checkpoints/$CP_ID/rollback" "$TMP/cp-rollback.json" '{}' > "$TMP/code"
ok "$TMP/cp-rollback.json" '.rolledBack == true' '检查点已回退为活动视图'
curl -sS -G "$BASE/api/pages" --data-urlencode "biz=$BIZ" --data-urlencode 'page=1' \
  --data-urlencode "page_size=$PS" -o "$TMP/cp-page.json"
ok "$TMP/cp-page.json" '.view.visibleCount == 2 and .view.hiddenCount == 3' 'v1 首页 5 条中仅 2 条满足 paid，隐藏 3 条'
ok "$TMP/cp-page.json" '.page.records | map(.id) == ["O-1001","O-1003"]' '可见记录恰为 O-1001/O-1003'
ok "$TMP/cp-page.json" '[.view.hidden[].id] | sort == ["O-1002","O-1004","O-1005"]' '被隐藏记录可追踪'
http POST /api/checkpoints/clear "$TMP/cp-clear.json" "{\"bizId\":\"$BIZ\"}" > "$TMP/code"
curl -sS -G "$BASE/api/pages" --data-urlencode "biz=$BIZ" --data-urlencode 'page=1' \
  --data-urlencode "page_size=$PS" -o "$TMP/no-cp.json"
ok "$TMP/no-cp.json" '.view == null and (.page.records | length == 5) and .page.records[0].fields.status == "shipped"' '取消检查点后恢复完整 v2 页，缓存未被删除'

say "9. 保存当前页草稿 → 清空缓存 → 草稿仍在"
DRAFT_BODY="$(jq -nc --arg b "$BIZ" '{bizId:$b,page:2,content:"回放草稿：待确认的分页备注"}')"
http PUT /api/drafts "$TMP/draft-save.json" "$DRAFT_BODY" > "$TMP/code"
ok "$TMP/draft-save.json" '.draft.content == "回放草稿：待确认的分页备注"' '草稿已保存'
http POST /api/cache/clear "$TMP/clear.json" "{\"bizId\":\"$BIZ\"}" > "$TMP/code"
ok "$TMP/clear.json" '.result.removedSlots >= 1 and .result.draftsPreserved >= 1' '清缓存移除页缓存并保留草稿计数'
curl -sS -G "$BASE/api/drafts" --data-urlencode "biz=$BIZ" --data-urlencode 'page=2' -o "$TMP/draft-get.json"
ok "$TMP/draft-get.json" '.draft.content == "回放草稿：待确认的分页备注"' '清缓存后当前页草稿仍可读取'

say "10. 批量处理多条缓存版本记录：回执到达前保持未确认"
BATCH_BODY="$(jq -nc --arg b "$BIZ" --slurpfile recs "$TMP/sample.json" '
  {bizId:$b, records: $recs[0].batchRecords[0:3]}')"
http POST /api/batches "$TMP/batch.json" "$BATCH_BODY" > "$TMP/code"
ok "$TMP/batch.json" '.batch.status == "pending" and (.batch.items | length == 3)' '批次创建即为 pending，含 3 条版本记录'
ok "$TMP/batch.json" '[.batch.items[].status] | all(. == "pending")' '回执前每条记录均未确认'
BATCH_ID="$(jq -r '.batch.id' "$TMP/batch.json")"
http GET "/api/batches/$BATCH_ID" "$TMP/batch-get.json" > "$TMP/code"
ok "$TMP/batch-get.json" '.batch.status == "pending"' '提交回执到达前查询仍为未确认'
RECEIPT="receipt-replay-$(date +%s)"
http POST "/api/batches/$BATCH_ID/receipt" "$TMP/batch-ok.json" "$(jq -nc --arg r "$RECEIPT" '{receiptId:$r}')" > "$TMP/code"
ok "$TMP/batch-ok.json" '.batch.status == "confirmed" and .batch.receiptId == "'"$RECEIPT"'"' '回执到达后整批确认'
ok "$TMP/batch-ok.json" '[.batch.items[].status] | all(. == "confirmed")' '批次内全部版本记录转为 confirmed'

say "11. 错误路径"
STATUS="$(code -G "$BASE/api/pages")"
[ "$STATUS" = "400" ] && printf '  PASS  缺少 biz 返回 400\n' && PASS=$((PASS+1)) || { printf '  FAIL  缺少 biz 应 400，实际 %s\n' "$STATUS"; FAILED=1; }
STATUS="$(code "$BASE/api/samples/does-not-exist")"
[ "$STATUS" = "404" ] && printf '  PASS  未知业务标识返回 404\n' && PASS=$((PASS+1)) || { printf '  FAIL  未知 biz 应 404，实际 %s\n' "$STATUS"; FAILED=1; }

echo
echo "----------------------------------------"
echo "Replay checks passed: $PASS"
if [ "$FAILED" -ne 0 ]; then
  echo "REPLAY RESULT: FAILED"
  exit 1
fi
echo "REPLAY RESULT: OK"
