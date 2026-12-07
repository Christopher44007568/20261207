#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-8097}"
BASE="http://127.0.0.1:${PORT}"
LOG="$(mktemp)"

go run ./cmd/feedservice -addr ":${PORT}" >"${LOG}" 2>&1 &
SERVER_PID=$!
cleanup() {
  kill "${SERVER_PID}" 2>/dev/null || true
  wait "${SERVER_PID}" 2>/dev/null || true
  rm -f "${LOG}"
}
trap cleanup EXIT

for _ in $(seq 1 50); do
  if curl -fsS "${BASE}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done

curl -fsS "${BASE}/api/health" | grep -q '"ok":true'
curl -fsS "${BASE}/api/feed?target=following&request_id=smoke-1" \
  | grep -q '"requestId":"smoke-1"'
curl -fsS "${BASE}/api/targets" | grep -q '"following"'

STATUS="$(curl -sS -o /dev/null -w '%{http_code}' "${BASE}/api/feed?target=following")"
test "${STATUS}" = "400"

STATUS="$(curl -sS -o /dev/null -w '%{http_code}' "${BASE}/api/feed?target=unknown&request_id=smoke-2")"
test "${STATUS}" = "422"

curl -fsS "${BASE}/" | grep -q '下拉刷新协调器'
echo "smoke ok: ${BASE}"
