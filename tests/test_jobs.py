"""有界重任务队列测试（Task 12.4）。

覆盖：
- 队列满 → JobQueueFullError（status_code=503），释放后可继续提交
- 默认单例 ProcessPoolExecutor(max_workers=1) 可执行可 pickle 的纯函数
- 注入执行器接口返回 concurrent.futures.Future；closed 队列拒绝提交
"""
from __future__ import annotations

import os
import sys
import time
from concurrent.futures import Future, ProcessPoolExecutor, ThreadPoolExecutor

import pytest

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.jobs import (  # noqa: E402
    JobQueue,
    JobQueueFullError,
    get_job_queue,
    reset_job_queue,
)


def test_queue_full_returns_503():
    """max_pending=1：第一个任务未完成时第二次提交立即抛 503 语义错误。"""
    executor = ThreadPoolExecutor(max_workers=1)
    queue = JobQueue(max_pending=1, executor=executor)
    first = queue.submit(time.sleep, 0.5)
    assert isinstance(first, Future)
    assert queue.outstanding == 1
    assert queue.available_slots == 0

    with pytest.raises(JobQueueFullError) as exc:
        queue.submit(time.sleep, 0.1)
    assert exc.value.status_code == 503
    assert "队列已满" in str(exc.value)

    first.result(timeout=5)
    assert queue.available_slots == 1
    assert queue.submit(abs, -3).result(timeout=5) == 3
    queue.shutdown()


def test_queue_status_snapshot():
    """status() 暴露有界参数与未完成计数（供状态端点/调试）。"""
    queue = JobQueue(max_pending=2)
    status = queue.status()
    assert status == {
        "max_pending": 2,
        "max_workers": 1,
        "outstanding": 0,
        "closed": False,
    }
    queue.shutdown()


def test_default_singleton_uses_process_pool_of_one():
    """默认单例 = ProcessPoolExecutor(1)，可执行模块级纯函数（进程隔离）。"""
    reset_job_queue()
    queue = get_job_queue()
    assert queue.max_workers == 1
    result = queue.submit(abs, -7).result(timeout=30)
    assert result == 7
    assert queue.outstanding == 0
    reset_job_queue()


def test_process_pool_executor_used_by_default(tmp_path):
    """注入 ProcessPoolExecutor(1) 同样可用（T10 混音接入路径）。"""
    with ProcessPoolExecutor(max_workers=1) as executor:
        queue = JobQueue(max_pending=1, executor=executor)
        assert queue.submit(abs, -11).result(timeout=30) == 11


def test_closed_queue_rejects_submit():
    queue = JobQueue(executor=ThreadPoolExecutor(max_workers=1))
    queue.shutdown()
    with pytest.raises(RuntimeError):
        queue.submit(abs, -1)
