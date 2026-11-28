"""SVC 引擎在线安装任务管理器（spec `fix-engine-install-library-conflict-compose-ui` Task 1）。

单 worker 前提：任务表仅存在于进程内，按 engine id 去重。

- ``start()``：运行中（running）复用同一 ``task_id``；``idle/succeeded/failed``
  再次触发创建新任务（重新安装）。
- 子进程：``sys.executable tools/install_svc_engine.py --engine <id> --json-events``；
  ``--device`` / ``--mirror`` 仅在调用方显式提供时追加；**不暴露 ``--dry-run``**。
- stdout 逐行 JSON 事件保留最近 200 条；stderr 与非 JSON 行进入 ``log_tail``（上限 100 行）。
- 退出码 0 → ``succeeded`` 并调用 ``registry.invalidate_readiness()``；非 0 → ``failed``
  并给出可读错误摘要。失败不写任何引擎产物（由安装器保证绝不写 ``engine.json``）。
- ``shutdown()``：终止残留子进程、取消读取任务、清空任务表，供 lifespan 关闭段调用。
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import uuid
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from workstation.services.svc import registry

logger = logging.getLogger(__name__)

_PROJECT_ROOT = Path(__file__).resolve().parents[3]
_INSTALL_SCRIPT = _PROJECT_ROOT / "tools" / "install_svc_engine.py"

# 可在线安装的零样本引擎；sovits_svc 为内置引擎，不提供安装
INSTALLABLE_ENGINES: tuple[str, ...] = ("seedvc", "yingmusic")
BUILTIN_ENGINES: tuple[str, ...] = ("sovits_svc",)

STATUS_IDLE = "idle"
STATUS_RUNNING = "running"
STATUS_SUCCEEDED = "succeeded"
STATUS_FAILED = "failed"

EVENTS_CAPACITY = 200
LOG_TAIL_CAPACITY = 100
_SHUTDOWN_TIMEOUT_SECONDS = 3.0


async def _spawn_install_process(*args: Any, **kwargs: Any) -> Any:
    """默认子进程工厂（独立函数便于测试 monkeypatch）。"""
    return await asyncio.create_subprocess_exec(*args, **kwargs)


def _now_iso() -> str:
    """返回本地时区 ISO 时间戳（秒级，供任务状态展示）。"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def build_install_command(
    engine_id: str,
    *,
    device: str | None = None,
    mirror: str | None = None,
) -> list[str]:
    """构造安装 CLI 命令；可选参数仅在显式提供时追加，永不追加 ``--dry-run``。"""
    command = [
        sys.executable,
        str(_INSTALL_SCRIPT),
        "--engine",
        engine_id,
        "--json-events",
    ]
    if device and str(device).strip():
        command.extend(["--device", str(device).strip()])
    if mirror and str(mirror).strip():
        command.extend(["--mirror", str(mirror).strip()])
    return command


def _decode_line(raw: Any) -> str:
    """把子进程输出行解码为去尾换行的字符串（非法字节替换而非抛错）。"""
    if isinstance(raw, (bytes, bytearray)):
        return raw.decode("utf-8", errors="replace").strip()
    return str(raw).strip()


@dataclass
class InstallTask:
    """单个引擎的安装任务状态（进程内，不持久化）。"""

    engine_id: str
    task_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    status: str = STATUS_RUNNING
    events: deque[dict[str, Any]] = field(
        default_factory=lambda: deque(maxlen=EVENTS_CAPACITY)
    )
    log_tail: deque[str] = field(
        default_factory=lambda: deque(maxlen=LOG_TAIL_CAPACITY)
    )
    exit_code: int | None = None
    error: str = ""
    started_at: str = field(default_factory=_now_iso)
    finished_at: str | None = None
    process: Any | None = None
    reader: asyncio.Task | None = None

    def to_dict(self) -> dict[str, Any]:
        """转为 API 响应字典（``error`` 为空时输出 null）。"""
        return {
            "engine": self.engine_id,
            "task_id": self.task_id,
            "status": self.status,
            "events": list(self.events),
            "log_tail": list(self.log_tail),
            "exit_code": self.exit_code,
            "error": self.error or None,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
        }


