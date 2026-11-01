"""MCP stdio 传输测试（Task 3）。

覆盖：
- 进程内 `McpServer`：initialize 版本协商 → tools/list(18) → tools/call(music_get_draft)、
  prompts/list/get、resources/list/read、ping、未知方法 -32601、参数非法 -32602
- stdio 子进程（手写兜底）：init→tools/list→tools/call（经 HTTP `/call` 桥接真实草稿）、
  非法 JSON -32700、未知方法、stdout 逐行合法 JSON
- 后端未启动：tools/call 返回 isError=true 的可读错误
- 传输选择：SDK 不可用 → fallback；SDK 可用 → sdk
"""
from __future__ import annotations

import asyncio
import json
import os
import queue
import subprocess
import sys
import threading
from typing import Any

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

import workstation.mcp.stdio_server as stdio_server  # noqa: E402
from workstation.config import get_settings  # noqa: E402
from workstation.main import create_app  # noqa: E402
from workstation.mcp.server import (  # noqa: E402
    McpServer,
    default_tool_caller,
    handle_mcp_request,
    reset_server,
)
from workstation.music import draft_registry  # noqa: E402
from tests.live_server import LiveServer, pick_free_port  # noqa: E402

_SEED_SCORE = {
    "title": "stdio 测试歌",
    "bpm": 120,
    "melody": [{"pitch": "C4", "beats": 1.0, "lyric": "你"}],
    "chords": [],
}


@pytest.fixture(autouse=True)
def _isolate(tmp_path, monkeypatch):
    """隔离草稿注册表/落盘目录与 MCP 单例。"""
    draft_registry._REGISTRY.clear()
    monkeypatch.setattr(draft_registry, "_drafts_dir_abs", lambda: str(tmp_path / "drafts"))
    reset_server()
    yield
    draft_registry._REGISTRY.clear()
    reset_server()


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


# ---------------------------------------------------------------------------
# 进程内 JSON-RPC 核心
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_in_process_initialize_and_tools():
    """initialize（版本协商）+ tools/list = 18（mcp.tool_scope=full）。"""
    server = McpServer(tool_caller=default_tool_caller)
    init = await server.handle_payload(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2024-11-05"},
        }
    )
    assert init["result"]["protocolVersion"] == "2024-11-05"
    assert init["result"]["capabilities"]["prompts"]["listChanged"] is False

    unknown_version = await server.handle_payload(
        {"jsonrpc": "2.0", "id": 2, "method": "initialize", "params": {"protocolVersion": "x"}}
    )
    assert unknown_version["result"]["protocolVersion"] == "2025-06-18"

    tools = await server.handle_payload({"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
    assert len(tools["result"]["tools"]) == 18
    names = {tool["name"] for tool in tools["result"]["tools"]}
    assert "music_get_draft" in names and "music_upload_audio" in names


@pytest.mark.asyncio
async def test_in_process_tool_call_draft():
    """tools/call(music_get_draft)：HTTP 传输的进程内版本走注册表全量分发。"""
    created = draft_registry.create_draft(_SEED_SCORE)
    assert created["success"] is True
    draft_id = created["draft_id"]

    server = McpServer(tool_caller=default_tool_caller)
    response = await server.handle_payload(
        {
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {"name": "music_get_draft", "arguments": {"draft_id": draft_id}},
        }
    )
    result = response["result"]
    assert result["isError"] is False
    assert result["content"][0]["type"] == "text"
    payload = json.loads(result["content"][0]["text"])
    assert payload["success"] is True
    assert payload["result"]["snapshot"]["title"] == "stdio 测试歌"

    missing = await server.handle_payload(
        {
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {"name": "music_get_draft", "arguments": {"draft_id": "nope"}},
        }
    )
    assert missing["result"]["isError"] is True
    assert "DRAFT_NOT_FOUND" in missing["result"]["content"][0]["text"]


@pytest.mark.asyncio
async def test_in_process_prompts_and_resources():
    """prompts/list=3、prompts/get 渲染模板；resources/list/read 可读歌谱契约。"""
    server = McpServer(tool_caller=default_tool_caller)
    prompts = await server.handle_payload({"jsonrpc": "2.0", "id": 1, "method": "prompts/list"})
    assert [item["name"] for item in prompts["result"]["prompts"]] == [
        "virtual-singer-compose",
        "compose-from-lyrics",
        "arrangement-suggestions",
    ]

    got = await server.handle_payload(
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "prompts/get",
            "params": {"name": "compose-from-lyrics", "arguments": {"lyrics": "你好"}},
        }
    )
    text = got["result"]["messages"][0]["content"]["text"]
    assert "歌词" in text and "你好" in text
    assert got["result"]["messages"][0]["role"] == "user"

    resources = await server.handle_payload(
        {"jsonrpc": "2.0", "id": 3, "method": "resources/list"}
    )
    assert [item["uri"] for item in resources["result"]["resources"]] == ["score://schema-v2"]
    templates = await server.handle_payload(
        {"jsonrpc": "2.0", "id": 4, "method": "resources/templates/list"}
    )
    assert {item["uriTemplate"] for item in templates["result"]["resourceTemplates"]} == {
        "draft://{id}",
        "audio://{category}",
    }

    schema = await server.handle_payload(
        {"jsonrpc": "2.0", "id": 5, "method": "resources/read", "params": {"uri": "score://schema-v2"}}
    )
    content = schema["result"]["contents"][0]
    assert content["mimeType"] == "application/schema+json"
    assert '"$schema"' in content["text"]

    created = draft_registry.create_draft(_SEED_SCORE)
    draft_resource = await server.handle_payload(
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "resources/read",
            "params": {"uri": f"draft://{created['draft_id']}"},
        }
    )
    assert "stdio 测试歌" in draft_resource["result"]["contents"][0]["text"]


