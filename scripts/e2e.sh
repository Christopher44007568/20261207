#!/usr/bin/env bash
# Build the Go service, start it on an auto-selected loopback port with a
# fresh data directory, run the Playwright e2e smoke, then stop the server.
#
# Requires Node + Playwright (the script falls back to the shared
# /home/hj/pwtest install when the project has no node_modules).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
ADDR="127.0.0.1:${PORT}"
TMP_DATA="$(mktemp -d)"
trap 'kill "${SERVER_PID:-}" 2>/dev/null || true; rm -rf "$TMP_DATA"' EXIT

echo "[e2e] build..."
go build -o "$ROOT/bin/slot-debugger" .

echo "[e2e] start embedded server on http://$ADDR"
"$ROOT/bin/slot-debugger" -addr "$ADDR" -data "$TMP_DATA" >"$TMP_DATA/server.log" 2>&1 &
SERVER_PID=$!

for i in $(seq 1 50); do
  if curl -fsS "http://$ADDR/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done

BASE_URL="http://$ADDR" node "$ROOT/tests/e2e-smoke.mjs"
echo "E2E_SH_OK"
