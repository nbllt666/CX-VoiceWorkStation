"""进程内事件总线（SSE 事件源）。

设计：
- 单调递增 `id` + 环形缓冲（默认 200 条，`settings.events.ring_size`）；
- 订阅者以 `asyncio.Queue` 接收；跨线程发布经 `loop.call_soon_threadsafe` 投递；
- `replay(last_event_id)` 返回缓冲中 id 大于该值的事件，并给出是否存在缺口（缺口时前端整表刷新）；
- 事件名集合固定（spec R18）：task.updated / draft.updated / song.created / song.deleted /
  project.updated / heartbeat。

本模块不依赖 FastAPI，可在同步业务代码（song_pipeline / draft_registry）与异步端点中共用。
"""
from __future__ import annotations

import asyncio
import json
import logging
import threading
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Optional

from workstation.config import get_settings

logger = logging.getLogger(__name__)

EVENT_TYPES: tuple[str, ...] = (
    "task.updated",
    "draft.updated",
    "song.created",
    "song.deleted",
    "project.updated",
    "heartbeat",
)

DEFAULT_RING_SIZE = 200


@dataclass(frozen=True)
class Event:
    """单条事件（`to_sse()` 输出符合 SSE 规范的文本块）。"""

    id: int
    event: str
    data: dict = field(default_factory=dict)
    timestamp: str = ""

    def to_sse(self) -> str:
        payload = json.dumps(self.data, ensure_ascii=False, default=str)
        return f"id: {self.id}\nevent: {self.event}\ndata: {payload}\n\n"


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def _deliver(queue: asyncio.Queue, event: Event) -> None:
    """订阅队列投递（满则丢弃最旧，保证慢客户端不阻塞发布方）。"""
    try:
        queue.put_nowait(event)
    except asyncio.QueueFull:
        try:
            queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:  # pragma: no cover - 极端并发兜底
            pass


class EventBus:
    """线程安全的事件环形缓冲 + 多订阅者分发。"""

    def __init__(self, ring_size: int = DEFAULT_RING_SIZE):
        self._ring_size = max(1, int(ring_size))
        self._ring: deque[Event] = deque(maxlen=self._ring_size)
        self._lock = threading.Lock()
        self._next_id = 1
        self._subscribers: dict[int, tuple[Any, asyncio.Queue]] = {}
        self._subscriber_seq = 0

    # -- 属性 ---------------------------------------------------------------

    @property
    def ring_size(self) -> int:
        return self._ring_size

    @property
    def last_id(self) -> int:
        with self._lock:
            return self._next_id - 1

    def __len__(self) -> int:
        with self._lock:
            return len(self._ring)

    # -- 发布 ---------------------------------------------------------------

    def publish(self, event: str, data: Optional[dict] = None) -> Event:
        """发布事件（返回已分配 id 的事件对象）。"""
        with self._lock:
            entry = Event(
                id=self._next_id,
                event=str(event),
                data=dict(data or {}),
                timestamp=_now_iso(),
            )
            self._next_id += 1
            self._ring.append(entry)
            subscribers = list(self._subscribers.values())
        for loop, queue in subscribers:
            try:
                loop.call_soon_threadsafe(_deliver, queue, entry)
            except RuntimeError:  # 订阅者 loop 已关闭
                logger.debug("事件订阅者 loop 已关闭，跳过投递: %s", entry.event)
        return entry

    # -- 订阅 ---------------------------------------------------------------

    def subscribe(self, loop: Optional[asyncio.AbstractEventLoop] = None) -> tuple[int, asyncio.Queue]:
        """注册订阅者，返回 (token, queue)。"""
        loop = loop or asyncio.get_running_loop()
        queue: asyncio.Queue = asyncio.Queue(maxsize=max(64, self._ring_size * 2))
        with self._lock:
            self._subscriber_seq += 1
            token = self._subscriber_seq
            self._subscribers[token] = (loop, queue)
        return token, queue

    def unsubscribe(self, token: int) -> None:
        with self._lock:
            self._subscribers.pop(token, None)

    @property
    def subscriber_count(self) -> int:
        with self._lock:
            return len(self._subscribers)

    # -- 重放 ---------------------------------------------------------------

    def replay(self, last_event_id: int) -> tuple[list[Event], bool]:
        """重放 id > last_event_id 的事件。

        Returns:
            (事件列表, 是否存在缺口)。缺口判定：缓冲中最早 id 已大于 last_event_id + 1
            （即中间事件已被环形缓冲淘汰），调用方应通知客户端重取快照。
        """
        with self._lock:
            entries = list(self._ring)
            next_id = self._next_id
        events = [item for item in entries if item.id > last_event_id]
        gap = False
        if events:
            gap = events[0].id > last_event_id + 1
        elif next_id - 1 > last_event_id:
            # 请求的 id 比当前最新还大（伪造/客户端回退）→ 视为缺口
            gap = True
        return events, gap

    def snapshot(self) -> list[Event]:
        """当前环形缓冲全量（调试/测试辅助）。"""
        with self._lock:
            return list(self._ring)

    def clear(self) -> None:
        """清空缓冲与订阅（测试辅助；不重置 id 单调性）。"""
        with self._lock:
            self._ring.clear()
            self._subscribers.clear()


# ---------------------------------------------------------------------------
# 模块级单例
# ---------------------------------------------------------------------------

_bus: Optional[EventBus] = None


def _configured_ring_size() -> int:
    try:
        return int(get_settings().events.ring_size)
    except (AttributeError, TypeError, ValueError):
        return DEFAULT_RING_SIZE


def get_event_bus() -> EventBus:
    """获取事件总线单例（首次创建时读取 `settings.events.ring_size`）。"""
    global _bus
    if _bus is None:
        _bus = EventBus(_configured_ring_size())
    return _bus


def reset_event_bus() -> None:
    """测试辅助：丢弃单例（下次按最新配置重建）。"""
    global _bus
    _bus = None


def publish(event: str, data: Optional[dict] = None) -> Optional[Event]:
    """发布事件（失败不影响业务主流程，仅记录日志）。"""
    try:
        return get_event_bus().publish(event, data)
    except Exception as exc:  # 事件总线绝不能拖垮业务调用
        logger.warning("事件发布失败: event=%s error=%s", event, exc)
        return None
