"""
翻唱音域分析 API（change-id: enhance-cover-pitch-analysis-duet Task 1 骨架 + Task 2 端点）

- POST /analyze       ：源音频音域分析 + 推荐 transpose（最终 URL /api/cover/analyze）
- GET  /model-profiles：模型音域画像列表（最终 URL /api/cover/model-profiles）
- GET  /status        ：能力就绪状态（Task 1 骨架）
- POST /analyze?async=1        ：异步提交 → 202 {status:"accepted", task_id}
- GET  /analyze/{task_id}      ：异步任务状态/阶段/进度/结果
- DELETE /analyze/{task_id}    ：取消异步任务（状态 cancelled，不返回结果）

analyze 行为（spec「源音频音域分析与自动升降 key」）：
- audio_path 白名单 = data/input（audio-uploads 落盘点），越界/不存在 → 400
- 无声帧不达标时先经 VocalSeparator 分离人声再分析（separation_used 标记）；
  分离引擎错误 → 503（含 setup 指引）；分析失败（voiced 仍不足等）→ 400 可读错误
- 给 model_name 时对照目标画像：recommended_transpose =
  clamp(round(源中位数MIDI − 目标中位数MIDI), ±12)；源跨度 > 目标跨度时附
  range_warning；目标画像不可算（无训练数据/为空）→ 200 + profile_unavailable
  说明（不报错，spec 明确定义）

异步模式（14#D-1，2026-11-29）：
- 仅由查询参数 ``?async=1`` 触发，不传时同步分支逐字不变（旧调用方零影响）
- 进度只报真实边界：校验完成 10 / 分离完成 55 / 音高分析完成 85 / 建议完成 95 / 结束 100；
  阶段进入事件（analyzing/separating/advising）不带新百分比
- 取消语义：停止结果交付 + 释放任务槽 + 终止分离子进程；
  pyin 线程（asyncio.to_thread）无法被 CPython 强杀，会跑到自然结束
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from workstation.config import get_settings
from workstation.services.security_utils import UploadPathError
from workstation.services.vocal_analysis import (
    VoiceAnalysisError,
    analyze_with_separation,
)
from workstation.services.vocal_separator import SeparationError, VocalSeparator
from workstation.services.voice_profile_store import list_profiles

logger = logging.getLogger(__name__)
router = APIRouter()

# 推荐转调钳制范围已随实现下沉到 `services/cover_analysis.TRANSPOSE_CLAMP`
# （GN-004 F7：避免双份常量再次漂移）

# ---------------------------------------------------------------------------
# 异步分析任务（14#D-1）：并发上限 + TTL 淘汰 + 真实边界进度
# ---------------------------------------------------------------------------
# 并发上限（进行中的 asyncio 任务数）；超出返回 429，避免长任务堆积拖垮单 worker
_MAX_CONCURRENT_ANALYZE_TASKS = 2
# 终态任务保留时长（秒）：到期在提交/查询/取消时惰性淘汰，避免内存泄漏
_ANALYZE_TASK_TTL_SECONDS = 15 * 60

# 阶段枚举（与前端 CoverAnalyzeStage 一致）：
# validating → separating → analyzing → advising → done
# 任务状态枚举（与前端 CoverAnalyzeTaskStatus 一致）：
# queued → running → success | failed | cancelled
#
# 真实边界进度：校验完成 10 / 分离完成 55 / 音高分析完成 85 / 建议完成 95 / 结束 100。
# 其中 55 与 85 由 services/vocal_analysis.analyze_with_separation 的 on_stage 回调上报
# （那里是「分离子进程真实结束」「pyin 真实结束」的唯一证据点），本模块只负责
# 10 / 95 / 100 三个边界与状态落账。
PROGRESS_VALIDATED = 10
PROGRESS_ADVISED = 95
PROGRESS_DONE = 100

# task_id 合法性（uuid4 hex，防任意键注入注册表）
_ANALYZE_ID_PATTERN = re.compile(r"^[0-9a-f]{32}$")


@dataclass
class _AnalyzeTaskRecord:
    """异步音域分析任务（内存注册表条目）。"""

    task_id: str
    status: str = "queued"
    stage: str = "validating"
    progress: int = 0
    result: Optional[dict] = None
    error: Optional[str] = None
    created_at: float = field(default_factory=time.time)
    finished_at: Optional[float] = None
    handle: Optional[asyncio.Task] = None


# 任务注册表（事件循环单线程内读写，无跨 await 竞争，不加锁）
_ANALYZE_TASKS: dict[str, _AnalyzeTaskRecord] = {}


def _prune_analyze_tasks() -> None:
    """淘汰超过 TTL 的终态任务（惰性清理，无后台定时器）。"""
    now = time.time()
    expired = [
        task_id
        for task_id, record in _ANALYZE_TASKS.items()
        if record.finished_at is not None
        and now - record.finished_at > _ANALYZE_TASK_TTL_SECONDS
    ]
    for task_id in expired:
        logger.info("异步分析任务过期淘汰: task_id=%s", task_id)
        _ANALYZE_TASKS.pop(task_id, None)


def _active_analyze_count() -> int:
    """进行中的任务数（按 asyncio.Task 是否结束计，而非状态字段）。"""
    return sum(
        1
        for record in _ANALYZE_TASKS.values()
        if record.handle is not None and not record.handle.done()
    )


def _set_stage(record: _AnalyzeTaskRecord, stage: str, progress: Optional[int] = None) -> None:
    """更新阶段；progress=None 表示仅进入阶段（不伪造百分比）。"""
    record.stage = stage
    if progress is not None:
        record.progress = max(0, min(100, int(progress)))


def _serialize_task(record: _AnalyzeTaskRecord) -> dict:
    """任务快照：cancelled 不带 result，failed 带 error。"""
    body: dict = {
        "task_id": record.task_id,
        "status": record.status,
        "progress": record.progress,
        "stage": record.stage,
    }
    if record.error:
        body["error"] = record.error
    if record.status == "success" and record.result is not None:
        body["result"] = record.result
    return body


def _resolve_http_error(exc: Exception) -> str:
    """把分析链异常映射为与同步分支同口径的可读错误文案。"""
    if isinstance(exc, SeparationError):
        detail = str(exc)
        if "setup_separation.py" not in detail:
            detail = f"{detail}；{separation_unavailable_detail()}"
        return detail
    return f"音域分析失败：{exc}"


class AnalyzeRequest(BaseModel):
    """POST /api/cover/analyze 请求体。"""

    audio_path: str
    model_name: Optional[str] = None


def separation_ready() -> bool:
    """分离引擎就绪判定（实现已下沉到 `services/cover_analysis`，13#5/O-9）。"""
    from workstation.services.cover_analysis import separation_ready as _ready

    return _ready()


