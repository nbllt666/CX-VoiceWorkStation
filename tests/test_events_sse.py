"""事件流测试（Task 12.3 / spec R18）。

覆盖：
- EventBus：单调 id、环形缓冲上限、replay 顺序与缺口判定、订阅投递
- GET /api/events（SSE，真实 uvicorn）：Last-Event-ID 重放、实时 task.updated、heartbeat
- 缺口 → `resync` 事件；`events.enabled=false` → 503
- 业务侧 emit 接线：task.updated / song.created / song.deleted / draft.updated / draft.deleted
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import time
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.config import get_settings  # noqa: E402
from workstation.events import get_event_bus, reset_event_bus  # noqa: E402
from workstation.main import create_app  # noqa: E402
from workstation.music import draft_registry  # noqa: E402
from workstation.services.song_pipeline import SongTask, get_song_pipeline  # noqa: E402
from tests.live_server import LiveServer  # noqa: E402

_SEED_SCORE = {
    "title": "事件测试歌",
    "bpm": 120,
    "melody": [{"pitch": "C4", "beats": 1.0, "lyric": "你"}],
    "chords": [],
}


@pytest.fixture(autouse=True)
def _bus(tmp_path, monkeypatch):
    """每个测试重建事件总线（环形大小/心跳按需覆盖），并隔离草稿目录。"""
    monkeypatch.setattr(get_settings().events, "ring_size", 200)
    monkeypatch.setattr(get_settings().events, "heartbeat_seconds", 1)
    monkeypatch.setattr(draft_registry, "_drafts_dir_abs", lambda: str(tmp_path / "drafts"))
    draft_registry._REGISTRY.clear()
    reset_event_bus()
    yield
    reset_event_bus()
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


@pytest.fixture
def live_server(tmp_path, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings.music, "songs_dir", str(tmp_path / "songs"))
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(tmp_path / "svc"))
    monkeypatch.setattr(settings.projects, "data_dir", str(tmp_path / "projects"))
    live = LiveServer(create_app())
    base_url = live.start()
    try:
        yield base_url
    finally:
        live.stop()


def _line_iterator(resp):
    """复用单个 aiter_lines 迭代器（httpx 响应体只能流式消费一次）。"""
    iterator = getattr(resp, "_cvs_line_iterator", None)
    if iterator is None:
        iterator = resp.aiter_lines()
        setattr(resp, "_cvs_line_iterator", iterator)
    return iterator


async def _next_event(resp, timeout: float = 6.0) -> dict:
    """读取下一个含 `event:` 的 SSE 块（跳过注释/retry/空块）。"""
    deadline = time.monotonic() + timeout
    event: dict = {}
    iterator = _line_iterator(resp)
    while True:
        remaining = max(0.1, deadline - time.monotonic())
        line = await asyncio.wait_for(iterator.__anext__(), remaining)
        if line == "":
            if "event" in event:
                return event
            event = {}
            continue
        if line.startswith(":"):
            continue
        if line.startswith("event:"):
            event["event"] = line.split(":", 1)[1].strip()
        elif line.startswith("data:"):
            event["data"] = json.loads(line.split(":", 1)[1].strip())
        elif line.startswith("id:"):
            event["id"] = int(line.split(":", 1)[1].strip())


# ---------------------------------------------------------------------------
# EventBus 单元行为
# ---------------------------------------------------------------------------


def test_bus_ids_and_ring_capacity(monkeypatch):
    monkeypatch.setattr(get_settings().events, "ring_size", 3)
    reset_event_bus()
    bus = get_event_bus()
    assert bus.ring_size == 3
    for index in range(5):
        event = bus.publish("task.updated", {"n": index})
        assert event.id == index + 1
    assert len(bus) == 3
    assert [item.id for item in bus.snapshot()] == [3, 4, 5]
    assert bus.last_id == 5


def test_bus_replay_and_gap(monkeypatch):
    monkeypatch.setattr(get_settings().events, "ring_size", 3)
    reset_event_bus()
    bus = get_event_bus()
    for index in range(5):
        bus.publish("draft.updated", {"n": index})

    events, gap = bus.replay(1)
    assert gap is True  # 2 已被淘汰
    assert [item.id for item in events] == [3, 4, 5]

    events, gap = bus.replay(3)
    assert gap is False
    assert [item.id for item in events] == [4, 5]

    events, gap = bus.replay(5)
    assert events == [] and gap is False


@pytest.mark.asyncio
async def test_bus_subscribe_delivery():
    bus = get_event_bus()
    token, queue = bus.subscribe(asyncio.get_running_loop())
    bus.publish("song.created", {"song_id": "s1"})
    item = await asyncio.wait_for(queue.get(), timeout=2)
    assert item.event == "song.created"
    assert item.data["song_id"] == "s1"
    bus.unsubscribe(token)
    assert bus.subscriber_count == 0


# ---------------------------------------------------------------------------
# SSE 端点（真实 uvicorn）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_sse_last_event_id_replay(live_server):
    bus = get_event_bus()
    first = bus.publish("task.updated", {"song_id": "s1", "progress": 0.2})
    second = bus.publish("draft.updated", {"draft_id": "d1", "version": 3})

    async with httpx.AsyncClient(base_url=live_server, timeout=10, trust_env=False) as client:
        async with client.stream(
            "GET", "/api/events", headers={"Last-Event-ID": str(first.id)}
        ) as resp:
            assert resp.status_code == 200
            assert resp.headers["content-type"].startswith("text/event-stream")
            event = await _next_event(resp)
            assert event["event"] == "draft.updated"
            assert event["id"] == second.id
            assert event["data"]["draft_id"] == "d1"


@pytest.mark.asyncio
async def test_sse_realtime_task_updated(live_server, tmp_path):
    """订阅后流水线状态落盘 → 实时 task.updated（SSE 端到端 ≤1s 量级）。"""
    pipeline = get_song_pipeline()
    record = SongTask(song_id="song-sse-1", title="实时歌", created_at="2026-11-01T10:00:00+08:00")
    record.status = "running"
    record.stage = "vocal"
    record.progress = 0.5

    async with httpx.AsyncClient(base_url=live_server, timeout=10, trust_env=False) as client:
        async with client.stream("GET", "/api/events") as resp:
            assert resp.status_code == 200
            # 读到首帧注释后再发布，确保订阅已建立
            await asyncio.wait_for(_line_iterator(resp).__anext__(), 5)
            pipeline._write_metadata(record)  # noqa: SLF001 - 触发 task.updated
            event = await _next_event(resp)
            assert event["event"] == "task.updated"
            assert event["data"]["song_id"] == "song-sse-1"
            assert event["data"]["stage"] == "vocal"


@pytest.mark.asyncio
async def test_sse_disconnect_reclaims_subscriber_and_ring(live_server, monkeypatch):
    """#57：客户端断开 → 订阅者被移除、环形缓冲不泄漏（不累积）。"""
    monkeypatch.setattr(get_settings().events, "ring_size", 5)
    reset_event_bus()
    bus = get_event_bus()

    async with httpx.AsyncClient(base_url=live_server, timeout=10, trust_env=False) as client:
        async with client.stream("GET", "/api/events") as resp:
            assert resp.status_code == 200
            # 读到首帧注释后确认订阅已建立（sse.py 在生成器启动时 subscribe）
            await asyncio.wait_for(_line_iterator(resp).__anext__(), 5)
            deadline = time.monotonic() + 5
            while bus.subscriber_count != 1 and time.monotonic() < deadline:
                await asyncio.sleep(0.05)
            assert bus.subscriber_count == 1

    # 退出 stream 上下文 = 客户端断开 → 生成器 finally 退订
    deadline = time.monotonic() + 6
    while bus.subscriber_count != 0 and time.monotonic() < deadline:
        await asyncio.sleep(0.05)
    assert bus.subscriber_count == 0, "客户端断开后订阅者未被移除"

    # 环形缓冲按 ring_size 截断，不随发布次数增长
    for index in range(5 * 2 + 3):
        bus.publish("task.updated", {"n": index})
    assert len(bus) == 5
    assert bus.subscriber_count == 0


