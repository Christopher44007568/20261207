#!/usr/bin/env bash
# Boots the Go stub and exercises the versioned API + embedded UI.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${SMOKE_PORT:-$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')}"
BASE="http://127.0.0.1:${PORT}"

cd "$ROOT"
go build -o /tmp/snapreader-smoke ./cmd/snapreader
/tmp/snapreader-smoke -addr "127.0.0.1:${PORT}" &
SERVER_PID=$!
trap 'kill "${SERVER_PID}" 2>/dev/null || true' EXIT

for _ in $(seq 1 20); do
	curl -sf "${BASE}/api/health" >/dev/null && break
	sleep 0.2
done

echo "== versions =="
curl -sf "${BASE}/api/versions" | tee /dev/stderr | grep -q '"v1"'
curl -sf "${BASE}/api/versions" | grep -q '"v2"'

echo "== v1 legacy shape =="
V1="$(curl -sf "${BASE}/api/boundaries?version=v1&count=5")"
echo "${V1}" | grep -q 'snap-boundaries/v1'
! echo "${V1}" | grep -q '"targets"'

echo "== v2 margin/padding targets =="
V2="$(curl -sf "${BASE}/api/boundaries?version=v2&count=5")"
echo "${V2}" | grep -q 'snap-boundaries/v2'
echo "${V2}" | grep -q '"x":288'

echo "== bad version rejected =="
code="$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/boundaries?version=v9")"
test "${code}" = "400"

echo "== embedded UI =="
test "$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/")" = "200"
test "$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/js/engine.js")" = "200"

echo "smoke OK"