def _error_summary(task: InstallTask, exit_code: int) -> str:
    """从 error 事件 / log_tail 尾行 / 退出码推导可读错误摘要。"""
    for event in reversed(task.events):
        if not isinstance(event, dict):
            continue
        message = event.get("message")
        if event.get("event") == "error" and message:
            return str(message)
    if task.log_tail:
        return task.log_tail[-1]
    return f"安装进程退出码 {exit_code}，未返回错误详情"


class SvcInstallManager:
    """按 engine id 去重的安装任务管理器（模块级单例的载体）。"""

    def __init__(self) -> None:
        self._tasks: dict[str, InstallTask] = {}

    def get(self, engine_id: str) -> InstallTask | None:
        """返回指定引擎当前任务（无任务返回 None）。"""
        return self._tasks.get(engine_id)

    def status(self, engine_id: str) -> dict[str, Any]:
        """返回 GET 视图；无任务时为 idle 空态。"""
        task = self._tasks.get(engine_id)
        if task is None:
            return {
                "engine": engine_id,
                "task_id": None,
                "status": STATUS_IDLE,
                "events": [],
                "log_tail": [],
                "exit_code": None,
                "error": None,
                "started_at": None,
                "finished_at": None,
            }
        return task.to_dict()

    async def start(
        self,
        engine_id: str,
        *,
        device: str | None = None,
        mirror: str | None = None,
    ) -> dict[str, Any]:
        """启动（或复用）安装任务并返回任务快照。"""
        current = self._tasks.get(engine_id)
        if current is not None and current.status == STATUS_RUNNING:
            return current.to_dict()

        task = InstallTask(engine_id=engine_id)
        self._tasks[engine_id] = task

        command = build_install_command(engine_id, device=device, mirror=mirror)
        env = os.environ.copy()
        env.update(
            {
                "PYTHONPATH": str(_PROJECT_ROOT),
                "PYTHONUNBUFFERED": "1",
                "PYTHONIOENCODING": "utf-8",
            }
        )
        try:
            task.process = await _spawn_install_process(
                *command,
                cwd=str(_PROJECT_ROOT),
                env=env,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except Exception as exc:  # noqa: BLE001 - 启动失败降级为可读 failed 任务
            task.status = STATUS_FAILED
            task.exit_code = -1
            task.error = f"启动安装进程失败: {exc}"
            task.finished_at = _now_iso()
            logger.error("SVC 引擎安装进程启动失败: engine=%s error=%s", engine_id, exc)
            return task.to_dict()

        task.reader = asyncio.create_task(self._consume(task))
        logger.info(
            "SVC 引擎安装任务启动: engine=%s task=%s", engine_id, task.task_id
        )
        return task.to_dict()

    async def _consume(self, task: InstallTask) -> None:
        """并发读取 stdout/stderr，等待退出并落定任务终态。"""
        process = task.process
        stderr_reader = asyncio.create_task(self._read_stderr(task, process))
        try:
            stream = getattr(process, "stdout", None)
            if stream is not None:
                async for raw in stream:
                    self._handle_stdout_line(task, raw)
        except Exception as exc:  # noqa: BLE001 - 读取异常记录后仍等待退出码
            task.log_tail.append(f"读取安装输出失败: {exc}")
        finally:
            try:
                await stderr_reader
            except Exception:  # noqa: BLE001 - stderr 读取失败不阻断收尾
                pass
            try:
                exit_code = await process.wait()
            except Exception as exc:  # noqa: BLE001 - 等待失败按 -1 处理
                exit_code = -1
                task.log_tail.append(f"等待安装进程失败: {exc}")
            self._finalize(task, exit_code)

    async def _read_stderr(self, task: InstallTask, process: Any) -> None:
        """把 stderr 行写入 log_tail（有上限）。"""
        stream = getattr(process, "stderr", None)
        if stream is None:
            return
        try:
            async for raw in stream:
                line = _decode_line(raw)
                if line:
                    task.log_tail.append(line)
        except Exception as exc:  # noqa: BLE001 - stderr 读取失败只记录
            task.log_tail.append(f"读取 stderr 失败: {exc}")

    def _handle_stdout_line(self, task: InstallTask, raw: Any) -> None:
        """解析单行 stdout：合法 JSON 事件入 events，其余入 log_tail。"""
        line = _decode_line(raw)
        if not line:
            return
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            task.log_tail.append(line)
            return
        if not isinstance(event, dict) or "event" not in event:
            task.log_tail.append(line)
            return
        task.events.append(event)

    def _finalize(self, task: InstallTask, exit_code: int) -> None:
        """按退出码落定 succeeded/failed，并在成功时失效就绪缓存。

        ``registry.invalidate_readiness`` 同时清理注册表级就绪缓存与引擎适配器
        自身的预检缓存（``yingmusic._precheck_cache`` 的 60s TTL），避免安装成功后
        最长 60s 内仍报未就绪（P1 #20 假未就绪）。
        """
        task.exit_code = exit_code
        task.finished_at = _now_iso()
        task.process = None
        if exit_code == 0:
            task.status = STATUS_SUCCEEDED
            task.error = ""
            try:
                registry.invalidate_readiness(task.engine_id)
            except Exception as exc:  # noqa: BLE001 - 缓存失效失败不改变成功语义
                logger.warning(
                    "SVC 就绪缓存失效失败: engine=%s error=%s", task.engine_id, exc
                )
            logger.info(
                "SVC 引擎安装成功: engine=%s task=%s", task.engine_id, task.task_id
            )
            return
        task.status = STATUS_FAILED
        task.error = _error_summary(task, exit_code)
        logger.error(
            "SVC 引擎安装失败: engine=%s task=%s exit=%s error=%s",
            task.engine_id,
            task.task_id,
            exit_code,
            task.error,
        )

    async def shutdown(self) -> None:
        """终止残留子进程并清空任务表（服务关闭时调用，尽力清理）。"""
        tasks = list(self._tasks.values())
        self._tasks.clear()
        for task in tasks:
            if task.reader is not None and not task.reader.done():
                task.reader.cancel()
            process = task.process
            if process is None:
                continue
            try:
                process.terminate()
            except Exception:  # noqa: BLE001 - 进程可能已退出
                pass
            try:
                await asyncio.wait_for(
                    process.wait(), timeout=_SHUTDOWN_TIMEOUT_SECONDS
                )
            except asyncio.TimeoutError:
                try:
                    process.kill()
                except Exception:  # noqa: BLE001 - 已退出或无 kill
                    pass
            except Exception:  # noqa: BLE001 - 回收失败不阻断关闭
                pass


# ---------------------------------------------------------------------------
# 模块级单例（与 get_song_pipeline / get_cxfc_registration 模式一致）
# ---------------------------------------------------------------------------

_manager_instance: SvcInstallManager | None = None


def get_install_manager() -> SvcInstallManager:
    """获取 SvcInstallManager 稳定单例。"""
    global _manager_instance
    if _manager_instance is None:
        _manager_instance = SvcInstallManager()
    return _manager_instance


async def start_install(
    engine_id: str,
    *,
    device: str | None = None,
    mirror: str | None = None,
) -> dict[str, Any]:
    """启动（或复用）指定引擎的安装任务。"""
    return await get_install_manager().start(engine_id, device=device, mirror=mirror)


def get_install_status(engine_id: str) -> dict[str, Any]:
    """返回指定引擎安装任务状态（无任务为 idle）。"""
    return get_install_manager().status(engine_id)


async def shutdown_install_manager() -> None:
    """lifespan 关闭入口：仅关闭已创建的单例，避免无谓实例化。"""
    global _manager_instance
    manager = _manager_instance
    _manager_instance = None
    if manager is not None:
        await manager.shutdown()
