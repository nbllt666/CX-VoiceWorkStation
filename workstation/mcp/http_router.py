"""MCP Streamable HTTP 传输（`POST/GET/DELETE /mcp`）。

由 `main.py` 以 `settings.mcp.http_path`（默认 `/mcp`）为 prefix 挂载；路由路径为 `""`，
因此最终端点即 `POST|GET|DELETE /mcp`，不参与 `/ui` 的 SPA fallback。

- `POST`：JSON-RPC 请求。`initialize` 生成 `Mcp-Session-Id`（响应头）；后续请求需携带该头，
  未知/过期会话返回 404；非法 JSON 返回 `-32700`（HTTP 200）；通知返回 202。
- `GET`：SSE 保活（首帧 `retry` + `: connected`，空闲按 `settings.events.heartbeat_seconds`
  发 `heartbeat` 事件），需有效会话。
- `DELETE`：关闭会话。
- 会话空闲超时 `settings.mcp.session_timeout_seconds`（默认 600s = 10 分钟），请求时惰性回收。

会话为单 worker 内存态（与项目 `--workers 1` 约束一致）；服务重启后会话失效属预期行为。
"""
from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from workstation.config import get_settings
from workstation.mcp.server import (
    DEFAULT_PROTOCOL_VERSION,
    INVALID_PARAMS,
    error_response,
    get_server,
    parse_error_response,
)

logger = logging.getLogger(__name__)
router = APIRouter()

SESSION_HEADER = "Mcp-Session-Id"
_SESSION_NOT_FOUND_CODE = -32001  # JSON-RPC 实现自定义段：会话未知/过期


# ---------------------------------------------------------------------------
# 会话表
# ---------------------------------------------------------------------------


@dataclass
class McpSession:
    """HTTP 会话条目（SSE 队列在 initialize 请求的事件循环内创建）。"""

    session_id: str
    protocol_version: str
    created_at: float
    last_seen: float
    queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(maxsize=100))

    def touch(self) -> None:
        self.last_seen = time.monotonic()


_sessions: dict[str, McpSession] = {}
_lock = threading.Lock()


def _session_timeout() -> float:
    try:
        value = float(get_settings().mcp.session_timeout_seconds)
    except (TypeError, ValueError):
        value = 600.0
    return max(1.0, value)


def purge_expired() -> int:
    """回收空闲超时会话，返回回收数量。"""
    threshold = time.monotonic() - _session_timeout()
    with _lock:
        expired = [sid for sid, item in _sessions.items() if item.last_seen < threshold]
        for sid in expired:
            _sessions.pop(sid, None)
    if expired:
        logger.info("MCP 会话过期回收: %d 个", len(expired))
    return len(expired)


def create_session(protocol_version: str = DEFAULT_PROTOCOL_VERSION) -> McpSession:
    """新建会话（uuid4 hex 作为 session id）。"""
    purge_expired()
    now = time.monotonic()
    session = McpSession(
        session_id=uuid.uuid4().hex,
        protocol_version=protocol_version,
        created_at=now,
        last_seen=now,
    )
    with _lock:
        _sessions[session.session_id] = session
    logger.info("MCP 会话已建立: %s (协议 %s)", session.session_id, protocol_version)
    return session


def get_session(session_id: Optional[str]) -> Optional[McpSession]:
    """取有效会话（未知/过期返回 None）；命中即刷新 last_seen。"""
    if not session_id:
        return None
    purge_expired()
    with _lock:
        session = _sessions.get(session_id)
    if session is not None:
        session.touch()
    return session


def close_session(session_id: Optional[str]) -> bool:
    """关闭会话；不存在返回 False（幂等）。"""
    if not session_id:
        return False
    with _lock:
        existed = _sessions.pop(session_id, None) is not None
    if existed:
        logger.info("MCP 会话已关闭: %s", session_id)
    return existed


def session_count() -> int:
    """当前会话数量（测试/状态端点辅助）。"""
    with _lock:
        return len(_sessions)


def reset_sessions() -> None:
    """测试辅助：清空全部会话。"""
    with _lock:
        _sessions.clear()


# ---------------------------------------------------------------------------
# 响应辅助
# ---------------------------------------------------------------------------


def _session_not_found(session_id: Optional[str]) -> JSONResponse:
    return JSONResponse(
        status_code=404,
        content=error_response(
            None,
            _SESSION_NOT_FOUND_CODE,
            f"未知或已过期的 MCP 会话: {session_id}；请先 POST initialize 获取 {SESSION_HEADER}",
        ),
    )


