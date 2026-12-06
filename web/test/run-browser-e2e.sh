#!/usr/bin/env bash
# Starts the Go server, runs the dependency-free headless Chromium E2E,
# and always tears the server down afterwards.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')"
ADDR="127.0.0.1:${PORT}"

cd "$ROOT"
go build -o /tmp/themedev-e2e ./cmd/themedev
/tmp/themedev-e2e -addr "$ADDR" &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT

for _ in $(seq 1 30); do
  if curl -sf "http://$ADDR/api/theme" >/dev/null; then
    break
  fi
  sleep 0.2
done

THEMEDEV_URL="http://$ADDR" node "$ROOT/web/test/browser-e2e.mjs"