def separation_unavailable_detail() -> str:
    """引擎未就绪时的统一错误提示（实现已下沉到 `services/cover_analysis`）。"""
    from workstation.services.cover_analysis import (
        separation_unavailable_detail as _detail,
    )

    return _detail()


@router.get("/status")
async def status():
    """骨架状态端点：分离/音域分析能力就绪情况（守卫逻辑预建）。"""
    settings = get_settings()
    return {
        "status": "success",
        "separation_ready": separation_ready(),
        "separation": {
            "enabled": settings.separation.enabled,
            "demucs_engine_dir": settings.separation.demucs_engine_dir,
            "audiosep_engine_dir": settings.separation.audiosep_engine_dir,
            "demucs_model": settings.separation.demucs_model,
        },
        "cover_analysis": {
            "training_data_dir": settings.cover_analysis.training_data_dir,
            "voice_profiles_dir": settings.cover_analysis.voice_profiles_dir,
            "f0_confidence": settings.cover_analysis.f0_confidence,
        },
    }


def _validate_input_path(audio_path: str) -> Path:
    """analyze 输入白名单校验：audio_path 必须 resolve 后位于 data/input 内。

    实现已下沉到 ``services/cover_analysis.validate_input_path``（与协议层共用，
    13#5/O-9）；本函数只做 HTTPException(400) 映射，保留同名入口。
    """
    from workstation.services.cover_analysis import validate_input_path

    try:
        return validate_input_path(audio_path)
    except UploadPathError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def _build_transpose_advice(body: dict, profile, model_name: str) -> None:
    """对照目标模型画像填充推荐转调（实现已下沉到 `services/cover_analysis`）。"""
    from workstation.services.cover_analysis import build_transpose_advice

    await build_transpose_advice(body, profile, model_name)


