"""混音任务注册表资源上限测试（2026-11-28 审查 P1 #4）。

覆盖：
- 注册表容量上限：插入 N+1 条终态记录后最旧记录被淘汰
- 运行中的记录不被容量淘汰
- 终态记录 TTL 过期淘汰
- ``shutdown_mixdowns()`` 取消后台 task 并把未收敛记录标记 failed
"""
from __future__ import annotations

import asyncio
import os
import sys
from datetime import datetime, timedelta

import pytest

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

import workstation.api.projects as projects_api  # noqa: E402


def _record(task_id: str, status: str = "completed", finished_at: str | None = None) -> dict:
    now = finished_at or datetime.now().astimezone().isoformat(timespec="seconds")
    return {
        "task_id": task_id,
        "project_id": "proj-1",
        "status": status,
        "stage": "done" if status == "completed" else "mix",
        "progress": 1.0 if status == "completed" else 0.2,
        "error": None,
        "audio_url": None,
        "filename": f"{task_id}.wav",
        "created_at": now,
        "finished_at": now if status in ("completed", "failed") else None,
    }


@pytest.fixture(autouse=True)
def _isolate_registry(monkeypatch):
    """每个用例独立注册表（模块级 dict 由 conftest 共享，需显式隔离）。"""
    monkeypatch.setattr(projects_api, "_mixdown_tasks", {})
    monkeypatch.setattr(projects_api, "_mixdown_bg_tasks", {})
    monkeypatch.setattr(projects_api, "_MIXDOWN_MAX_TASKS", 3)
    yield


def test_capacity_evicts_oldest_terminal_record():
    """插入容量上限 +1 条终态记录 → 最旧的被淘汰，最新的保留。"""
    for index in range(3):
        projects_api._register_mixdown_task(_record(f"task-{index}"))
    assert len(projects_api._mixdown_tasks) == 3

    projects_api._register_mixdown_task(_record("task-3"))
    registry = projects_api._mixdown_tasks
    assert len(registry) == 3
    assert "task-0" not in registry  # 最旧被淘汰
    assert {"task-1", "task-2", "task-3"} <= set(registry)


def test_capacity_never_evicts_running_tasks():
    """运行中的记录不被容量淘汰（宁可超出上限）。"""
    projects_api._register_mixdown_task(_record("running-1", status="running"))
    projects_api._register_mixdown_task(_record("running-2", status="running"))
    projects_api._register_mixdown_task(_record("running-3", status="running"))
    projects_api._register_mixdown_task(_record("done-1"))

    registry = projects_api._mixdown_tasks
    assert {"running-1", "running-2", "running-3"} <= set(registry)
    assert len(registry) == 4  # 无可淘汰终态以外的记录 → 保持运行中记录


def test_ttl_evicts_expired_terminal_record():
    """终态记录超过 TTL → 下一次登记时淘汰。"""
    expired = (datetime.now().astimezone() - timedelta(seconds=7200)).isoformat(
        timespec="seconds"
    )
    projects_api._register_mixdown_task(_record("old", finished_at=expired))
    assert "old" in projects_api._mixdown_tasks

    projects_api._register_mixdown_task(_record("fresh"))
    assert "old" not in projects_api._mixdown_tasks
    assert "fresh" in projects_api._mixdown_tasks


@pytest.mark.asyncio
async def test_shutdown_mixdowns_cancels_and_marks_failed():
    """shutdown_mixdowns：取消在跑 task，未收敛记录标记 failed 并清空 bg 表。"""
    task_id = "task-shutdown"
    projects_api._register_mixdown_task(_record(task_id, status="running"))

    started = asyncio.Event()

    async def _long_running() -> None:
        started.set()
        await asyncio.sleep(60)

    bg = asyncio.get_running_loop().create_task(_long_running())
    projects_api._mixdown_bg_tasks[task_id] = bg
    await started.wait()

    cancelled = projects_api.shutdown_mixdowns()
    assert cancelled == 1
    assert projects_api._mixdown_bg_tasks == {}
    record = projects_api._mixdown_tasks[task_id]
    assert record["status"] == "failed"
    assert "关闭" in record["error"]

    await asyncio.sleep(0)  # 让取消生效，避免 pending task 告警
    assert bg.cancelled() or bg.done()


def test_shutdown_mixdowns_without_tasks_is_noop():
    """无在跑任务 → 返回 0，不抛异常。"""
    assert projects_api.shutdown_mixdowns() == 0
