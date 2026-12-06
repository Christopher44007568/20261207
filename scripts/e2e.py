#!/usr/bin/env python3
"""选区范围批注模块端到端验证脚本。需先启动服务：./annotool -addr :8090"""
import json
import urllib.request

BASE = "http://localhost:8090"


def call(path, body=None, client="e2e"):
    req = urllib.request.Request(BASE + path)
    req.add_header("X-Client-Id", client)
    data = None
    if body is not None:
        req.add_header("Content-Type", "application/json")
        data = json.dumps(body).encode()
    try:
        with urllib.request.urlopen(req, data) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def state():
    return call("/api/state")[1]


def anno(st, aid):
    return next(a for a in st["annotations"] if a["id"] == aid)


def expect(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        raise SystemExit(1)


# 场景：split-merge（预置跨段落批注）
call("/api/scenario", {"name": "split-merge"})
st = state()
v = st["version"]["id"]
a1 = anno(st, "anno-1")
expect(a1["status"] == "active" and len(a1["ranges"]) == 1, "预置跨段落批注 active")

# 1) 编辑：删除选区中间内容导致拆分 -> 待确认 range_split
paras = st["version"]["paragraphs"]
paras[1] = paras[1].replace("批注范围会依据锚点重新映射", "批注范围会重映射")
code, _ = call("/api/versions", {"paragraphs": paras, "baseVersion": v})
expect(code == 200, "提交新版本 v2")
st = state()
a1 = anno(st, "anno-1")
expect(a1["status"] == "pending" and a1["reason"] == "range_split", "拆分后进入待确认 range_split")

# 2) 确认保留 -> confirmed，后续变更不得推翻
code, _ = call("/api/annotations/anno-1/confirm", {"accept": True, "baseVersion": 2})
expect(code == 200, "确认批注")
paras2 = st["version"]["paragraphs"]
paras2[0] = "完全改写的第一段，锚点与上下文都不复存在。"
code, _ = call("/api/versions", {"paragraphs": paras2, "baseVersion": 2})
expect(code == 200, "再次编辑 v3")
st = state()
a1 = anno(st, "anno-1")
expect(a1["status"] == "active" and a1["confirmed"], "已确认决定不被后续变更推翻")

# 3) 并发：旧 baseVersion 的响应 -> 409 且转入历史
code, body = call("/api/annotations/anno-1/confirm", {"accept": False, "baseVersion": 2})
expect(code == 409, "旧响应返回 409")
st = state()
a1 = anno(st, "anno-1")
expect(any(h["action"] == "stale_response" for h in a1["history"]), "旧响应转入批注历史")
expect(a1["status"] == "active", "过期拒绝未推翻已确认状态")

# 4) 复制批注：不带旧页面范围
code, cp = call("/api/annotations/anno-1/copy", {"baseVersion": st["version"]["id"]})
expect(code == 200 and cp["copiedFrom"] == "anno-1", "复制批注")
expect(not cp.get("ranges") and cp["reason"] == "copied_without_range", "复制不含旧页面范围")

# 场景：delete-restore（删除选区内容 -> 失效；恢复旧版本 -> 重映射）
call("/api/scenario", {"name": "delete-restore"})
st = state()
v = st["version"]["id"]
paras = st["version"]["paragraphs"]
paras[2] = paras[2].replace("删除选区内容不会删除批注本身", "此处内容已被移除")
call("/api/versions", {"paragraphs": paras, "baseVersion": v})
st = state()
a1 = anno(st, "anno-1")
expect(a1["status"] == "invalid" and a1["reason"] == "content_deleted", "删除选区内容后保留批注并标记失效原因")
code, _ = call("/api/versions/restore", {"versionId": 1, "baseVersion": st["version"]["id"]})
expect(code == 200, "恢复旧版本")
st = state()
a1 = anno(st, "anno-1")
expect(a1["status"] == "active" and len(a1["ranges"]) == 1, "恢复旧版本后批注重映射为 active")

# 5) 操作日志可还原输入版本与出错位置
logs = st["opLog"]
expect(any(l["op"] == "apply_version" and l["versionId"] for l in logs), "日志记录输入版本")
code, _ = call("/api/annotations", {
    "anchor": {"startPara": 0, "startOffset": 0, "endPara": 0, "endOffset": 4,
               "startPrefix": "", "startQuote": "选区范围", "endQuote": "选区范围", "endSuffix": "批注"},
    "comment": "x", "text": "选区范围", "fragments": ["选区范围"], "baseVersion": 999})
expect(code == 409, "过期创建返回 409")
st = state()
last = st["opLog"][-1]
expect(not last["ok"] and last["position"], "日志记录出错位置")

print("ALL E2E PASSED")