@pytest.mark.asyncio
async def test_in_process_error_codes():
    """-32601 未知方法 / -32602 参数非法 / 通知无响应。"""
    server = McpServer(tool_caller=default_tool_caller)
    unknown = await server.handle_payload(
        {"jsonrpc": "2.0", "id": 1, "method": "does/not/exist", "params": {}}
    )
    assert unknown["error"]["code"] == -32601

    bad_params = await server.handle_payload(
        {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "", "arguments": {}}}
    )
    assert bad_params["error"]["code"] == -32602

    bad_read = await server.handle_payload(
        {"jsonrpc": "2.0", "id": 3, "method": "resources/read", "params": {"uri": "unknown://x"}}
    )
    assert bad_read["error"]["code"] == -32602

    notified = await server.handle_payload(
        {"jsonrpc": "2.0", "method": "notifications/initialized"}
    )
    assert notified is None

    ping = await server.handle_payload({"jsonrpc": "2.0", "id": 4, "method": "ping"})
    assert ping["result"] == {}


@pytest.mark.asyncio
async def test_handle_mcp_request_default_entry():
    """`handle_mcp_request` 为 pyi 声明的进程内默认入口。"""
    response = await handle_mcp_request({"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert response["result"] == {}


# ---------------------------------------------------------------------------
# stdio 子进程
# ---------------------------------------------------------------------------


class _StdioClient:
    """stdio 子进程封装：stdin 写请求，后台线程读 stdout（带超时）。"""

    def __init__(self, proc: subprocess.Popen):
        self.proc = proc
        self._lines: queue.Queue[str] = queue.Queue()
        self.stdout_lines: list[str] = []
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self) -> None:
        for line in self.proc.stdout:  # type: ignore[union-attr]
            self._lines.put(line)

    def send_raw(self, text: str) -> None:
        self.proc.stdin.write(text + "\n")  # type: ignore[union-attr]
        self.proc.stdin.flush()  # type: ignore[union-attr]

    def send(self, payload: Any) -> None:
        self.send_raw(json.dumps(payload, ensure_ascii=False))

    def read_line(self, timeout: float = 15.0) -> str:
        try:
            line = self._lines.get(timeout=timeout)
        except queue.Empty as exc:
            raise AssertionError("stdio 子进程无响应（超时）") from exc
        self.stdout_lines.append(line)
        return line

    def request(self, payload: Any, timeout: float = 15.0) -> dict:
        self.send(payload)
        line = self.read_line(timeout)
        return json.loads(line)

    def close(self) -> None:
        try:
            self.proc.stdin.close()  # type: ignore[union-attr]
        except OSError:
            pass
        self.proc.terminate()
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:  # pragma: no cover
            self.proc.kill()


def _spawn_stdio(base_url: str) -> _StdioClient:
    env = dict(os.environ)
    env["CXO_VWS_BASE_URL"] = base_url
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONPATH"] = _PROJECT_DIR + os.pathsep + env.get("PYTHONPATH", "")
    proc = subprocess.Popen(
        [
            sys.executable,
            "-u",
            "-m",
            "workstation.mcp.stdio_server",
            "--no-sdk",
            "--base-url",
            base_url,
        ],
        cwd=_PROJECT_DIR,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        env=env,
    )
    return _StdioClient(proc)


def _create_draft_via_http(base_url: str) -> str:
    import httpx

    with httpx.Client(base_url=base_url, timeout=10, trust_env=False) as client:
        response = client.post("/api/music/drafts", json={"score": _SEED_SCORE})
        assert response.status_code == 200
        return response.json()["draft_id"]


def test_stdio_subprocess_full_flow(tmp_path, monkeypatch):
    """子进程 stdio：initialize → tools/list(18) → tools/call(music_get_draft)（HTTP 桥）。"""
    settings = get_settings()
    monkeypatch.setattr(settings.music, "songs_dir", str(tmp_path / "songs"))
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(tmp_path / "svc"))
    monkeypatch.setattr(settings.projects, "data_dir", str(tmp_path / "projects"))

    live = LiveServer(create_app())
    base_url = live.start()
    stdio = None
    try:
        draft_id = _create_draft_via_http(base_url)
        stdio = _spawn_stdio(base_url)

        initialized = stdio.request(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {"protocolVersion": "2025-06-18", "capabilities": {}},
            }
        )
        assert initialized["result"]["protocolVersion"] == "2025-06-18"
        assert initialized["result"]["serverInfo"]["version"] == "1.0.0"

        # 通知不产生响应：下一条读到的必须是 tools/list 的响应
        stdio.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        tools = stdio.request({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        assert len(tools["result"]["tools"]) == 18

        called = stdio.request(
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "music_get_draft", "arguments": {"draft_id": draft_id}},
            }
        )
        payload = json.loads(called["result"]["content"][0]["text"])
        assert called["result"]["isError"] is False
        assert payload["success"] is True
        assert payload["result"]["snapshot"]["title"] == "stdio 测试歌"

        stdio.send_raw("{not-json")
        parse_error = json.loads(stdio.read_line())
        assert parse_error["error"]["code"] == -32700

        unknown = stdio.request({"jsonrpc": "2.0", "id": 4, "method": "no/such/method"})
        assert unknown["error"]["code"] == -32601

        business_fail = stdio.request(
            {
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {"name": "music_get_draft", "arguments": {"draft_id": "missing"}},
            }
        )
        assert business_fail["result"]["isError"] is True

        ping = stdio.request({"jsonrpc": "2.0", "id": 6, "method": "ping"})
        assert ping["result"] == {}

        # stdout 纯净：每一行都是合法 JSON-RPC
        for line in stdio.stdout_lines:
            assert json.loads(line)["jsonrpc"] == "2.0"
    finally:
        if stdio is not None:
            stdio.close()
        live.stop()


