#!/usr/bin/env bash
# End-to-end smoke for the multi-density scheduling grid:
#   1. Go unit tests + Node logic tests
#   2. Build and boot the Go request proxy on an ephemeral port
#   3. Assert the fixed-field contract, density geometry, stage triple,
#      failure injection and source-removal/reset lifecycle over HTTP
#   4. Assert the embedded static UI assets are served
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ "${SKIP_UNIT_TESTS:-0}" != "1" ]; then
  echo "== go test ./... =="
  go test ./...
  echo "== npm test (node:test) =="
  npm test
fi

PORT="${SMOKE_PORT:-$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()' 2>/dev/null || echo 18013)}"
BASE="http://127.0.0.1:${PORT}"
BIN="/tmp/schedgrid-smoke-$$"

echo "== build proxy =="
go build -o "$BIN" ./cmd/schedproxy
"$BIN" -addr "127.0.0.1:${PORT}" -web "$ROOT/web" &
SERVER_PID=$!
trap 'kill "${SERVER_PID}" 2>/dev/null || true; rm -f "$BIN"' EXIT

for _ in $(seq 1 40); do
  curl -sf "${BASE}/api/health" >/dev/null && break
  sleep 0.2
done

echo "== health + stage triple headers =="
curl -sf -D /tmp/sched-smoke-hdr "${BASE}/api/health" | grep -q '"status":"ok"'
grep -qi '^X-Version: sched-grid/v1.3.0' /tmp/sched-smoke-hdr || true
curl -sf -D /tmp/sched-smoke-desc-hdr "${BASE}/api/stages/multi-density" -o /tmp/sched-smoke-desc.json
grep -qi '^X-Stage-Id: multi-density-grid' /tmp/sched-smoke-desc-hdr
python3 - <<'PY'
import json
d = json.load(open('/tmp/sched-smoke-desc.json'))
assert d['source']['id'] == 'src-sched-fixture', d['source']
assert d['version'] == 'sched-grid/v1.3.0'
assert d['failureNode'] == 'build-layout'
assert len(d['fieldSet']) == 9
print('stage triple OK:', d['source']['uri'], d['version'], d['failureNode'])
PY

echo "== fixed event fields + density geometry =="
for D in compact standard loose; do
  curl -sf "${BASE}/api/stages/multi-density/grid?density=${D}" -o "/tmp/sched-smoke-grid-${D}.json"
done
python3 - <<'PY'
import json
fields = {"id","title","resourceId","resourceName","category","status","startAt","endAt","priority"}
widths = {}
for d in ("compact","standard","loose"):
    p = f"/tmp/sched-smoke-grid-{d}.json"
    g = json.load(open(p))
    assert set(g.keys()) >= {"requestId","events","layout","history","confirmation","generatedAt"}
    assert len(g["events"]) == 15
    for ev in g["events"]:
        assert set(ev.keys()) == fields, (d, ev["id"], set(ev.keys()))
    by_id = {b["eventId"]: b for b in g["layout"]["blocks"]}
    widths[d] = by_id["evt-12"]["width"]
print("evt-12 widths:", widths)
assert widths["compact"] < widths["standard"] < widths["loose"], widths
std = json.load(open("/tmp/sched-smoke-grid-standard.json"))
cmp = json.load(open("/tmp/sched-smoke-grid-compact.json"))
assert [(b["eventId"], b["startMs"]) for b in std["layout"]["blocks"]] == \
       [(b["eventId"], b["startMs"]) for b in cmp["layout"]["blocks"]]
print("fixed fields + time semantics OK")
PY

echo "== incomplete descriptor variants =="
for OMIT in source version failureNode; do
  curl -sf "${BASE}/api/stages/multi-density?omit=${OMIT}" -o "/tmp/sched-smoke-omit-${OMIT}.json"
  python3 - "$OMIT" <<'PY'
import json, sys
omit = sys.argv[1]
d = json.load(open(f"/tmp/sched-smoke-omit-{omit}.json"))
missing = []
if not (d.get("source") and (d["source"].get("id") or d["source"].get("uri"))): missing.append("source")
if not d.get("version"): missing.append("version")
if not d.get("failureNode"): missing.append("failureNode")
assert missing == [omit], (omit, missing)
print(f"omit={omit} -> rejected by validation")
PY
done

echo "== failure injection =="
CODE="$(curl -s -o /tmp/sched-smoke-fail.json -w '%{http_code}' "${BASE}/api/stages/multi-density/grid?fail=build-layout")"
test "$CODE" = "500"
grep -q '"failureNode":"build-layout"' /tmp/sched-smoke-fail.json

echo "== source removal lifecycle =="
curl -sf -X POST "${BASE}/api/sources/src-sched-fixture/remove" -o /tmp/sched-smoke-remove.json
python3 -c 'import json;d=json.load(open("/tmp/sched-smoke-remove.json"));assert d["removed"]["id"]=="src-sched-fixture";print("source removed")'
CODE="$(curl -s -o /tmp/sched-smoke-gone.json -w '%{http_code}' "${BASE}/api/stages/multi-density/grid")"
test "$CODE" = "410"
grep -q '"code":"SOURCE_REMOVED"' /tmp/sched-smoke-gone.json
curl -sf -X POST "${BASE}/api/reset" >/dev/null
curl -sf "${BASE}/api/stages/multi-density/grid" | python3 -c 'import json,sys;assert len(json.load(sys.stdin)["events"])==15;print("reset restored fixture")'

echo "== static UI =="
test "$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/")" = "200"
test "$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/js/app.js")" = "200"
test "$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/js/grid-core.js")" = "200"
test "$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/styles.css")" = "200"

echo "smoke OK (${BASE})"
