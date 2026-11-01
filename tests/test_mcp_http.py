"""MCP HTTP 传输测试（Task 4：POST/GET/DELETE /mcp + Mcp-Session-Id + SSE）。

覆盖：
- initialize 生成会话（协议版本协商，集合外回退 2025-06-18）
- 携带会话头 tools/list / tools/call（18 工具；业务失败 isError=true）
- 未知会话 404、缺会话 400、会话过期 404
- 非法 JSON → -32700（HTTP 200）
- GET SSE 建立与 DELETE 关闭
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import time

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.config import get_settings  # noqa: E402
from workstation.main import create_app  # noqa: E402
from workstation.mcp import http_router  # noqa: E402
from workstation.mcp.server import reset_server  # noqa: E402
from workstation.music import draft_registry  # noqa: E402


@pytest.fixture(autouse=True)
def _isolate(tmp_path, monkeypatch):
    """每测试隔离：会话表、MCP 单例、草稿注册表、草稿落盘目录。"""
    http_router.reset_sessions()
    reset_server()
    draft_registry._REGISTRY.clear()
    monkeypatch.setattr(draft_registry, "_drafts_dir_abs", lambda: str(tmp_path / "drafts"))
    yield
    http_router.reset_sessions()
    draft_registry._REGISTRY.clear()


@pytest_asyncio.fixture
async def client(tmp_path, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings.music, "songs_dir", str(tmp_path / "songs"))
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(tmp_path / "svc"))
    monkeypatch.setattr(settings.projects, "data_dir", str(tmp_path / "projects"))
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


async def _initialize(client: AsyncClient, version: str = "2025-06-18") -> tuple[str, dict]:
    resp = await client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": version,
                "capabilities": {},
                "clientInfo": {"name": "test-client", "version": "0.1"},
            },
        },
    )
    assert resp.status_code == 200
    session_id = resp.headers.get(http_router.SESSION_HEADER)
    assert session_id
    return session_id, resp.json()


@pytest.mark.asyncio
async def test_initialize_creates_session(client):
    session_id, body = await _initialize(client)
    assert body["jsonrpc"] == "2.0"
    assert body["id"] == 1
    assert body["result"]["protocolVersion"] == "2025-06-18"
    assert body["result"]["serverInfo"]["name"] == "CX-O-VoiceWorkStation"
    assert body["result"]["capabilities"]["tools"]["listChanged"] is False
    assert http_router.session_count() == 1
    assert http_router.get_session(session_id) is not None


@pytest.mark.asyncio
async def test_initialize_version_fallback(client):
    _, body = await _initialize(client, version="1999-01-01")
    assert body["result"]["protocolVersion"] == "2025-06-18"


@pytest.mark.asyncio
async def test_tools_list_with_session(client):
    session_id, _ = await _initialize(client)
    resp = await client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        headers={http_router.SESSION_HEADER: session_id},
    )
    assert resp.status_code == 200
    assert resp.headers.get(http_router.SESSION_HEADER) == session_id
    tools = resp.json()["result"]["tools"]
    assert len(tools) == 18
    assert {tool["name"] for tool in tools} >= {"music_get_draft", "music_list_drafts"}
    for tool in tools:
        assert tool["inputSchema"]["type"] == "object"


@pytest.mark.asyncio
async def test_tools_call_business_success_and_failure(client):
    session_id, _ = await _initialize(client)
    headers = {http_router.SESSION_HEADER: session_id}

    ok = await client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "music_list_drafts", "arguments": {}},
        },
        headers=headers,
    )
    body = ok.json()["result"]
    assert body["isError"] is False
    assert body["content"][0]["type"] == "text"
    assert json.loads(body["content"][0]["text"])["result"]["drafts"] == []

    failed = await client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "music_get_draft", "arguments": {"draft_id": "nope"}},
        },
        headers=headers,
    )
    body = failed.json()["result"]
    assert body["isError"] is True
    assert "DRAFT_NOT_FOUND" in body["content"][0]["text"]


@pytest.mark.asyncio
async def test_unknown_session_404(client):
    resp = await client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 9, "method": "tools/list", "params": {}},
        headers={http_router.SESSION_HEADER: "bogus-session"},
    )
    assert resp.status_code == 404
    assert "未知或已过期" in resp.json()["error"]["message"]


@pytest.mark.asyncio
async def test_missing_session_400(client):
    resp = await client.post(
        "/mcp", json={"jsonrpc": "2.0", "id": 10, "method": "tools/list", "params": {}}
    )
    assert resp.status_code == 400
    assert http_router.SESSION_HEADER in resp.json()["error"]["message"]


@pytest.mark.asyncio
async def test_expired_session_404(client):
    session_id, _ = await _initialize(client)
    session = http_router.get_session(session_id)
    assert session is not None
    session.last_seen = time.monotonic() - 10_000
    resp = await client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 11, "method": "tools/list", "params": {}},
        headers={http_router.SESSION_HEADER: session_id},
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_invalid_json_returns_parse_error(client):
    resp = await client.post(
        "/mcp",
        content=b"{not json",
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 200
    assert resp.json()["error"]["code"] == -32700


@pytest.mark.asyncio
async def test_unknown_method_32601(client):
    session_id, _ = await _initialize(client)
    resp = await client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 12, "method": "no/such", "params": {}},
        headers={http_router.SESSION_HEADER: session_id},
    )
    assert resp.json()["error"]["code"] == -32601


@pytest.mark.asyncio
async def test_notification_returns_202(client):
    session_id, _ = await _initialize(client)
    resp = await client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers={http_router.SESSION_HEADER: session_id},
    )
    assert resp.status_code == 202


@pytest.mark.asyncio
async def test_sse_establish_and_close(client, monkeypatch):
    """GET SSE 建立（首帧连通提示）；DELETE 关闭后同会话再取 404。

    真实 uvicorn（ASGITransport 会缓冲响应体，无法验证流式 SSE）。
    """
    import httpx

    from tests.live_server import LiveServer

    session_id, _ = await _initialize(client)
    headers = {http_router.SESSION_HEADER: session_id}
    monkeypatch.setattr(get_settings().events, "heartbeat_seconds", 1)

    live = LiveServer(create_app())
    base_url = live.start()
    try:
        async with httpx.AsyncClient(base_url=base_url, timeout=10, trust_env=False) as real_client:
            async with real_client.stream("GET", "/mcp", headers=headers) as resp:
                assert resp.status_code == 200
                assert resp.headers["content-type"].startswith("text/event-stream")
                first = await asyncio.wait_for(resp.aiter_lines().__anext__(), 5)
                assert "retry" in first or "connected" in first

            closed = await real_client.delete("/mcp", headers=headers)
            assert closed.status_code == 200
            assert closed.json()["closed"] is True
            assert http_router.session_count() == 0

            assert (await real_client.get("/mcp", headers=headers)).status_code == 404
            assert (await real_client.delete("/mcp", headers=headers)).status_code == 404
    finally:
        live.stop()