def test_stdio_backend_unreachable_readable_error(tmp_path, monkeypatch):
    """后端未启动：tools/call 返回 isError=true 的可读错误（不静默失败）。"""
    monkeypatch.setattr(get_settings().music, "songs_dir", str(tmp_path / "songs"))
    stdio = _spawn_stdio(f"http://127.0.0.1:{pick_free_port()}")
    try:
        initialized = stdio.request(
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}
        )
        assert initialized["result"]["serverInfo"]["name"] == "CX-O-VoiceWorkStation"

        called = stdio.request(
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {"name": "music_list_drafts", "arguments": {}},
            }
        )
        assert called["result"]["isError"] is True
        text = called["result"]["content"][0]["text"]
        assert "后端未启动或不可达" in text
    finally:
        stdio.close()


# ---------------------------------------------------------------------------
# 传输选择与 SDK 探测
# ---------------------------------------------------------------------------


def test_select_transport(monkeypatch):
    """SDK 缺失 → fallback；SDK 可用（注入）→ sdk；--no-sdk 强制 fallback。"""
    monkeypatch.setattr(stdio_server, "sdk_available", lambda: False)
    assert stdio_server.select_transport(prefer_sdk=True) == "fallback"
    monkeypatch.setattr(stdio_server, "sdk_available", lambda: True)
    assert stdio_server.select_transport(prefer_sdk=True) == "sdk"
    assert stdio_server.select_transport(prefer_sdk=False) == "fallback"


def test_sdk_import_probe_matches_environment():
    """运行时 SDK 探测与当前环境一致（本环境未安装官方 mcp SDK）。"""
    available = stdio_server.sdk_available()
    assert available in (True, False)
    if not available:
        assert stdio_server._SDK_IMPORT_ERROR is not None  # noqa: SLF001


@pytest.mark.asyncio
async def test_sdk_path_degrades_when_sdk_missing():
    """SDK 装配失败必须降级（本环境验证 `_run_sdk_server` 抛出并被 run_sdk 兜住）。"""
    if stdio_server.sdk_available():
        pytest.skip("当前环境已安装官方 mcp SDK，跳过缺失降级用例")
    with pytest.raises(Exception):
        await stdio_server._run_sdk_server(McpServer())  # noqa: SLF001


def test_handle_line_unit():
    """`handle_line`：空行/通知 → None；非法 JSON → -32700。"""

    async def scenario():
        server = McpServer(tool_caller=default_tool_caller)
        assert await stdio_server.handle_line("\n", server) is None
        parsed = json.loads(await stdio_server.handle_line("{oops", server))
        assert parsed["error"]["code"] == -32700
        assert await stdio_server.handle_line('{"jsonrpc":"2.0","method":"notifications/initialized"}', server) is None

    asyncio.run(scenario())
