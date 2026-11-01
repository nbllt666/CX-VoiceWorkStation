"""有界任务队列 + ProcessPool（默认并发 1）。

语义：
- `submit(func, *args, **kwargs)` 返回 `concurrent.futures.Future`；超过 `max_pending`
  个未完成任务时立即抛 `JobQueueFullError`（不阻塞事件循环，由 API 层映射 503）；
- CPU 密集纯函数进 `ProcessPoolExecutor`（默认 1 进程），状态留在主进程（单 worker 约束）；
- 传入 `executor` 可注入替身（测试/线程池），缺省按需创建 `ProcessPoolExecutor(max_workers=1)`。

注意：进池函数必须可 pickle（模块级纯函数）；不得在子进程中访问内存草稿/流水线单例。
"""
from __future__ import annotations

import logging
import threading
from concurrent.futures import Executor, Future, ProcessPoolExecutor
from typing import Any, Callable, Optional

logger = logging.getLogger(__name__)

DEFAULT_MAX_PENDING = 8


class JobQueueFullError(RuntimeError):
    """队列已满（未完成任务数达到 max_pending）。"""

    status_code = 503

    def __init__(self, message: str = "重任务队列已满，请稍后重试"):
        super().__init__(message)


class JobQueue:
    """有界提交门 + 进程池执行器。

    Args:
        max_pending: 未完成任务上限（运行中 + 排队中）
        max_workers: 进程池并发（默认 1）
        executor: 注入执行器（缺省按需创建 ProcessPoolExecutor）
    """

    def __init__(
        self,
        max_pending: int = DEFAULT_MAX_PENDING,
        max_workers: int = 1,
        executor: Optional[Executor] = None,
    ):
        self._max_pending = max(1, int(max_pending))
        self._max_workers = max(1, int(max_workers))
        self._executor: Optional[Executor] = executor
        self._owns_executor = executor is None
        self._lock = threading.Lock()
        self._outstanding = 0
        self._closed = False

    # -- 属性 ---------------------------------------------------------------

    @property
    def max_pending(self) -> int:
        return self._max_pending

    @property
    def max_workers(self) -> int:
        return self._max_workers

    @property
    def outstanding(self) -> int:
        """未完成任务数（运行中 + 排队中）。"""
        with self._lock:
            return self._outstanding

    @property
    def available_slots(self) -> int:
        with self._lock:
            return max(0, self._max_pending - self._outstanding)

    # -- 执行器 -------------------------------------------------------------

    def _ensure_executor(self) -> Executor:
        if self._executor is None:
            self._executor = ProcessPoolExecutor(max_workers=self._max_workers)
        return self._executor

    # -- 提交 ---------------------------------------------------------------

    def submit(self, func: Callable[..., Any], *args: Any, **kwargs: Any) -> Future:
        """提交任务；队列满抛 `JobQueueFullError`。

        Raises:
            JobQueueFullError: 未完成任务数已达 max_pending
            RuntimeError: 队列已关闭
        """
        with self._lock:
            if self._closed:
                raise RuntimeError("任务队列已关闭")
            if self._outstanding >= self._max_pending:
                raise JobQueueFullError(
                    f"重任务队列已满（{self._outstanding}/{self._max_pending}），请稍后重试"
                )
            self._outstanding += 1
        try:
            future = self._ensure_executor().submit(func, *args, **kwargs)
        except Exception:
            with self._lock:
                self._outstanding -= 1
            raise
        future.add_done_callback(self._release)
        return future

    def _release(self, _future: Future) -> None:
        with self._lock:
            if self._outstanding > 0:
                self._outstanding -= 1

    def run(self, func: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
        """同步执行并等待结果（脚本/测试便利入口）。"""
        return self.submit(func, *args, **kwargs).result()

    # -- 生命周期 -----------------------------------------------------------

    def shutdown(self, wait: bool = False) -> None:
        """关闭队列；仅当执行器由本队列创建时才回收进程池。"""
        with self._lock:
            self._closed = True
            executor = self._executor
            owns = self._owns_executor
        if executor is not None and owns:
            executor.shutdown(wait=wait, cancel_futures=True)
        self._executor = None

    def status(self) -> dict[str, Any]:
        """队列状态（状态端点/调试使用）。"""
        with self._lock:
            return {
                "max_pending": self._max_pending,
                "max_workers": self._max_workers,
                "outstanding": self._outstanding,
                "closed": self._closed,
            }


# ---------------------------------------------------------------------------
# 模块级单例
# -------------------------------------------------------------------

_queue: Optional[JobQueue] = None


def get_job_queue() -> JobQueue:
    """获取重任务队列单例（惰性创建，不触发进程池启动）。"""
    global _queue
    if _queue is None:
        _queue = JobQueue()
    return _queue


def reset_job_queue() -> None:
    """测试辅助：关闭并丢弃单例。"""
    global _queue
    if _queue is not None:
        _queue.shutdown(wait=False)
    _queue = None
