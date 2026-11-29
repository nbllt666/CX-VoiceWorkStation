"""音频工程 REST API（Task 10）。

最终挂载（由 main.py 完成，prefix="/api/projects"）：
- GET    /api/projects                         工程列表（摘要，id 升序，含 revision）
- POST   /api/projects                         创建工程（201，返回完整工程对象）
- GET    /api/projects/{id}                    工程详情（不存在 404；响应头 ETag: "<revision>"）
- PUT    /api/projects/{id}                    更新工程（局部补丁或完整对象；
                                               带 If-Match 且不匹配 → 412 PROJECT_CONFLICT）
- DELETE /api/projects/{id}                    删除工程（含 assets/ 与 mixdowns/）
- POST   /api/projects/{id}/assets             素材上传（multipart 字段 file；
                                               可选 song_id 直接登记已合成歌曲 final.wav）
- POST   /api/projects/{id}/mixdown            提交混音导出（202 {status, task_id}）
- GET    /api/projects/{id}/mixdown/{task_id}  混音任务状态（status/stage/progress/error/audio_url）

约束：
- 工程对象严格按 contracts/audio-project.schema.json 1.1.0 校验（store 层）；
- 乐观并发：GET 回 ``ETag: "<revision>"``；PUT 带 ``If-Match``（``"3"`` 或 ``3``）时
  与磁盘当前 revision 不符返回 **412**，body 为
  ``{"detail": {"code": "PROJECT_CONFLICT", "current_revision": n, "updated_at": "..."}}``；
  PUT 不带 ``If-Match`` 保持 1.0.0 覆盖语义（按 path 记一次 warning），便于渐进升级；
  ``If-Match`` 非数字 → 400 可读错误；
- 上传扩展名白名单 + 大小上限（settings.audio_edit.max_upload_mb）；
- webm/opus/m4a 经 tools/ffmpeg 转 wav（失败可读 400）；
- 混音导出落盘 <project>/mixdowns/<task_id>.wav，经
  /api/audio-files/projects/{id}/mixdowns/<task_id>.wav 播放；
- 混音为后台任务（asyncio.to_thread，避免阻塞事件循环），任务态为内存注册表
  （服务重启后丢失，GET 表现为 404）。
"""
from __future__ import annotations

import asyncio
import copy
import logging
import os
import re
import subprocess
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, File, Form, HTTPException, Request, Response, UploadFile
from pydantic import BaseModel, Field

from workstation.audio import timeline_mixer
from workstation.config import get_settings
from workstation.projects import store
from workstation.services.uploads import (
    SUPPORTED_AUDIO_SUFFIXES,
    spool_upload,
    unsupported_suffix_detail,
)

logger = logging.getLogger(__name__)
router = APIRouter()

# 允许上传的素材扩展名（唯一真相源：services/uploads；webm/opus/m4a 走 ffmpeg 转 wav）
_ALLOWED_SUFFIXES = SUPPORTED_AUDIO_SUFFIXES

_TASK_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

# 混音任务注册表（单 worker 进程内；_mixdown_lock 仅保护同步读写，不跨 await 持有）
_mixdown_tasks: dict[str, dict] = {}
_mixdown_lock = threading.Lock()
_mixdown_bg_tasks: dict[str, "asyncio.Task[None]"] = {}

# 注册表上限（2026-11-28 审查 P1 #4）：终态记录按插入顺序淘汰，避免长跑服务内存线性增长
_MIXDOWN_MAX_TASKS = 64
# 终态记录保留时长（秒）；超期的完成/失败记录在下次登记时淘汰
_MIXDOWN_TASK_TTL_SECONDS = 3600.0
_MIXDOWN_TERMINAL_STATES = ("completed", "failed")


class ProjectCreateRequest(BaseModel):
    """创建工程请求（tracks/assets 须为契约完整对象，不自动补缺省字段）。"""

    title: str = Field("未命名工程", description="工程名称")
    sample_rate: int = Field(44100, ge=8000, description="工程采样率（Hz）")
    tracks: list = Field(default_factory=list, description="轨道列表")
    assets: list = Field(default_factory=list, description="素材登记列表")


