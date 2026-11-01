"""音频工程 REST API（Task 10）。

最终挂载（由 main.py 完成，prefix="/api/projects"）：
- GET    /api/projects                         工程列表（摘要，id 升序）
- POST   /api/projects                         创建工程（201，返回完整工程对象）
- GET    /api/projects/{id}                    工程详情（不存在 404）
- PUT    /api/projects/{id}                    更新工程（局部补丁或完整对象）
- DELETE /api/projects/{id}                    删除工程（含 assets/ 与 mixdowns/）
- POST   /api/projects/{id}/assets             素材上传（multipart 字段 file；
                                               可选 song_id 直接登记已合成歌曲 final.wav）
- POST   /api/projects/{id}/mixdown            提交混音导出（202 {status, task_id}）
- GET    /api/projects/{id}/mixdown/{task_id}  混音任务状态（status/stage/progress/error/audio_url）

约束：
- 工程对象严格按 contracts/audio-project.schema.json 校验（store 层）；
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

import anyio
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

from workstation.audio import timeline_mixer
from workstation.config import get_settings
from workstation.projects import store

logger = logging.getLogger(__name__)
router = APIRouter()

# 允许上传的素材扩展名（大小写不敏感）；webm/opus/m4a 走 ffmpeg 转 wav
_ALLOWED_SUFFIXES = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".webm", ".opus", ".oga", ".aac"}
_UPLOAD_CHUNK_BYTES = 1024 * 1024

_TASK_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

# 混音任务注册表（单 worker 进程内；_mixdown_lock 仅保护同步读写，不跨 await 持有）
_mixdown_tasks: dict[str, dict] = {}
_mixdown_lock = threading.Lock()
_mixdown_bg_tasks: dict[str, "asyncio.Task[None]"] = {}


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


def _to_http(exc: store.ProjectError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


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
async def get_project(project_id: str):
    """读取工程详情。"""
    try:
        project = store.get_project(project_id)
    except store.ProjectError as exc:
        raise _to_http(exc)
    return {"status": "success", "project": project}


@router.put("/{project_id}")
async def update_project(project_id: str, payload: dict):
    """更新工程（局部补丁或完整工程对象；未知字段 400）。"""
    try:
        project = store.update_project(project_id, payload)
    except store.ProjectError as exc:
        raise _to_http(exc)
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
            f"ffmpeg 不可用，无法转换 {source.suffix}：{ffmpeg}（见 tools/ffmpeg/bin）"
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
        raise store.ProjectValidationError(f"ffmpeg 转换失败: {tail}")


async def _save_upload(file: UploadFile, temporary: Path, max_bytes: int) -> int:
    """流式落盘上传内容到临时文件（超限/空文件抛 400，临时文件由调用方清理）。"""
    size = 0
    output = await anyio.open_file(temporary, "xb")
    try:
        while True:
            chunk = await file.read(min(_UPLOAD_CHUNK_BYTES, max_bytes - size + 1))
            if not chunk:
                break
            size += len(chunk)
            if size > max_bytes:
                raise HTTPException(
                    status_code=400,
                    detail=f"文件过大，超过上限 {max_bytes // (1024 * 1024)}MB",
                )
            await output.write(chunk)
        if size == 0:
            raise HTTPException(status_code=400, detail="上传文件为空")
    finally:
        with anyio.CancelScope(shield=True):
            await output.aclose()
    return size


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
        return {
            "status": "success",
            "asset": asset,
            "audio_url": _asset_url(project_id, asset["path"]),
        }

    settings = get_settings()
    original_name = file.filename or ""
    suffix = Path(original_name).suffix.lower()
    if suffix not in _ALLOWED_SUFFIXES:
        raise HTTPException(
            status_code=400,
            detail=(
                f"不支持的音频格式: {suffix or '(无扩展名)'}；"
                f"仅允许: {', '.join(sorted(_ALLOWED_SUFFIXES))}"
            ),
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
        await _save_upload(file, temporary, max_bytes)

        if convert:
            _convert_to_wav(temporary, final_path, int(project["sample_rate"]))
        else:
            os.replace(temporary, final_path)

        probe = _probe_audio(final_path)
        if probe is None and not convert:
            # 非转换格式但本机解码器不支持（如个别 mp3）：ffmpeg 兜底转 wav
            fallback = directory / f"{asset_id}.wav"
            _convert_to_wav(final_path, fallback, int(project["sample_rate"]))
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
            "工程素材已上传: project=%s asset=%s path=%s size=%d",
            project_id,
            asset_id,
            stored["path"],
            final_path.stat().st_size,
        )
        return {
            "status": "success",
            "asset": stored,
            "audio_url": _asset_url(project_id, stored["path"]),
        }
    except (store.ProjectError, HTTPException):
        final_path.unlink(missing_ok=True)
        raise
    except Exception as exc:  # noqa: BLE001 - 统一转为可读 400
        final_path.unlink(missing_ok=True)
        logger.warning("素材上传失败: project=%s error=%s", project_id, exc)
        raise HTTPException(status_code=400, detail=f"素材上传失败: {exc}")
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
    with _mixdown_lock:
        _mixdown_tasks[task_id] = record

    bg = asyncio.get_running_loop().create_task(
        _run_mixdown(record, copy.deepcopy(project), directory, output_dir / filename)
    )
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
    """后台任务收尾：弹出注册；未捕获异常在此读取，避免 event loop 告警。"""
    _mixdown_bg_tasks.pop(task_id, None)
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:
        logger.error("混音后台任务未捕获异常: task_id=%s error=%s", task_id, exc)
