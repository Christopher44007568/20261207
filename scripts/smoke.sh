#!/usr/bin/env bash
# End-to-end HTTP smoke for the Go data service + Node core tests.
# Starts the built server on an auto-selected loopback port, exercises the
# version/import/gate/run flow, then stops it.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
ADDR="127.0.0.1:${PORT}"
TMP_DATA="$(mktemp -d)"
trap 'kill "${SERVER_PID:-}" 2>/dev/null || true; rm -rf "$TMP_DATA"' EXIT

echo "[smoke] build..."
go build -o "$ROOT/bin/slot-debugger" .

echo "[smoke] start server on http://$ADDR"
"$ROOT/bin/slot-debugger" -addr "$ADDR" -data "$TMP_DATA" >"$TMP_DATA/server.log" 2>&1 &
SERVER_PID=$!

for i in $(seq 1 50); do
  if curl -fsS "http://$ADDR/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done

curl -fsS "http://$ADDR/api/health" | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d["ok"] and d["localOnly"] and d["schemaVersion"]==2, d; print("[smoke] health ok")'

curl -fsS "http://$ADDR/api/version/compare?a=1&b=2" | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d["relation"]=="older" and d["compatible"], d; print("[smoke] version compare v1->v2 ok")'

curl -fsS "http://$ADDR/api/fixtures/old-v1" > "$TMP_DATA/old.json"
IMP=$(curl -fsS -X POST "http://$ADDR/api/imports" -H 'Content-Type: application/json' --data-binary "@$TMP_DATA/old.json")
echo "$IMP" | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d["import"]["importId"]=="IMP-0001", d; assert d["versionCheck"]["from"]==1 and d["versionCheck"]["to"]==2; print("[smoke] import + migration ok:", d["import"]["importId"])'

IMPORT_ID=$(echo "$IMP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["import"]["importId"])')
GATE=$(curl -fsS -X POST "http://$ADDR/api/tasks/prepare-rerun" -H 'Content-Type: application/json' -d "{\"importId\":\"$IMPORT_ID\"}")
echo "$GATE" | python3 -c 'import sys,json,re; d=json.load(sys.stdin); assert re.match(r"^SBD-\d{8}-\d{4}$", d["taskNo"]), d; assert d["gate"]=="new_task_number_and_version_verified"; assert d["versionCheck"]["from"]==1 and d["versionCheck"]["migrated"] is True; print("[smoke] rerun gate new task:", d["taskNo"])'

TASK_NO=$(echo "$GATE" | python3 -c 'import sys,json; print(json.load(sys.stdin)["taskNo"])')
curl -fsS -X POST "http://$ADDR/api/tasks/$TASK_NO/runs" -H 'Content-Type: application/json' \
  -d '{"replay":{"order":["L-host","L-slot","L-target"],"steps":9,"executed":7,"skipped":0,"summary":"smoke"}}' \
  | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d["run"]["runId"]=="RUN-0001", d; print("[smoke] run persisted ok")'

node --test "$ROOT/tests/path-model.test.js" >/dev/null
echo "[smoke] node core tests ok"
echo "SMOKE_OK"
