"""Task 1「引擎安装任务 API」测试（spec `fix-engine-install-library-conflict-compose-ui`）。

覆盖：
- POST /api/svc/engines/{id}/install：成功启动、运行中复用 task_id（不启第二个子进程）、
  成功后再次触发返回新 task_id、内置 sovits_svc 400、未知引擎 400、dry_run 字段 422；
- GET  /api/svc/engines/{id}/install：idle 空态、轮询状态流转、事件/日志上限；
- 子进程完全 mock（monkeypatch ``_spawn_install_process``），不联网、不落盘安装。
"""
from __future__ import annotations

import asyncio
import json
import os
import sys

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.main import create_app  # noqa: E402
from workstation.services.svc import install_manager, registry  # noqa: E402


class _FakeStream:
    """异步可迭代的假子进程输出流（可被 gate 阻塞，模拟运行中）。"""

    def __init__(self, lines, gate: asyncio.Event | None = None):
        self._lines = [
            line.encode("utf-8") if isinstance(line, str) else line for line in lines
        ]
        self._gate = gate

    def __aiter__(self):
        async def generator():
            if self._gate is not None:
                await self._gate.wait()
            for line in self._lines:
                yield line

        return generator()


class _FakeProcess:
    """最小子进程替身：stdout/stderr 可迭代 + wait/terminate/kill。"""

    def __init__(self, stdout=(), stderr=(), returncode: int = 0, gate=None):
        self.stdout = _FakeStream(list(stdout), gate)
        self.stderr = _FakeStream(list(stderr))
        self._final_returncode = returncode
        self.returncode: int | None = None
        self.terminated = False
        self.killed = False

    async def wait(self) -> int:
        self.returncode = self._final_returncode
        return self._final_returncode

    def terminate(self) -> None:
        self.terminated = True

    def kill(self) -> None:
        self.killed = True


def _patch_spawn(monkeypatch, processes: list[_FakeProcess]) -> list[tuple]:
    """替换安装管理器内部子进程工厂，并记录每次启动的 argv。"""
    calls: list[tuple] = []

    async def fake_spawn(*args, **kwargs):
        calls.append((args, kwargs))
        return processes.pop(0)

    monkeypatch.setattr(install_manager, "_spawn_install_process", fake_spawn)
    return calls


@pytest_asyncio.fixture
async def manager(monkeypatch):
    """每个用例注入独立管理器单例，避免跨用例任务残留。"""
    instance = install_manager.SvcInstallManager()
    monkeypatch.setattr(install_manager, "_manager_instance", instance)
    yield instance
    await instance.shutdown()


@pytest_asyncio.fixture
async def client():
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac


async def _poll(client: AsyncClient, engine_id: str, *, attempts: int = 300) -> dict:
    """轮询 GET 直到任务离开 running（成功/失败）。"""
    for _ in range(attempts):
        response = await client.get(f"/api/svc/engines/{engine_id}/install")
        assert response.status_code == 200, response.text
        body = response.json()
        if body["status"] != install_manager.STATUS_RUNNING:
            return body
        await asyncio.sleep(0.01)
    raise AssertionError(f"{engine_id} 安装任务未在预期时间内结束")


def test_build_install_command_never_adds_dry_run():
    """命令只含 --engine/--json-events；device/mirror 仅显式提供时追加。"""
    base = install_manager.build_install_command("seedvc")
    assert base[0] == sys.executable
    assert base[1].replace("\\", "/").endswith("tools/install_svc_engine.py")
    assert base[2:] == ["--engine", "seedvc", "--json-events"]
    assert "--dry-run" not in base

    explicit = install_manager.build_install_command(
        "yingmusic", device="cpu", mirror="modelscope"
    )
    assert explicit[explicit.index("--device") + 1] == "cpu"
    assert explicit[explicit.index("--mirror") + 1] == "modelscope"
    assert "--dry-run" not in explicit

    empty = install_manager.build_install_command("seedvc", device="", mirror=None)
    assert "--device" not in empty
    assert "--mirror" not in empty


@pytest.mark.asyncio
async def test_install_get_idle_before_any_task(client, manager):
    response = await client.get("/api/svc/engines/seedvc/install")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == install_manager.STATUS_IDLE
    assert body["task_id"] is None
    assert body["events"] == []
    assert body["log_tail"] == []
    assert body["exit_code"] is None
    assert body["error"] is None


@pytest.mark.asyncio
async def test_install_success_parses_events_and_invalidates_readiness(
    client, manager, monkeypatch
):
    stdout = [
        '{"event":"plan","plan":{"engine":"seedvc"}}',
        '{"event":"step","step":"clone","status":"ok"}',
        "非 JSON 的人类可读行",
        '{"event":"step","step":"manifest","status":"ready"}',
        '{"event":"exit_code","code":0}',
    ]
    process = _FakeProcess(stdout=stdout, stderr=["git: warning: shallow clone"], returncode=0)
    calls = _patch_spawn(monkeypatch, [process])
    invalidated: list[str | None] = []
    monkeypatch.setattr(
        registry, "invalidate_readiness", lambda engine_id=None: invalidated.append(engine_id)
    )

    response = await client.post("/api/svc/engines/seedvc/install", json={})
    assert response.status_code == 200
    started = response.json()
    assert started["status"] == install_manager.STATUS_RUNNING
    assert started["task_id"]

    args = list(calls[0][0])
    assert args[2:] == ["--engine", "seedvc", "--json-events"]
    assert "--dry-run" not in args
    assert len(calls) == 1

    body = await _poll(client, "seedvc")
    assert body["status"] == install_manager.STATUS_SUCCEEDED
    assert body["task_id"] == started["task_id"]
    assert body["exit_code"] == 0
    assert body["error"] is None
    assert [event["event"] for event in body["events"]] == [
        "plan",
        "step",
        "step",
        "exit_code",
    ]
    assert "非 JSON 的人类可读行" in body["log_tail"]
    assert "git: warning: shallow clone" in body["log_tail"]
    assert invalidated == ["seedvc"]


