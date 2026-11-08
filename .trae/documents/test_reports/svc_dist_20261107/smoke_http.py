"""T12 服务态冒烟断言（后端 / Docker 共用）。

用法：
    python smoke_http.py --base-url http://127.0.0.1:8299
退出码 0 = 全部断言通过。
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request

RESULTS: list[tuple[str, str]] = []


def record(level: str, detail: str) -> None:
    """记录一条断言结果并即时打印。"""
    RESULTS.append((level, detail))
    print(f"[{level}] {detail}")


def request(url: str, method: str = "GET", payload: dict | None = None):
    """发请求，返回 (状态码, 响应头, 正文)；HTTP 错误按状态码返回而非抛出。"""
    data = None
    headers = {"Accept": "*/*"}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
        headers["Accept"] = "application/json, text/event-stream"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, dict(resp.headers), resp.read().decode("utf-8", "ignore")
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read().decode("utf-8", "ignore")


def expect(cond: bool, ok: str, bad: str) -> None:
    """二元断言。"""
    record("PASS" if cond else "FAIL", ok if cond else bad)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8299")
    args = parser.parse_args()
    base = args.base_url.rstrip("/")

    status, _h, body = request(f"{base}/health")
    try:
        health = json.loads(body)
    except json.JSONDecodeError:
        health = {}
    expect(
        status == 200 and bool(health.get("instance_id")),
        f"/health 200 且含 instance_id={health.get('instance_id')}",
        f"/health 断言失败: status={status} body={body[:200]}",
    )

    status, _h, body = request(f"{base}/ui/")
    expect(status == 200 and 'id="root"' in body, "/ui/ 200 且含 root 容器", f"/ui/ 失败: status={status}")

    status, _h, body = request(f"{base}/tools")
    expect(status == 200, "/tools 200", f"/tools 失败: status={status} body={body[:200]}")

    status, headers, body = request(
        f"{base}/mcp",
        method="POST",
        payload={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "t12-smoke", "version": "1.0"},
            },
        },
    )
    session = headers.get("Mcp-Session-Id") or headers.get("mcp-session-id")
    expect(
        status == 200 and bool(session),
        f"/mcp initialize 200 且建立会话 {str(session)[:8]}…",
        f"/mcp initialize 失败: status={status} session={session} body={body[:200]}",
    )

    status, _h, body = request(f"{base}/api/svc/engines")
    try:
        engines = json.loads(body).get("engines") or []
    except json.JSONDecodeError:
        engines = []
    ids = [item.get("id") for item in engines]
    expect(
        status == 200 and ids == ["sovits_svc", "seedvc", "yingmusic"],
        f"/api/svc/engines 200 三引擎 {ids}",
        f"/api/svc/engines 失败: status={status} ids={ids} body={body[:300]}",
    )

    status, _h, body = request(f"{base}/api/voice-refs")
    expect(status == 200, "/api/voice-refs 200", f"/api/voice-refs 失败: status={status} body={body[:200]}")

    status, _h, body = request(f"{base}/api/voice-refs/nonexistent-t12/preview")
    expect(status == 404, "/api/voice-refs/{未知 id}/preview 404", f"preview 期望 404，实际 {status}")

    failed = [detail for level, detail in RESULTS if level == "FAIL"]
    print(f"汇总: PASS={len(RESULTS) - len(failed)} FAIL={len(failed)}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
