#!/usr/bin/env bash
# Build and run the slot event bubble debugger on a loopback address.
# A free port is chosen automatically unless PORT (or SLOT_DEBUG_ADDR) is set.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ -n "${SLOT_DEBUG_ADDR:-}" ]; then
  ADDR="$SLOT_DEBUG_ADDR"
elif [ -n "${PORT:-}" ]; then
  ADDR="127.0.0.1:${PORT}"
else
  PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
  ADDR="127.0.0.1:${PORT}"
fi

DATA_DIR="${SLOT_DEBUG_DATA:-$ROOT/data}"
mkdir -p "$(dirname "$DATA_DIR")" "$ROOT/bin"

echo "[run-server] building..."
go build -o "$ROOT/bin/slot-debugger" .
echo "[run-server] 插槽事件冒泡调试器 → http://$ADDR  (data: $DATA_DIR)"
exec "$ROOT/bin/slot-debugger" -addr "$ADDR" -data "$DATA_DIR" "$@"
