#!/usr/bin/env bash
# End-to-end smoke test: starts the Go server and verifies every required
# behavior over real HTTP. Repeatable thanks to the fixed simulator seed.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="$(python3 -c "import socket;s=socket.socket();s.bind(('127.0.0.1',0));print(s.getsockname()[1]);s.close()")"
BASE="http://127.0.0.1:${PORT}"

go build -o "${ROOT}/bin/slot-server" "${ROOT}/cmd/server"
"${ROOT}/bin/slot-server" -addr "127.0.0.1:${PORT}" -web "${ROOT}/web" \
  > /tmp/slot-smoke.log 2>&1 &
SERVER_PID=$!
trap 'kill ${SERVER_PID} 2>/dev/null || true' EXIT

for _ in $(seq 1 30); do
  curl -s --noproxy '*' "${BASE}/api/slots" >/dev/null 2>&1 && break
  sleep 0.2
done

fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
jq_get() { jq -r "$1"; }

curl -s --noproxy '*' "${BASE}/" | grep -q '<slot-host' || fail "index page missing slot-host"

SNAP="$(curl -s --noproxy '*' "${BASE}/api/snapshot")"
echo "${SNAP}" | jq -e '.skipped | length == 2' >/dev/null || fail "expected 2 skipped items"
echo "${SNAP}" | jq -e '.to_repair | length == 1' >/dev/null || fail "expected 1 duplicate in repair"
echo "${SNAP}" | jq -e '.views | length == 2 and .[0].revision == .[1].revision' >/dev/null \
  || fail "views not synchronized"
echo "${SNAP}" | jq -e '[.skipped[] | select(.reason != null and .source != null)] | length == 2' \
  >/dev/null || fail "skipped items lost reason/source"

HEADER_ID="$(echo "${SNAP}" | jq -r '.active.header.entry_id')"
REPLAY="$(curl -s --noproxy '*' -X POST "${BASE}/api/replay" \
  -H 'Content-Type: application/json' \
  -d "{\"entry_id\":\"${HEADER_ID}\",\"slot_name\":\"header\",\"kind\":\"upsert\",\"content\":\"stale\",\"layer\":1,\"version\":1,\"at\":1}")"
echo "${REPLAY}" | jq -e --arg id "${HEADER_ID}" \
  '.snapshot.active.header.entry_id == $id and .status == "replayed"' >/dev/null \
  || fail "late replay overwrote the final confirmation"

REPAIR_ID="$(echo "${SNAP}" | jq -r '.to_repair[0].entry_id')"
curl -s --noproxy '*' -X POST "${BASE}/api/repair/${REPAIR_ID}" \
  | jq -e --arg id "${REPAIR_ID}" '.active.header.entry_id == $id' >/dev/null \
  || fail "repair resolution failed"

SIM="$(curl -s --noproxy '*' -X POST "${BASE}/api/simulate" \
  -H 'Content-Type: application/json' -d '{"n":3}')"
echo "${SIM}" | jq -e '.entries[0].entry_id and .entries[0].slot_name and .entries[0].source' \
  >/dev/null || fail "simulator missing contract fields"

timeout 2 curl -s --noproxy '*' -N "${BASE}/api/stream" > /tmp/slot-sse.out || true
head -1 /tmp/slot-sse.out | grep -q 'event: snapshot' \
  || fail "SSE stream did not deliver a snapshot"

echo "SMOKE OK: slot fallback manager end-to-end behavior verified on ${BASE}"
