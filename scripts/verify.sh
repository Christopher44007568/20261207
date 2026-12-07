#!/usr/bin/env bash
# Full local verification for 大表格滚动性能守卫:
# gofmt, go vet, go test, node tests, build, then a black-box HTTP smoke
# against a freshly built server on an ephemeral port with a temp state dir.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "== [1/6] gofmt =="
UNFORMATTED="$(gofmt -l .)"
if [ -n "$UNFORMATTED" ]; then
  echo "gofmt needs formatting:"
  echo "$UNFORMATTED"
  exit 1
fi
echo "gofmt clean"

echo "== [2/6] go vet =="
go vet ./...

echo "== [3/6] go test =="
go test ./... -count=1

echo "== [4/6] node --test =="
node --test

echo "== [5/6] go build =="
mkdir -p bin
go build -o bin/tableguard ./cmd/tableguard

echo "== [6/6] http smoke =="
PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
STATE_DIR="$(mktemp -d)"
LOG_FILE="$STATE_DIR/server.log"
ADDR="127.0.0.1:${PORT}"
./bin/tableguard -addr ":${PORT}" -state-dir "$STATE_DIR" >"$LOG_FILE" 2>&1 &
SERVER_PID=$!
cleanup() {
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  rm -rf "$STATE_DIR"
}
trap cleanup EXIT

READY=0
for _ in $(seq 1 60); do
  if curl -fsS "http://${ADDR}/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "server exited early; log:"
    cat "$LOG_FILE"
    exit 1
  fi
  sleep 0.1
done
if [ "$READY" -ne 1 ]; then
  echo "server did not become ready; log:"
  cat "$LOG_FILE"
  exit 1
fi

node scripts/smoke.mjs "http://${ADDR}"
echo "VERIFY ALL GREEN"