async def _run_analyze_task(
    record: _AnalyzeTaskRecord, audio: Path, model_name: str
) -> None:
    """后台执行音域分析（异步模式）：真实边界上报阶段与进度。"""
    settings = get_settings()

    def on_stage(stage: str, progress: Optional[int] = None) -> None:
        # 任务已被取消 → 不再改写阶段（取消状态是终态，不被后续事件覆盖）
        if record.status == "cancelled":
            return
        _set_stage(record, stage, progress)

    record.status = "running"
    body: dict = {}
    try:
        separator = VocalSeparator()
        profile, separation_used = await analyze_with_separation(
            audio,
            separator,
            settings.cover_analysis.f0_confidence,
            on_stage=on_stage,
        )
        body = {
            "status": "success",
            "audio_path": str(audio),
            "separation_used": separation_used,
            "profile": profile.to_dict(),
        }
        if model_name:
            on_stage("advising")
            await _build_transpose_advice(body, profile, model_name)
            _set_stage(record, "advising", PROGRESS_ADVISED)
        _set_stage(record, "done", PROGRESS_DONE)
        record.result = body
        record.status = "success"
        logger.info("异步音域分析完成: task_id=%s audio=%s", record.task_id, audio)
    except asyncio.CancelledError:
        # 取消：不交付结果、指向终态，然后把取消继续向上抛（asyncio 约定）
        record.status = "cancelled"
        record.result = None
        record.error = None
        logger.info("异步音域分析已取消: task_id=%s stage=%s", record.task_id, record.stage)
        raise
    except (SeparationError, VoiceAnalysisError) as exc:
        record.status = "failed"
        record.error = _resolve_http_error(exc)
        logger.warning("异步音域分析失败: task_id=%s error=%s", record.task_id, record.error)
    except Exception as exc:  # noqa: BLE001 - 后台任务不得静默丢失异常
        record.status = "failed"
        record.error = _resolve_http_error(exc)
        logger.error(
            "异步音域分析异常: task_id=%s error=%s", record.task_id, exc, exc_info=True
        )
    finally:
        record.finished_at = time.time()


async def _submit_analyze_task(audio: Path, request: AnalyzeRequest) -> JSONResponse:
    """创建异步分析任务并返回 202；超过并发上限 → 429。"""
    _prune_analyze_tasks()
    active = _active_analyze_count()
    if active >= _MAX_CONCURRENT_ANALYZE_TASKS:
        raise HTTPException(
            status_code=429,
            detail=(
                f"音域分析并发上限已达（{_MAX_CONCURRENT_ANALYZE_TASKS} 个任务进行中），"
                f"请等待完成或取消进行中的任务后重试"
            ),
        )
    record = _AnalyzeTaskRecord(task_id=uuid.uuid4().hex)
    # 白名单/存在性校验已在提交路径完成 → 校验边界真实达成，直接进 10%
    _set_stage(record, "validating", PROGRESS_VALIDATED)
    _ANALYZE_TASKS[record.task_id] = record
    model_name = (request.model_name or "").strip()
    record.handle = asyncio.create_task(_run_analyze_task(record, audio, model_name))
    logger.info(
        "异步音域分析任务已提交: task_id=%s audio=%s model_name=%r",
        record.task_id,
        audio,
        model_name or None,
    )
    return JSONResponse(
        status_code=202,
        content={"status": "accepted", "task_id": record.task_id},
    )