def _missing_session(request_id: Any) -> JSONResponse:
    return JSONResponse(
        status_code=400,
        content=error_response(
            request_id,
            INVALID_PARAMS,
            f"缺少 {SESSION_HEADER}：除 initialize 外的请求必须先建立会话",
        ),
    )


def _parse_error(detail: str) -> JSONResponse:
    return JSONResponse(status_code=200, content=parse_error_response(detail))


def _is_initialize(payload: Any) -> bool:
    if isinstance(payload, dict):
        return payload.get("method") == "initialize"
    if isinstance(payload, list):
        return any(isinstance(item, dict) and item.get("method") == "initialize" for item in payload)
    return False


def _extract_protocol_version(response: Any) -> str:
    if isinstance(response, dict):
        result = response.get("result")
        if isinstance(result, dict):
            version = result.get("protocolVersion")
            if isinstance(version, str) and version:
                return version
    return DEFAULT_PROTOCOL_VERSION


# ---------------------------------------------------------------------------
# POST /mcp
# ---------------------------------------------------------------------------


@router.post("")
async def mcp_post(request: Request):
    """JSON-RPC 请求入口（initialize 建会话；其余请求需携带询话头）。"""
    if not get_settings().mcp.enabled:
        raise HTTPException(status_code=503, detail="MCP 已禁用（settings.mcp.enabled=false）")

    raw = await request.body()
    try:
        payload = json.loads(raw.decode("utf-8")) if raw else None
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        return _parse_error(str(exc))
    if payload is None:
        return _parse_error("请求体为空")

    if _is_initialize(payload):
        response = await get_server().handle_payload(payload)
        if isinstance(response, dict) and "result" in response:
            session = create_session(_extract_protocol_version(response))
            return JSONResponse(response, headers={SESSION_HEADER: session.session_id})
        # initialize 本身失败（极少见）：按普通 JSON-RPC 错误返回，不建会话
        return JSONResponse(response)

    session_id = request.headers.get(SESSION_HEADER)
    session = get_session(session_id)
    if session is None:
        if session_id:
            return _session_not_found(session_id)
        request_id = payload.get("id") if isinstance(payload, dict) else None
        return _missing_session(request_id)

    response = await get_server().handle_payload(payload)
    if response is None:
        return Response(status_code=202)
    return JSONResponse(response, headers={SESSION_HEADER: session.session_id})


# ---------------------------------------------------------------------------
# GET /mcp（SSE）
# ---------------------------------------------------------------------------


def _sse_block(event: str, data: Any, event_id: Optional[str] = None) -> str:
    lines = []
    if event_id is not None:
        lines.append(f"id: {event_id}")
    lines.append(f"event: {event}")
    lines.append("data: " + json.dumps(data, ensure_ascii=False, default=str))
    return "\n".join(lines) + "\n\n"


async def _session_sse(session: McpSession):
    """会话 SSE 流：首帧连通提示 + 空闲心跳（客户端断开时生成器被取消）。"""
    heartbeat = float(getattr(get_settings().events, "heartbeat_seconds", 15) or 15)
    yield "retry: 5000\n: connected\n\n"
    while True:
        try:
            message = await asyncio.wait_for(session.queue.get(), timeout=heartbeat)
        except asyncio.TimeoutError:
            session.touch()
            stamp = datetime.now().astimezone().isoformat(timespec="seconds")
            yield _sse_block("heartbeat", {"timestamp": stamp})
        except asyncio.CancelledError:
            raise
        else:
            yield message if isinstance(message, str) else _sse_block("message", message)


@router.get("")
async def mcp_get(request: Request):
    """SSE 保活流（需有效会话；未知会话 404）。"""
    if not get_settings().mcp.enabled:
        raise HTTPException(status_code=503, detail="MCP 已禁用（settings.mcp.enabled=false）")
    session_id = request.headers.get(SESSION_HEADER)
    session = get_session(session_id)
    if session is None:
        return _session_not_found(session_id)
    return StreamingResponse(
        _session_sse(session),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
            SESSION_HEADER: session.session_id,
        },
    )


# ---------------------------------------------------------------------------
# DELETE /mcp
# ---------------------------------------------------------------------------


@router.delete("")
async def mcp_delete(request: Request):
    """关闭会话（未知会话 404）。"""
    session_id = request.headers.get(SESSION_HEADER)
    if not close_session(session_id):
        return _session_not_found(session_id)
    return {"status": "success", "session_id": session_id, "closed": True}
