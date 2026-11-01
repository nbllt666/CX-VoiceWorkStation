"""
受控音频文件服务 API

提供 GET /api/audio-files/{category}/{filename}，将生成/推理/合成产物
以 URL 形式暴露给前端播放。category 白名单映射到受控目录，
filename 允许一层子路径（如 songs/<song_id>/final.wav），
解析后路径必须位于对应目录内，否则拒绝访问（防路径穿越）。

另提供 GET /api/audio-files/{category}/{filename}/peaks（波形峰值降采样，
soundfile + numpy 分桶最大值），按 (路径, mtime_ns, size, points) 做内存缓存。
peaks 路由必须注册在通配文件路由之前，否则会被 `{filename:path}` 吞掉。

校验风格复用 services/security_utils.py：resolve() + is_relative_to()。
"""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse

from workstation.config import get_settings
from workstation.services.duet_pipeline import DUET_DIR

logger = logging.getLogger(__name__)
router = APIRouter()

# 波形峰值缓存（键含 mtime_ns + size，文件变更自动失效；上限防止内存无界增长）
_PEAKS_CACHE: dict[tuple[str, int, int, int], dict] = {}
_PEAKS_CACHE_MAX = 64
_DEFAULT_PEAK_POINTS = 1000
_MAX_PEAK_POINTS = 20000
_MIN_PEAK_POINTS = 16


def _category_dir_for(category: str) -> Optional[Path]:
    """类别目录解析（复用 protocol_status 的类别白名单，含 projects）。"""
    from workstation.api import protocol_status

    return protocol_status.audio_category_dirs().get(category)


def _resolve_audio_path(category: str, filename: str, base_dir: Path) -> Path:
    """解析受控目录内的音频路径（越界 403 / 不存在 404）。"""
    base_resolved = base_dir.resolve()
    try:
        resolved = (base_resolved / filename).resolve()
    except Exception as exc:
        raise HTTPException(status_code=403, detail="非法文件路径") from exc
    if not resolved.is_relative_to(base_resolved):
        logger.warning("音频路径穿越拦截: %s/%s -> %s", category, filename, resolved)
        raise HTTPException(status_code=403, detail="不允许访问受控目录之外的文件")
    if not resolved.is_file():
        raise HTTPException(status_code=404, detail="音频文件不存在")
    return resolved


def compute_peaks(path: Path, points: int) -> dict:
    """读取音频并按分桶最大值降采样，返回波形峰值（soundfile + numpy）。

    Args:
        path: 音频文件绝对路径
        points: 目标点数（16~20000）

    Raises:
        HTTPException: 读取失败（415）或空音频（422）
    """
    try:
        import numpy as np
        import soundfile as sf

        data, sample_rate = sf.read(str(path), dtype="float32", always_2d=True)
    except Exception as exc:
        raise HTTPException(
            status_code=415, detail=f"WAV 读取失败: {type(exc).__name__}: {exc}"
        ) from exc
    if data.size == 0:
        raise HTTPException(status_code=422, detail="音频为空，无法计算波形峰值")

    mono = data.mean(axis=1) if data.shape[1] > 1 else data[:, 0]
    frame_count = int(mono.shape[0])
    bucket = max(1, frame_count // points)
    peaks: list[float] = []
    for start in range(0, frame_count, bucket):
        chunk = mono[start : start + bucket]
        if chunk.size:
            peaks.append(float(np.max(np.abs(chunk))))
    if len(peaks) > points:
        peaks = peaks[:points]
    return {
        "sample_rate": int(sample_rate),
        "frames": frame_count,
        "duration": round(frame_count / float(sample_rate), 3),
        "points": len(peaks),
        "peaks": peaks,
    }


def get_cached_peaks(path: Path, points: int) -> dict:
    """带缓存地计算峰值（缓存键 = 路径 + mtime_ns + size + points）。"""
    stat = path.stat()
    key = (str(path), int(stat.st_mtime_ns), int(stat.st_size), int(points))
    cached = _PEAKS_CACHE.get(key)
    if cached is not None:
        return cached
    result = compute_peaks(path, points)
    if len(_PEAKS_CACHE) >= _PEAKS_CACHE_MAX:
        # 简单 FIFO 淘汰（波形缓存非关键数据，避免引入额外依赖）
        _PEAKS_CACHE.pop(next(iter(_PEAKS_CACHE)), None)
    _PEAKS_CACHE[key] = result
    return result


# 允许的音频扩展名 → media_type；不在表内的扩展名一律 404，避免暴露任意文件类型
_MEDIA_TYPES = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
}


def _category_dirs() -> dict[str, Path]:
    """category 白名单 → 受控目录映射（每次请求取最新配置）。

    - svc-results: So-VITS-SVC 推理结果目录（sovits_svc_infer 直接落盘在
                   infer_output_dir 根目录，文件名为 converted_<stem>.wav，无子目录）
    - songs:       歌曲流水线成品目录 data/songs（允许 <song_id>/final.wav 子路径）
    - duet:        双人合唱流水线产物目录 data/duet（允许 <task_id>/final.wav 子路径；
                   目录锚点 DUET_DIR 由 duet_pipeline 模块内 _VWS_ROOT 定义，config 禁改）
    - projects:    音频工程目录 data/projects（允许 <project_id>/assets/<file>.wav
                   与 <project_id>/mixdowns/<task_id>.wav 子路径）
    """
    settings = get_settings()
    return {
        "svc-results": Path(settings.sovits_svc.infer_output_dir),
        "songs": Path(settings.music.songs_dir),
        "duet": DUET_DIR,
        "projects": Path(settings.projects.data_dir),
    }


@router.get("/{category}/{filename:path}/peaks")
async def audio_file_peaks(
    category: str,
    filename: str,
    points: int = Query(
        _DEFAULT_PEAK_POINTS,
        ge=_MIN_PEAK_POINTS,
        le=_MAX_PEAK_POINTS,
        description="降采样目标点数（16~20000）",
    ),
):
    """返回音频波形峰值（soundfile + numpy 分桶最大值；mtime+size 缓存）。"""
    base_dir = _category_dir_for(category)
    if base_dir is None:
        raise HTTPException(status_code=404, detail=f"未知音频类别: {category}")
    resolved = _resolve_audio_path(category, filename, base_dir)
    result = get_cached_peaks(resolved, int(points))
    return {
        "status": "success",
        "category": category,
        "name": resolved.relative_to(base_dir.resolve()).as_posix(),
        **result,
    }


@router.get("/{category}/{filename:path}")
async def serve_audio_file(category: str, filename: str):
    """按 category/filename 返回受控目录内的音频文件。"""
    base_dir = _category_dirs().get(category)
    if base_dir is None:
        raise HTTPException(status_code=404, detail=f"Unknown audio category: {category}")

    media_type = _MEDIA_TYPES.get(Path(filename).suffix.lower())
    if media_type is None:
        raise HTTPException(status_code=404, detail="Unsupported audio file type")

    base_resolved = base_dir.resolve()
    try:
        resolved = (base_resolved / filename).resolve()
    except Exception:
        raise HTTPException(status_code=403, detail="Invalid file path")

    # 防路径穿越：解析后路径必须位于受控目录之内
    if not resolved.is_relative_to(base_resolved):
        logger.warning(f"Audio file path traversal blocked: {category}/{filename} -> {resolved}")
        raise HTTPException(status_code=403, detail="Access outside the controlled directory is forbidden")

    if not resolved.is_file():
        raise HTTPException(status_code=404, detail="Audio file not found")

    return FileResponse(path=str(resolved), media_type=media_type, filename=resolved.name)
