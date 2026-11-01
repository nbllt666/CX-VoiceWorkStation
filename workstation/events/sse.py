"""SSE 事件流端点：`GET /api/events`（由 main.py 以 prefix="/api" 挂载）。

- 事件名：`task.updated` / `draft.updated` / `song.created` / `song.deleted` /
  `project.updated` / `heartbeat`；
- `Last-Event-ID`（或 `?last_event_id=`）从 200 条环形缓冲重放；缺口时先发 `resync`
  事件，通知客户端整表刷新；
- 空闲按 `settings.events.heartbeat_seconds`（默认 15s）发 `heartbeat`；
- `settings.events.enabled=false` 时端点返回 503（前端走轮询兜底）。
"""
from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from workstation.config import get_settings
from workstation.events import Event, get_event_bus

logger = logging.getLogger(__name__)
router = APIRouter()


def _heartbeat_seconds() -> float:
    try:
        value = float(get_settings().events.heartbeat_seconds)
    except (AttributeError, TypeError, ValueError):
        value = 15.0
    return max(0.2, value)


def _last_event_id(request: Request) -> Optional[int]:
    raw = request.headers.get("last-event-id") or request.query_params.get("last_event_id")
    if not raw:
        return None
    try:
        return int(str(raw).strip())
    except ValueError:
        return None


def _event_block(event: Event) -> str:
    return event.to_sse()


def _heartbeat_block() -> str:
    stamp = datetime.now().astimezone().isoformat(timespec="seconds")
    return f"event: heartbeat\ndata: {json.dumps({'timestamp': stamp}, ensure_ascii=False)}\n\n"


def _resync_block(reason: str) -> str:
    return f"event: resync\ndata: {json.dumps({'reason': reason}, ensure_ascii=False)}\n\n"


@router.get("/events")
async def events_stream(request: Request):
    """SSE 事件流（断线重连按 Last-Event-ID 续传；缺口提示 resync）。"""
    settings = get_settings()
    if not getattr(settings.events, "enabled", True):
        raise HTTPException(status_code=503, detail="事件流未启用（settings.events.enabled=false）")

    bus = get_event_bus()
    last_id = _last_event_id(request)
    loop = asyncio.get_running_loop()
    token, queue = bus.subscribe(loop)

    async def stream():
        yielded_id = last_id if last_id is not None else bus.last_id
        try:
            yield "retry: 3000\n: connected\n\n"
            if last_id is not None:
                replayed, gap = bus.replay(last_id)
                if gap:
                    yield _resync_block("last-event-id 已失效（超出环形缓冲），请重取快照")
                for item in replayed:
                    if item.id <= yielded_id:
                        continue
                    yielded_id = item.id
                    yield _event_block(item)
            while True:
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=_heartbeat_seconds())
                except asyncio.TimeoutError:
                    yield _heartbeat_block()
                except asyncio.CancelledError:
                    raise
                else:
                    if item.id <= yielded_id:
                        continue  # 重放与实时投递交叉时去重
                    yielded_id = item.id
                    yield _event_block(item)
        finally:
            bus.unsubscribe(token)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
