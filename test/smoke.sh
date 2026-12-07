#!/usr/bin/env bash
# 端到端冒烟脚本：启动 Go 测试端点，验证可复现样例、提交校验原因、历史与静态资源。
# 用法: ./test/smoke.sh [addr]
set -euo pipefail

ADDR="${1:-127.0.0.1:18099}"
BASE="http://${ADDR}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

cd "$ROOT"
go build -o /tmp/tagcontrol-smoke ./server
/tmp/tagcontrol-smoke -addr "$ADDR" -web web >/tmp/tagcontrol-smoke.log 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT

for _ in $(seq 1 30); do
  curl -sf "$BASE/api/health" >/dev/null && break
  sleep 0.2
done

# 确认是本脚本启动的进程在服务（避免端口被占用时打到其他服务）
curl -sf "$BASE/api/health" | grep -q '"status":"ok"' || {
  echo "服务未正常启动，日志:" >&2
  cat /tmp/tagcontrol-smoke.log >&2
  exit 1
}

fail() { echo "FAIL: $*" >&2; exit 1; }

curl -sf "$BASE/api/health" | grep -q '"ok"' || fail "健康检查异常"

S1=$(curl -s "$BASE/api/sample")
S2=$(curl -s "$BASE/api/sample")
[ "$S1" = "$S2" ] || fail "样例不可复现"
echo "$S1" | grep -q 'tag-control-20261207' || fail "样例缺少固定种子"

OK=$(curl -s -X POST "$BASE/api/submit" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data "title=冒烟文章&tags=go,form,ime&locked_tags=归档,历史")
echo "$OK" | grep -q '"ok":true' || fail "有效提交被拒绝: $OK"
echo "$OK" | grep -q '归档' || fail "禁用控件的历史值未入库"

BAD=$(curl -s -w '\n%{http_code}' -X POST "$BASE/api/submit" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data "title=冒烟文章&tags=bad tag!")
echo "$BAD" | grep -q '422' || fail "无效标签未返回 422"
echo "$BAD" | grep -q '无效标签' || fail "无效标签未给出原因"

EMPTY=$(curl -s -w '\n%{http_code}' -X POST "$BASE/api/submit" \
  -H "Content-Type: application/x-www-form-urlencoded" --data "title=冒烟文章&tags=")
echo "$EMPTY" | grep -q '422' || fail "空标签未被拦截"

curl -sf "$BASE/api/history" | grep -q 'sub-0001' || fail "提交历史丢失"
curl -sf "$BASE/" >/dev/null || fail "演示页面不可访问"
curl -sf "$BASE/js/tag-input.js" >/dev/null || fail "控件模块不可访问"

echo "SMOKE OK: 样例可复现、无效值被拦截且有原因、历史保留、静态资源正常"
