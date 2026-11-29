"""MCP Streamable HTTP 传输（`POST/GET/DELETE /mcp`）。

由 `main.py` 以 `settings.mcp.http_path`（默认 `/mcp`）为 prefix 挂载；路由路径为 `""`，
因此最终端点即 `POST|GET|DELETE /mcp`，不参与 `/ui` 的 SPA fallback。

- `POST`：JSON-RPC 请求。`initialize` 生成 `Mcp-Session-Id`（响应头）；后续请求需携带该头，
  未知/过期会话返回 404；非法 JSON 返回 `-32700`（HTTP 200）；通知返回 202。
- `GET`：SSE 通道。首帧 `retry` + `: connected`，随后把**服务端产生的事件**（桥接
  `workstation.events.EventBus` 的业务事件，转成 MCP 标准日志通知 `notifications/message`）
  逐条分块下发，空闲按 `settings.events.heartbeat_seconds` 发 `heartbeat` 事件；
  支持 `Last-Event-ID`（或 `?last_event_id=`）续传：命中会话回放缓冲则补发积压块，
  锚点已被淘汰/超前（无法锚定）则先发 `event: resync` 标注「从当前队头开始」。
- `DELETE`：关闭会话。
- 会话空闲超时 `settings.mcp.session_timeout_seconds`（默认 600s = 10 分钟），请求时惰性回收。
- 断开回收：SSE 生成器 `finally` 里退订事件总线并递减写者计数（`McpSession.writers`）。

会话为单 worker 内存态（与项目 `--workers 1` 约束一致）；服务重启后会话失效属预期行为。
"""
from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from workstation.config import get_settings
from workstation.events import get_event_bus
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
LAST_EVENT_ID_HEADER = "Last-Event-ID"
_SSE_BACKLOG_SIZE = 100  # 会话级回放缓冲（Last-Event-ID 续传窗口）
_NOTIFICATION_MESSAGE = "notifications/message"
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
    event_seq: int = 0  # SSE 出站事件单调序号（Last-Event-ID 锚点）
    backlog: deque = field(default_factory=lambda: deque(maxlen=_SSE_BACKLOG_SIZE))
    writers: int = 0  # 当前活跃 SSE 写者数（断开回收断言用）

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


def enqueue_notification(
    session: McpSession, method: str, params: Optional[dict] = None
) -> Optional[int]:
    """向会话 SSE 通道写入一条服务端消息（返回分配的事件 id）。

    这是 `McpSession.queue` 的**唯一写入点**：分配单调 id → 追加回放缓冲 → 入队待下发。
    队列满时丢弃最旧消息（与 `workstation.events.bus._deliver` 同策略，慢客户端不阻塞
    服务端事件源）。仅在会话所属事件循环内调用（桥接任务 / 测试）。
    """
    session.event_seq += 1
    event_id = session.event_seq
    payload: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
    if params is not None:
        payload["params"] = params
    block = _sse_block("message", payload, event_id=str(event_id))
    session.backlog.append((event_id, block))
    try:
        session.queue.put_nowait((event_id, block))
    except asyncio.QueueFull:
        try:
            session.queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
        try:
            session.queue.put_nowait((event_id, block))
        except asyncio.QueueFull:  # pragma: no cover - 极端并发兜底
            pass
    return event_id


def _parse_last_event_id(request: Request) -> Optional[int]:
    """解析 `Last-Event-ID`（兼容 `?last_event_id=`）；非法值视为未提供。"""
    raw = request.headers.get(LAST_EVENT_ID_HEADER) or request.query_params.get("last_event_id")
    if not raw:
        return None
    try:
        return int(str(raw).strip())
    except ValueError:
        return None


def _backlog_replay(
    session: McpSession, last_event_id: Optional[int]
) -> tuple[list[tuple[int, str]], Optional[str]]:
    """按 `Last-Event-ID` 计算回放块（id, SSE 块）；锚点无法定位时返回标注（从当前队头开始）。"""
    if last_event_id is None:
        return [], None
    items = list(session.backlog)
    if not items:
        if last_event_id > session.event_seq:
            return [], f"last-event-id={last_event_id} 大于当前最新事件 id {session.event_seq}，无法锚定，从当前队头开始"
        return [], None
    oldest = items[0][0]
    newest = items[-1][0]
    if last_event_id < oldest - 1:
        return list(items), (
            f"last-event-id={last_event_id} 已超出回放缓冲（最旧可续传 id {oldest}），从当前队头开始"
        )
    if last_event_id > newest:
        return [], f"last-event-id={last_event_id} 大于当前最新事件 id {newest}，无法锚定，从当前队头开始"
    return [(event_id, block) for event_id, block in items if event_id > last_event_id], None


def _event_notification(event: Any) -> dict:
    """把 `workstation.events.Event` 映射为 MCP 日志通知 params。"""
    return {
        "level": "info",
        "logger": "workstation.events",
        "data": {
            "event": event.event,
            "id": event.id,
            "timestamp": event.timestamp,
            "data": event.data,
        },
    }


async def _session_sse(session: McpSession, last_event_id: Optional[int] = None):
    """会话 SSE 流：连通首帧 + 积压回放 + 事件下发 + 空闲心跳（断开时退订回收）。"""
    heartbeat = float(getattr(get_settings().events, "heartbeat_seconds", 15) or 15)
    bus = get_event_bus()
    token, bus_queue = bus.subscribe(asyncio.get_running_loop())

    async def _bridge() -> None:
        """事件总线 → 会话队列（业务事件转 MCP 通知）。"""
        while True:
            event = await bus_queue.get()
            enqueue_notification(session, _NOTIFICATION_MESSAGE, _event_notification(event))

    bridge = asyncio.create_task(_bridge())
    session.writers += 1
    yielded_id = 0
    try:
        yield "retry: 5000\n: connected\n\n"
        blocks, note = _backlog_replay(session, last_event_id)
        if note:
            yield _sse_block("resync", {"reason": note}, event_id=str(session.event_seq))
        for event_id, block in blocks:
            yielded_id = event_id
            yield block
        while True:
            try:
                event_id, block = await asyncio.wait_for(session.queue.get(), timeout=heartbeat)
            except asyncio.TimeoutError:
                session.touch()
                stamp = datetime.now().astimezone().isoformat(timespec="seconds")
                yield _sse_block("heartbeat", {"timestamp": stamp})
                continue
            except asyncio.CancelledError:
                raise
            if event_id <= yielded_id:
                continue  # 回放块与实时下发交叉时去重
            yielded_id = event_id
            yield block
    except asyncio.CancelledError:
        raise
    finally:
        bridge.cancel()
        bus.unsubscribe(token)
        session.writers = max(0, session.writers - 1)
        logger.info(
            "MCP SSE 通道关闭: %s（剩余写者 %d）", session.session_id, session.writers
        )


@router.get("")
async def mcp_get(request: Request):
    """SSE 通道（需有效会话；未知会话 404；支持 Last-Event-ID 续传）。"""
    if not get_settings().mcp.enabled:
        raise HTTPException(status_code=503, detail="MCP 已禁用（settings.mcp.enabled=false）")
    session_id = request.headers.get(SESSION_HEADER)
    session = get_session(session_id)
    if session is None:
        return _session_not_found(session_id)
    return StreamingResponse(
        _session_sse(session, _parse_last_event_id(request)),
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