@pytest.mark.asyncio
async def test_install_failure_reports_readable_error(client, manager, monkeypatch):
    stdout = [
        '{"event":"step","step":"weights","status":"running"}',
        '{"event":"error","message":"权重下载失败: HTTP 403 Forbidden","code":"INSTALL_FAILED"}',
        '{"event":"exit_code","code":1}',
    ]
    process = _FakeProcess(stdout=stdout, stderr=["pip: could not resolve"], returncode=1)
    _patch_spawn(monkeypatch, [process])
    invalidated: list[str | None] = []
    monkeypatch.setattr(
        registry, "invalidate_readiness", lambda engine_id=None: invalidated.append(engine_id)
    )

    response = await client.post("/api/svc/engines/yingmusic/install")
    assert response.status_code == 200

    body = await _poll(client, "yingmusic")
    assert body["status"] == install_manager.STATUS_FAILED
    assert body["exit_code"] == 1
    assert "权重下载失败" in body["error"]
    assert invalidated == []


@pytest.mark.asyncio
async def test_repeated_install_reuses_running_task_and_single_process(
    client, manager, monkeypatch
):
    gate = asyncio.Event()
    process = _FakeProcess(
        stdout=['{"event":"exit_code","code":0}'], returncode=0, gate=gate
    )
    calls = _patch_spawn(monkeypatch, [process])

    first = await client.post("/api/svc/engines/seedvc/install", json={})
    second = await client.post("/api/svc/engines/seedvc/install", json={})
    assert first.status_code == 200
    assert second.status_code == 200
    assert first.json()["task_id"] == second.json()["task_id"]
    assert first.json()["status"] == install_manager.STATUS_RUNNING
    assert len(calls) == 1

    gate.set()
    body = await _poll(client, "seedvc")
    assert body["status"] == install_manager.STATUS_SUCCEEDED


@pytest.mark.asyncio
async def test_install_after_success_creates_new_task_id(client, manager, monkeypatch):
    calls = _patch_spawn(
        monkeypatch,
        [
            _FakeProcess(stdout=['{"event":"exit_code","code":0}'], returncode=0),
            _FakeProcess(stdout=['{"event":"exit_code","code":0}'], returncode=0),
        ],
    )

    first = await client.post("/api/svc/engines/seedvc/install", json={})
    await _poll(client, "seedvc")
    second = await client.post("/api/svc/engines/seedvc/install", json={})
    assert second.status_code == 200
    assert second.json()["status"] == install_manager.STATUS_RUNNING
    assert second.json()["task_id"] != first.json()["task_id"]
    assert len(calls) == 2
    await _poll(client, "seedvc")


@pytest.mark.asyncio
async def test_events_and_log_tail_are_capped(client, manager, monkeypatch):
    stdout = [
        json.dumps({"event": "step", "step": "s", "status": "ok", "index": index})
        for index in range(250)
    ]
    stderr = [f"stderr line {index}" for index in range(150)]
    _patch_spawn(
        monkeypatch, [_FakeProcess(stdout=stdout, stderr=stderr, returncode=0)]
    )

    response = await client.post("/api/svc/engines/seedvc/install", json={})
    assert response.status_code == 200

    body = await _poll(client, "seedvc")
    assert body["status"] == install_manager.STATUS_SUCCEEDED
    assert len(body["events"]) == install_manager.EVENTS_CAPACITY == 200
    assert body["events"][0]["index"] == 50
    assert body["events"][-1]["index"] == 249
    assert len(body["log_tail"]) == install_manager.LOG_TAIL_CAPACITY == 100
    assert body["log_tail"][0] == "stderr line 50"
    assert body["log_tail"][-1] == "stderr line 149"


@pytest.mark.asyncio
async def test_builtin_and_unknown_engine_400_without_spawning(client, manager, monkeypatch):
    calls = _patch_spawn(monkeypatch, [])

    builtin = await client.post("/api/svc/engines/sovits_svc/install", json={})
    assert builtin.status_code == 400
    assert builtin.json()["detail"]["code"] == "SVC_ENGINE_BUILTIN"

    unknown = await client.post("/api/svc/engines/nope/install", json={})
    assert unknown.status_code == 400
    assert unknown.json()["detail"]["code"] == "SVC_ENGINE_UNKNOWN"

    assert calls == []


@pytest.mark.asyncio
async def test_dry_run_cannot_be_requested_via_api(client, manager, monkeypatch):
    """dry_run 等未声明字段被 422 拒绝，绝不启动子进程。"""
    calls = _patch_spawn(monkeypatch, [])

    response = await client.post(
        "/api/svc/engines/seedvc/install", json={"dry_run": True}
    )
    assert response.status_code == 422
    assert calls == []
    assert install_manager.get_install_status("seedvc")["status"] == install_manager.STATUS_IDLE