@pytest.mark.asyncio
async def test_sse_heartbeat(live_server):
    async with httpx.AsyncClient(base_url=live_server, timeout=10, trust_env=False) as client:
        async with client.stream("GET", "/api/events") as resp:
            event = await _next_event(resp, timeout=5)
            assert event["event"] == "heartbeat"
            assert "timestamp" in event["data"]


@pytest.mark.asyncio
async def test_sse_resync_on_gap(live_server, monkeypatch):
    monkeypatch.setattr(get_settings().events, "ring_size", 2)
    reset_event_bus()
    bus = get_event_bus()
    for index in range(4):
        bus.publish("task.updated", {"n": index})

    async with httpx.AsyncClient(base_url=live_server, timeout=10, trust_env=False) as client:
        async with client.stream("GET", "/api/events", headers={"Last-Event-ID": "0"}) as resp:
            first = await _next_event(resp)
            assert first["event"] == "resync"
            assert "环形缓冲" in first["data"]["reason"]
            replayed = await _next_event(resp)
            assert replayed["event"] == "task.updated"
            assert replayed["id"] >= 3


@pytest.mark.asyncio
async def test_events_endpoint_disabled(client, monkeypatch):
    monkeypatch.setattr(get_settings().events, "enabled", False)
    resp = await client.get("/api/events")
    assert resp.status_code == 503
    assert "事件流未启用" in resp.json()["detail"]


# ---------------------------------------------------------------------------
# 业务侧 emit 接线
# ---------------------------------------------------------------------------


def test_draft_events_emitted(tmp_path, monkeypatch):
    created = draft_registry.create_draft(_SEED_SCORE)
    assert created["success"] is True
    draft_id = created["draft_id"]

    edited = draft_registry.execute_command(
        draft_id, "add_note", {"draft_id": draft_id, "track": "melody", "pitch": "E4", "beats": 1.0}
    )
    assert edited["success"] is True
    deleted = draft_registry.delete_draft(draft_id)
    assert deleted is True

    names = [event.event for event in get_event_bus().snapshot()]
    assert "draft.updated" in names
    assert "draft.deleted" in names


@pytest.mark.asyncio
async def test_song_deleted_event(client, tmp_path, monkeypatch):
    songs_dir = Path(get_settings().music.songs_dir)
    song_dir = songs_dir / "song-del-1"
    song_dir.mkdir(parents=True)
    (song_dir / "metadata.json").write_text(
        json.dumps(
            {
                "song_id": "song-del-1",
                "title": "删除测试",
                "status": "completed",
                "created_at": "2026-11-01T10:00:00+08:00",
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    resp = await client.delete("/api/music/songs/song-del-1")
    assert resp.status_code == 200
    events = get_event_bus().snapshot()
    assert any(event.event == "song.deleted" and event.data["song_id"] == "song-del-1" for event in events)
