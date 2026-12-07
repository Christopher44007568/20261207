#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE="$ROOT/.cache"
BINARY="$CACHE/component-state-server"

mkdir -p "$CACHE"
cd "$ROOT"
go build -o "$BINARY" ./cmd/component-state-server
exec "$BINARY"