class MixdownRequest(BaseModel):
    """混音提交参数（当前无必填项；输出文件名固定为任务 id，避免覆盖）。"""

    output_filename: Optional[str] = Field(None, description="保留字段（输出名由 task_id 决定）")


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _sanitize_detail(text: str, *paths: Path) -> str:
    """错误摘要脱敏：把绝对路径替换为文件名（避免向客户端泄露本机目录结构）。"""
    result = str(text or "")
    for path in paths:
        if path:
            result = result.replace(str(path), Path(path).name)
    return result.strip()


def _parse_iso(value: object) -> Optional[datetime]:
    """解析注册表内 ISO 时间戳；非法/缺失返回 None。"""
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def _prune_mixdown_tasks_locked(now: Optional[datetime] = None, *, reserve: int = 0) -> int:
    """淘汰过期/超额混音记录（调用方必须已持有 ``_mixdown_lock``）。

    规则：
    1. TTL：终态（completed/failed）且 ``finished_at`` 早于 now-``_MIXDOWN_TASK_TTL_SECONDS`` 的记录删除；
    2. 容量：仍超过 ``_MIXDOWN_MAX_TASKS - reserve`` 时，按插入顺序（最旧优先）淘汰终态记录；
       运行中的记录永不淘汰（其数量由并发请求自然限制）。

    Args:
        now: 基准时间（缺省当前本地时间）
        reserve: 为即将插入的新记录预留的槽位数（登记时传 1）

    Returns:
        淘汰条数。
    """
    now_dt = now or datetime.now().astimezone()
    target = max(0, _MIXDOWN_MAX_TASKS - max(0, int(reserve)))
    evicted = 0

    for task_id in list(_mixdown_tasks):
        record = _mixdown_tasks[task_id]
        if record.get("status") not in _MIXDOWN_TERMINAL_STATES:
            continue
        finished = _parse_iso(record.get("finished_at"))
        if finished is None:
            continue
        if (now_dt - finished).total_seconds() > _MIXDOWN_TASK_TTL_SECONDS:
            _mixdown_tasks.pop(task_id, None)
            evicted += 1

    if len(_mixdown_tasks) <= target:
        return evicted

    for task_id in list(_mixdown_tasks):
        if len(_mixdown_tasks) <= target:
            break
        if _mixdown_tasks[task_id].get("status") in _MIXDOWN_TERMINAL_STATES:
            _mixdown_tasks.pop(task_id, None)
            evicted += 1
    if evicted:
        logger.info(
            "混音任务注册表淘汰: 本轮共 %d 条（上限 %d / TTL %.0fs）",
            evicted,
            _MIXDOWN_MAX_TASKS,
            _MIXDOWN_TASK_TTL_SECONDS,
        )
    return evicted


def _register_mixdown_task(record: dict) -> None:
    """登记混音任务（先为本次插入腾出槽位再写入，保证容量上限）。"""
    with _mixdown_lock:
        _prune_mixdown_tasks_locked(reserve=1)
        _mixdown_tasks[record["task_id"]] = record


def shutdown_mixdowns() -> int:
    """取消在跑的混音任务并把记录标记为 failed。

    **由 main.py 的 ``_shutdown_resources`` 调用**（本模块不自行接线）：
    ``projects.shutdown_mixdowns()``。同步函数，无需 await。

    Returns:
        实际取消的后台任务数。

    说明：
        - 只能取消 asyncio task；已在线程池中运行的 ffmpeg 子进程不会在此被 kill，
          仍受 ``audio_edit.mixdown_timeout_seconds`` 约束（见 2026-11-28 审查遗留项）。
    """
    cancelled = 0
    with _mixdown_lock:
        for task_id, bg in list(_mixdown_bg_tasks.items()):
            if bg is None or bg.done():
                continue
            bg.cancel()
            cancelled += 1
        _mixdown_bg_tasks.clear()
        for record in _mixdown_tasks.values():
            if record.get("status") in _MIXDOWN_TERMINAL_STATES:
                continue
            record["status"] = "failed"
            record["error"] = "服务关闭，混音任务已取消"
            record["finished_at"] = _now_iso()
    if cancelled:
        logger.info("关机清理：已取消 %d 个在跑混音任务", cancelled)
    return cancelled


