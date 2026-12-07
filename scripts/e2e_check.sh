#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-39488}"
FAIL_PORT="$((PORT + 1))"
BIN="/tmp/cachepreview-e2e-$$"

echo "== Go tests =="
go -C "$ROOT" test ./... -count=1

echo "== Build =="
go -C "$ROOT" build -o "$BIN" ./cmd/cachepreviewd

"$BIN" -addr "127.0.0.1:${PORT}" -web "$ROOT/web" &
NORMAL_PID=$!
"$BIN" -addr "127.0.0.1:${FAIL_PORT}" -web "$ROOT/web" -inject-fail-on log-1 &
FAIL_PID=$!

cleanup() {
  kill "$NORMAL_PID" "$FAIL_PID" 2>/dev/null || true
  wait "$NORMAL_PID" "$FAIL_PID" 2>/dev/null || true
  rm -f "$BIN"
}
trap cleanup EXIT

for _ in $(seq 1 50); do
  if curl -fsS "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done

python3 - "$PORT" "$FAIL_PORT" <<'PY'
import json
import sys
import urllib.error
import urllib.request

normal_port, fail_port = sys.argv[1], sys.argv[2]


def request(port, method, path, body=None):
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}",
        data=data,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as response:
            raw = response.read().decode()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode()
        return exc.code, json.loads(raw) if raw else None


code, health = request(normal_port, "GET", "/healthz")
assert code == 200 and health["ok"] is True

code, preview = request(normal_port, "POST", "/api/previews")
assert code == 201 and preview["ok"] is True
pid = preview["data"]["previewId"]
by_id = {item["id"]: item for item in preview["data"]["entries"]}
assert len(preview["data"]["categories"]) == 4
assert by_id["team-manual"]["status"] == "shared_copy"

selection = [
    "doc-1", "team-manual", "log-1", "draft-1",
    "doc-inuse", "doc-shared", "thumb-shared",
]
code, selected = request(
    normal_port, "PUT", f"/api/previews/{pid}/selection", {"selection": selection}
)
assert code == 200 and selected["ok"] is True
summary = selected["data"]["selectionSummary"]
assert summary["selectedCount"] == 4
assert summary["reclaimableBytes"] == 5_838_000
assert set(summary["blockedIds"]) == {"doc-inuse", "doc-shared", "thumb-shared"}
assert summary["removableCopyIds"] == ["team-manual-free-copy"]

code, executed = request(normal_port, "POST", f"/api/previews/{pid}/execute")
assert code == 200 and executed["data"]["status"] == "succeeded"
assert executed["data"]["reclaimedBytes"] == 5_838_000
assert "team-manual-free-copy" in executed["data"]["removedIds"]

code, rescanned = request(normal_port, "POST", "/api/previews")
remaining = {item["id"]: item for item in rescanned["data"]["entries"]}
assert "doc-1" not in remaining and "log-1" not in remaining and "draft-1" not in remaining
team = remaining["team-manual"]
assert len(team["copies"]) == 1 and team["copies"][0]["id"] == "team-manual-used-copy"

code, stale = request(normal_port, "POST", f"/api/previews/{pid}/stale")
assert code == 200 and stale["status"] == "stale"
code, missing = request(normal_port, "GET", f"/api/previews/{pid}")
assert code == 410 and missing["error"]["code"] == "stale_preview"

legacy = {
    "schemaVersion": 1,
    "previewId": "pv-e2e-legacy",
    "items": [
        {"id": "doc", "type": "document", "bytes": 123, "offlineFeature": "文档"},
        {"id": "shared", "type": "thumbnail", "bytes": 9, "sharedRefs": ["a", "b"]},
        {"id": "used", "type": "draft", "bytes": 7, "activeRefs": ["composer"]},
    ],
    "checked": ["doc", "shared", "used"],
}
code, imported = request(normal_port, "POST", "/api/imports", {"payload": legacy})
assert code == 201 and imported["data"]["status"] == "imported"
assert imported["data"]["selection"] == ["doc"]
assert imported["data"]["selectionSummary"]["blockedIds"] == ["shared", "used"]

code, failed_scan = request(fail_port, "POST", "/api/previews")
fail_pid = failed_scan["data"]["previewId"]
request(
    fail_port, "PUT", f"/api/previews/{fail_pid}/selection",
    {"selection": ["doc-1", "log-1"]},
)
code, failed = request(fail_port, "POST", f"/api/previews/{fail_pid}/execute")
assert code == 409 and failed["status"] == "rolled_back"
report = failed["data"]
assert report["rolledBack"] is True and report["failure"]["indexRestored"] is True
assert report["failure"]["failedEntryId"] == "log-1"
code, restored = request(fail_port, "POST", "/api/previews")
assert len(restored["data"]["entries"]) == 12

print("E2E CHECKS PASSED")
PY

echo "All cache preview e2e checks passed."