@router.post("/analyze")
async def analyze(
    request: AnalyzeRequest,
    async_mode: bool = Query(
        False,
        alias="async",
        description="1/true 时改为异步任务模式（202 + task_id，轮询 GET /analyze/{task_id}）",
    ),
):
    """源音频人声音域分析 + 对照目标模型的推荐转调。

    同步行为（默认，不传 ``?async=1``）与历史响应体逐字一致；
    ``?async=1`` 时为异步任务模式，进度与取消见 GET/DELETE /analyze/{task_id}。
    """
    settings = get_settings()
    audio = _validate_input_path(request.audio_path)

    if async_mode:
        return await _submit_analyze_task(audio, request)

    separator = VocalSeparator()
    try:
        profile, separation_used = await analyze_with_separation(
            audio, separator, settings.cover_analysis.f0_confidence
        )
    except SeparationError as e:
        # 分离引擎缺失/失败 → 503 含 setup 指引（守卫消息已带指引时不重复拼接）
        detail = str(e)
        if "setup_separation.py" not in detail:
            detail = f"{detail}；{separation_unavailable_detail()}"
        logger.warning("analyze separation unavailable: %s", detail)
        raise HTTPException(status_code=503, detail=detail)
    except VoiceAnalysisError as e:
        # 直析与分离后均无法分析（voiced 不达标等）→ 400 可读错误
        logger.warning("analyze failed for %s: %s", audio, e)
        raise HTTPException(status_code=400, detail=f"音域分析失败：{e}")

    body: dict = {
        "status": "success",
        "audio_path": str(audio),
        "separation_used": separation_used,
        "profile": profile.to_dict(),
    }
    model_name = (request.model_name or "").strip()
    if model_name:
        await _build_transpose_advice(body, profile, model_name)
    return body


@router.get("/analyze/{task_id}")
async def analyze_task_status(task_id: str):
    """异步分析任务状态：{task_id,status,progress,stage,error?,result?}。"""
    _prune_analyze_tasks()
    record = _ANALYZE_TASKS.get(task_id) if _ANALYZE_ID_PATTERN.match(task_id) else None
    if record is None:
        raise HTTPException(status_code=404, detail=f"任务不存在或已过期: {task_id}")
    return _serialize_task(record)


@router.delete("/analyze/{task_id}")
async def cancel_analyze_task(task_id: str):
    """取消异步分析任务：状态置 cancelled 且不返回结果（终态任务幂等返回现状）。

    底层语义如实说明：demucs 分离子进程会被 terminate→kill；
    pyin 线程（asyncio.to_thread）无法被 CPython 强杀，会跑到自然结束。
    """
    _prune_analyze_tasks()
    record = _ANALYZE_TASKS.get(task_id) if _ANALYZE_ID_PATTERN.match(task_id) else None
    if record is None:
        raise HTTPException(status_code=404, detail=f"任务不存在或已过期: {task_id}")
    if record.status in ("success", "failed", "cancelled"):
        return _serialize_task(record)
    record.status = "cancelled"
    record.result = None
    record.error = None
    record.finished_at = time.time()
    if record.handle is not None and not record.handle.done():
        record.handle.cancel()
    logger.info("异步音域分析任务取消: task_id=%s stage=%s", task_id, record.stage)
    return _serialize_task(record)


@router.get("/model-profiles")
async def model_profiles():
    """全部模型音域画像列表（含数据集 MD5 与计算时间）。"""
    profiles = await asyncio.to_thread(list_profiles)
    return {"status": "success", "profiles": profiles}