def _to_http(exc: store.ProjectError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


# PUT 缺少 If-Match 时的 warning 去重集合（按 project_id；避免每次保存都刷屏）
_IF_MATCH_MISSING_WARNED: set[str] = set()


def _etag(project: dict) -> str:
    """工程 ETag（强校验器：``"<revision>"``）。"""
    return f'"{store.revision_of(project)}"'


def _parse_if_match(raw: str) -> int:
    """解析 If-Match 为 revision（接受 ``"3"`` / ``3`` / ``W/"3"``）。

    Raises:
        HTTPException: 400（非数字或 <1，可读错误，不静默降级为覆盖）
    """
    token = (raw or "").strip()
    if token[:2].upper() == "W/":
        token = token[2:].strip()
    if len(token) >= 2 and token.startswith('"') and token.endswith('"'):
        token = token[1:-1].strip()
    if not token.isdigit():
        raise HTTPException(
            status_code=400,
            detail=f"If-Match 头格式非法: {raw!r}（应为 \"<revision>\"，如 \"3\"）",
        )
    revision = int(token)
    if revision < 1:
        raise HTTPException(
            status_code=400,
            detail=f"If-Match 头格式非法: {raw!r}（revision 必须 ≥1）",
        )
    return revision


def _warn_missing_if_match(project_id: str) -> None:
    """PUT 未带 If-Match：保持覆盖兼容，但每个工程只警告一次。"""
    if project_id in _IF_MATCH_MISSING_WARNED:
        return
    _IF_MATCH_MISSING_WARNED.add(project_id)
    logger.warning(
        "工程 PUT 未带 If-Match 头（覆盖写入，无并发保护）: project=%s —— 后续同一工程不再重复提示",
        project_id,
    )


def _asset_url(project_id: str, asset_path: str) -> str:
    return f"/api/audio-files/projects/{project_id}/{asset_path}"


def _mixdown_url(project_id: str, filename: str) -> str:
    return f"/api/audio-files/projects/{project_id}/mixdowns/{filename}"


# ---------------------------------------------------------------------------
# 工程 CRUD
# ---------------------------------------------------------------------------


@router.get("")
async def list_projects():
    """列出工程摘要（id 升序，含轨道/素材数量）。"""
    return {"status": "success", "projects": store.list_projects()}


@router.post("", status_code=201)
async def create_project(request: ProjectCreateRequest):
    """创建工程并返回完整工程对象。"""
    try:
        project = store.create_project(
            request.title,
            sample_rate=request.sample_rate,
            tracks=request.tracks,
            assets=request.assets,
        )
    except store.ProjectError as exc:
        raise _to_http(exc)
    return {"status": "success", "project": project}


@router.get("/{project_id}")
async def get_project(project_id: str, response: Response):
    """读取工程详情（响应头带 ``ETag: "<revision>"``）。"""
    try:
        project = store.get_project(project_id)
    except store.ProjectError as exc:
        raise _to_http(exc)
    response.headers["ETag"] = _etag(project)
    return {"status": "success", "project": project}


@router.put("/{project_id}")
async def update_project(project_id: str, payload: dict, request: Request, response: Response):
    """更新工程（局部补丁或完整工程对象；未知字段 400）。

    ``If-Match`` 与当前 ``revision`` 不符 → 412（body 带当前 revision/updated_at）；
    不带 ``If-Match`` → 保持覆盖语义（记一次 warning）；非法格式 → 400。
    """
    raw_if_match = request.headers.get("if-match")
    expected_revision: Optional[int] = None
    if raw_if_match is None:
        _warn_missing_if_match(project_id)
    else:
        expected_revision = _parse_if_match(raw_if_match)

    try:
        project = store.update_project(
            project_id, payload, expected_revision=expected_revision
        )
    except store.ProjectRevisionConflict as exc:
        raise HTTPException(
            status_code=412,
            detail={
                "code": exc.code,
                "current_revision": exc.current_revision,
                "updated_at": exc.updated_at,
            },
        )
    except store.ProjectError as exc:
        raise _to_http(exc)
    response.headers["ETag"] = _etag(project)
    return {"status": "success", "project": project}


@router.delete("/{project_id}")
async def delete_project(project_id: str):
    """删除工程目录（幂等性由 404 表达：不存在即报错）。"""
    try:
        store.delete_project(project_id)
    except store.ProjectError as exc:
        raise _to_http(exc)
    return {"status": "success", "id": project_id}


# ---------------------------------------------------------------------------
# 素材上传
# ---------------------------------------------------------------------------


def _probe_audio(path: Path) -> Optional[dict]:
    """读取音频元数据（soundfile 头部解析，不做解码）。失败返回 None。"""
    try:
        import soundfile as sf

        info = sf.info(str(path))
        return {
            "duration": round(info.frames / float(info.samplerate), 6),
            "sample_rate": int(info.samplerate),
            "channels": int(info.channels),
        }
    except Exception as exc:  # noqa: BLE001 - 由调用方决定是否转 wav 兜底
        logger.warning("音频探测失败: %s (%s)", path, exc)
        return None


def _convert_to_wav(source: Path, destination: Path, sample_rate: int) -> None:
    """ffmpeg 转 16bit 立体声 WAV（webm/opus/m4a 及不可解析格式的兜底）。"""
    settings = get_settings()
    ffmpeg = str(settings.audio_edit.ffmpeg_path)
    if not Path(ffmpeg).is_file():
        raise store.ProjectValidationError(
            f"ffmpeg 不可用，无法转换 {source.suffix}（见 tools/ffmpeg/bin）"
        )
    timeout = float(settings.audio_edit.mixdown_timeout_seconds)
    command = [
        ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(source),
        "-ar",
        str(int(sample_rate)),
        "-ac",
        "2",
        "-c:a",
        "pcm_s16le",
        str(destination),
    ]
    try:
        result = subprocess.run(
            command, capture_output=True, text=True, timeout=timeout, check=False
        )
    except subprocess.TimeoutExpired as exc:
        raise store.ProjectValidationError(f"ffmpeg 转换超时（{timeout}s）: {source.name}") from exc
    if result.returncode != 0 or not destination.is_file():
        detail = (result.stderr or "").strip().splitlines()
        tail = " | ".join(detail[-3:]) if detail else f"exit={result.returncode}"
        # 脱敏：stderr 含源/目标绝对路径，只回显文件名
        tail = _sanitize_detail(tail, source, destination)
        raise store.ProjectValidationError(f"ffmpeg 转换失败（{source.name}）: {tail}")


async def _save_upload(file: UploadFile, temporary: Path, max_bytes: int) -> int:
    """流式落盘上传内容到临时文件（超限/空文件抛 400，临时文件由调用方清理）。

    实现见 ``services/uploads.spool_upload``（三处上传端点共用同一份落盘逻辑）。
    """
    return await spool_upload(file, temporary, max_bytes)


@router.post("/{project_id}/assets", status_code=201)
async def upload_project_asset(
    project_id: str,
    file: Optional[UploadFile] = File(None),
    song_id: Optional[str] = Form(None),
):
    """上传素材（multipart file）或登记已合成歌曲 final.wav（form song_id）。"""
    if file is None and not song_id:
        raise HTTPException(status_code=400, detail="必须提供 file 上传或 song_id 登记歌曲成品")

    try:
        project = store.get_project(project_id)
    except store.ProjectError as exc:
        raise _to_http(exc)

    if song_id:
        try:
            asset = store.import_song_asset(project_id, song_id)
        except store.ProjectError as exc:
            raise _to_http(exc)
        # #63/B1：写入已使 revision +1，必须回传，否则客户端下一次 PUT 的
        # If-Match 必然过期 → 每次导入都弹伪冲突。
        current = store.get_project(project_id)
        return {
            "status": "success",
            "asset": asset,
            "audio_url": _asset_url(project_id, asset["path"]),
            "revision": store.revision_of(current),
        }

    settings = get_settings()
    original_name = file.filename or ""
    suffix = Path(original_name).suffix.lower()
    if suffix not in _ALLOWED_SUFFIXES:
        raise HTTPException(
            status_code=400,
            detail=unsupported_suffix_detail(suffix, _ALLOWED_SUFFIXES),
        )

    max_bytes = max(1, int(settings.audio_edit.max_upload_mb)) * 1024 * 1024
    if file.size is not None and file.size > max_bytes:
        raise HTTPException(
            status_code=400,
            detail=f"文件过大: {file.size} 字节，超过上限 {settings.audio_edit.max_upload_mb}MB",
        )

    asset_id = f"asset_{uuid.uuid4().hex[:12]}"
    directory = store.assets_dir(project_id)
    convert = suffix in store.CONVERT_SUFFIXES
    filename = f"{asset_id}.wav" if convert else f"{asset_id}{suffix}"
    final_path = directory / filename
    temporary = directory / f".{asset_id}{suffix}.part"

    try:
        uploaded_bytes = await _save_upload(file, temporary, max_bytes)

        if convert:
            # ffmpeg 子进程最长 mixdown_timeout_seconds（默认 600s）→ 必须移出事件循环
            await asyncio.to_thread(
                _convert_to_wav, temporary, final_path, int(project["sample_rate"])
            )
        else:
            os.replace(temporary, final_path)

        probe = _probe_audio(final_path)
        if probe is None and not convert:
            # 非转换格式但本机解码器不支持（如个别 mp3）：ffmpeg 兜底转 wav
            fallback = directory / f"{asset_id}.wav"
            await asyncio.to_thread(
                _convert_to_wav, final_path, fallback, int(project["sample_rate"])
            )
            final_path.unlink(missing_ok=True)
            final_path = fallback
            filename = fallback.name
            probe = _probe_audio(final_path)
        if probe is None:
            raise store.ProjectValidationError("无法解析上传音频（缺少可用解码器）")

        asset = {
            "id": asset_id,
            "filename": original_name,
            "path": f"assets/{filename}",
            "duration": probe["duration"],
            "sample_rate": probe["sample_rate"],
            "channels": probe["channels"],
        }
        stored = store.add_asset(project_id, asset)
        logger.info(
            "工程素材已上传: project=%s asset=%s path=%s uploaded=%d size=%d",
            project_id,
            asset_id,
            stored["path"],
            uploaded_bytes,
            final_path.stat().st_size,
        )
        return {
            "status": "success",
            "asset": stored,
            "audio_url": _asset_url(project_id, stored["path"]),
            # #63/B1：同 import_song_asset，写入后 revision 已 +1
            "revision": store.revision_of(store.get_project(project_id)),
        }
    except (store.ProjectError, HTTPException):
        final_path.unlink(missing_ok=True)
        raise
    except Exception as exc:  # noqa: BLE001 - 统一转为可读 400
        final_path.unlink(missing_ok=True)
        logger.exception("素材上传失败: project=%s", project_id)
        # 脱敏：不透出临时/目标绝对路径
        raise HTTPException(
            status_code=400,
            detail=f"素材上传失败: {_sanitize_detail(str(exc), temporary, final_path)}",
        )
    finally:
        temporary.unlink(missing_ok=True)


# ---------------------------------------------------------------------------
# 混音导出（后台任务）
# ---------------------------------------------------------------------------


@router.post("/{project_id}/mixdown", status_code=202)
async def create_mixdown(project_id: str, request: Optional[MixdownRequest] = None):
    """提交混音导出任务（202 Accepted，后台渲染）。"""
    try:
        project = store.get_project(project_id)
        directory = store.project_dir(project_id)
        # 提交前先做一次计划校验：无有效片段/素材缺失直接 400，不产生悬挂任务
        timeline_mixer.plan_timeline(project, directory)
    except store.ProjectError as exc:
        raise _to_http(exc)
    except timeline_mixer.MixdownError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    task_id = uuid.uuid4().hex
    output_dir = store.mixdowns_dir(project_id)
    filename = f"{task_id}.wav"
    record: dict = {
        "task_id": task_id,
        "project_id": project_id,
        "status": "pending",
        "stage": "pending",
        "progress": 0.0,
        "error": None,
        "audio_url": None,
        "filename": filename,
        "engine": None,
        "duration": None,
        "clip_count": None,
        "created_at": _now_iso(),
        "finished_at": None,
    }
    _register_mixdown_task(record)

    bg = asyncio.get_running_loop().create_task(
        _run_mixdown(record, copy.deepcopy(project), directory, output_dir / filename)
    )
    with _mixdown_lock:
        _mixdown_bg_tasks[task_id] = bg
    bg.add_done_callback(lambda task, tid=task_id: _on_bg_done(tid, task))
    logger.info("混音任务已提交: project=%s task_id=%s", project_id, task_id)
    return {"status": "accepted", "task_id": task_id}


@router.get("/{project_id}/mixdown/{task_id}")
async def get_mixdown(project_id: str, task_id: str):
    """查询混音任务状态（status/stage/progress/error/audio_url）。"""
    if not _TASK_ID_PATTERN.match(task_id):
        raise HTTPException(status_code=404, detail=f"任务不存在: {task_id}")
    with _mixdown_lock:
        record = _mixdown_tasks.get(task_id)
        snapshot = copy.deepcopy(record) if record is not None else None
    if snapshot is None or snapshot.get("project_id") != project_id:
        raise HTTPException(status_code=404, detail=f"任务不存在: {task_id}")
    return snapshot


async def _run_mixdown(record: dict, project: dict, directory: Path, output_path: Path) -> None:
    """后台混音：线程池渲染（CPU + 子进程），状态写回内存注册表。"""
    try:
        record["status"] = "running"
        record["stage"] = "mix"
        record["progress"] = 0.05
        settings = get_settings()
        result = await asyncio.to_thread(
            timeline_mixer.mix_project,
            project,
            str(output_path),
            project_dir=str(directory),
            ffmpeg_path=settings.audio_edit.ffmpeg_path,
            timeout_seconds=float(settings.audio_edit.mixdown_timeout_seconds),
        )
        record["status"] = "completed"
        record["stage"] = "done"
        record["progress"] = 1.0
        record["engine"] = result.get("engine")
        record["duration"] = result.get("duration")
        record["clip_count"] = result.get("clip_count")
        record["audio_url"] = _mixdown_url(record["project_id"], record["filename"])
        record["finished_at"] = _now_iso()
        logger.info(
            "混音任务完成: project=%s task_id=%s engine=%s duration=%s",
            record["project_id"],
            record["task_id"],
            record["engine"],
            record["duration"],
        )
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001 - 任务失败态可查询
        record["status"] = "failed"
        record["error"] = f"[{record['stage']}] {exc}"
        record["finished_at"] = _now_iso()
        logger.error("混音任务失败: project=%s task_id=%s error=%s", record["project_id"], record["task_id"], exc)


def _on_bg_done(task_id: str, task: "asyncio.Task[None]") -> None:
    """后台任务收尾：弹出 bg 注册；未捕获异常在此读取，避免 event loop 告警。

    状态记录（``_mixdown_tasks``）保留供 GET 查询，由 ``_prune_mixdown_tasks_locked``
    按 TTL / 容量上限淘汰。
    """
    with _mixdown_lock:
        _mixdown_bg_tasks.pop(task_id, None)
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:
        logger.error("混音后台任务未捕获异常: task_id=%s error=%s", task_id, exc)
