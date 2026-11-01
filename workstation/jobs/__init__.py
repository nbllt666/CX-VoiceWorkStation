"""有界重任务队列（`ProcessPoolExecutor(1)`）公共入口。

供后续重任务（T10 时间线混音等 CPU 密集纯函数）接入；不强制改造现有异步流水线。
队列满时抛 `JobQueueFullError`（`status_code = 503`），API 层可直接映射为 503。
"""
from __future__ import annotations

from workstation.jobs.queue import (
    DEFAULT_MAX_PENDING,
    JobQueue,
    JobQueueFullError,
    get_job_queue,
    reset_job_queue,
)

__all__ = [
    "DEFAULT_MAX_PENDING",
    "JobQueue",
    "JobQueueFullError",
    "get_job_queue",
    "reset_job_queue",
]
