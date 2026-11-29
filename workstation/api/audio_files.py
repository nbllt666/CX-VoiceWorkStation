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

import asyncio
import logging
import threading
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse

from workstation.services.uploads import AUDIO_MEDIA_TYPES

logger = logging.getLogger(__name__)
router = APIRouter()

# 波形峰值缓存（键含 mtime_ns + size，文件变更自动失效；上限防止内存无界增长）
_PEAKS_CACHE: dict[tuple[str, int, int, int], dict] = {}
_PEAKS_CACHE_MAX = 64
_PEAKS_CACHE_LOCK = threading.Lock()
_DEFAULT_PEAK_POINTS = 1000
_MAX_PEAK_POINTS = 20000
_MIN_PEAK_POINTS = 16
# 分块解码块大小（帧）：内存上界 ≈ 块帧数 × 声道 × 4B ≈ 2MB，避免整文件驻留
_PEAK_BLOCK_FRAMES = 1 << 18


def _category_dir_for(category: str) -> Optional[Path]:
    """类别目录解析（文件服务白名单：protocol_status.media_category_dirs()）。

    含播放侧附加类别 `voice_refs`（音色库 A/B 产物），见 protocol_status 注释。
    """
    from workstation.api import protocol_status

    return protocol_status.media_category_dirs().get(category)


def _category_dirs() -> dict[str, Path]:
    """类别 → 目录映射（兼容别名）。

    唯一实现位于 ``protocol_status.audio_category_dirs()``；本函数仅为历史调用方
    （``tests/test_song_pipeline.py`` 的目录一致性断言）保留，禁止在此重新拼装映射。
    文件服务的实际白名单见 ``_category_dir_for()``（额外含 ``voice_refs``）。
    """
    from workstation.api import protocol_status

    return protocol_status.audio_category_dirs()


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
    """分块读取音频并按分桶最大值降采样，返回波形峰值（soundfile + numpy）。

    实现要点（2026-11-28 审查 P1 #3）：
    - ``sf.blocks`` 分块解码（每块 ≤ ``_PEAK_BLOCK_FRAMES`` 帧），内存与文件长度无关，
      不再一次性把整文件读进内存；
    - 桶边界跨块累计，桶内取 ``max(abs(chunk))``，与整量解码的语义一致。

    Args:
        path: 音频文件绝对路径
        points: 目标点数（16~20000）

    Raises:
        HTTPException: 读取失败（415）或空音频（422）
    """
    try:
        import numpy as np
        import soundfile as sf

        info = sf.info(str(path))
        frame_count = int(info.frames)
        sample_rate = int(info.samplerate)
    except Exception as exc:
        raise HTTPException(
            status_code=415, detail=f"音频读取失败（{type(exc).__name__}）"
        ) from exc
    if frame_count <= 0:
        raise HTTPException(status_code=422, detail="音频为空，无法计算波形峰值")

    bucket = max(1, frame_count // max(1, int(points)))
    peaks: list[float] = []
    bucket_max = 0.0
    consumed = 0
    try:
        for block in sf.blocks(
            str(path),
            blocksize=min(_PEAK_BLOCK_FRAMES, max(bucket * 4, 1 << 13)),
            dtype="float32",
            always_2d=True,
        ):
            if block.size == 0:
                continue
            mono = block.mean(axis=1) if block.shape[1] > 1 else block[:, 0]
            position = 0
            while position < mono.shape[0]:
                take = min(bucket - consumed, mono.shape[0] - position)
                chunk = mono[position : position + take]
                if chunk.size:
                    bucket_max = max(bucket_max, float(np.max(np.abs(chunk))))
                position += take
                consumed += take
                if consumed >= bucket:
                    peaks.append(bucket_max)
                    bucket_max = 0.0
                    consumed = 0
            if len(peaks) >= points:
                break
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=415, detail=f"音频读取失败（{type(exc).__name__}）"
        ) from exc

    if consumed > 0 and len(peaks) < points:
        peaks.append(bucket_max)
    if not peaks:
        raise HTTPException(status_code=422, detail="音频为空，无法计算波形峰值")
    peaks = peaks[:points]
    return {
        "sample_rate": sample_rate,
        "frames": frame_count,
        "duration": round(frame_count / float(sample_rate), 3),
        "points": len(peaks),
        "peaks": peaks,
    }


def get_cached_peaks(path: Path, points: int) -> dict:
    """带缓存地计算峰值（缓存键 = 路径 + mtime_ns + size + points）。

    本函数为同步阻塞实现（soundfile 解码），**调用方必须经
    ``asyncio.to_thread`` 使用**，否则会阻塞事件循环。
    """
    stat = path.stat()
    key = (str(path), int(stat.st_mtime_ns), int(stat.st_size), int(points))
    with _PEAKS_CACHE_LOCK:
        cached = _PEAKS_CACHE.get(key)
    if cached is not None:
        return cached
    result = compute_peaks(path, points)
    with _PEAKS_CACHE_LOCK:
        if len(_PEAKS_CACHE) >= _PEAKS_CACHE_MAX:
            # 简单 FIFO 淘汰（波形缓存非关键数据，避免引入额外依赖）
            _PEAKS_CACHE.pop(next(iter(_PEAKS_CACHE)), None)
        _PEAKS_CACHE[key] = result
    return result


# 允许的音频扩展名 → media_type（唯一真相源：services/uploads.AUDIO_MEDIA_TYPES）；
# 不在表内的扩展名一律 404，避免暴露任意文件类型
_MEDIA_TYPES = AUDIO_MEDIA_TYPES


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
    """返回音频波形峰值（soundfile 分块解码 + numpy 分桶最大值；mtime+size 缓存）。"""
    base_dir = _category_dir_for(category)
    if base_dir is None:
        raise HTTPException(status_code=404, detail=f"未知音频类别: {category}")
    resolved = _resolve_audio_path(category, filename, base_dir)
    # 解码 + 分桶为 CPU 密集同步操作 → 线程池执行，避免阻塞事件循环
    result = await asyncio.to_thread(get_cached_peaks, resolved, int(points))
    return {
        "status": "success",
        "category": category,
        "name": resolved.relative_to(base_dir.resolve()).as_posix(),
        **result,
    }


@router.get("/{category}/{filename:path}")
async def serve_audio_file(category: str, filename: str):
    """按 category/filename 返回受控目录内的音频文件。"""
    base_dir = _category_dir_for(category)
    if base_dir is None:
        raise HTTPException(status_code=404, detail=f"未知音频类别: {category}")

    media_type = _MEDIA_TYPES.get(Path(filename).suffix.lower())
    if media_type is None:
        raise HTTPException(status_code=404, detail="不支持的音频文件类型")

    base_resolved = base_dir.resolve()
    try:
        resolved = (base_resolved / filename).resolve()
    except Exception:
        raise HTTPException(status_code=403, detail="非法文件路径")

    # 防路径穿越：解析后路径必须位于受控目录之内
    if not resolved.is_relative_to(base_resolved):
        logger.warning("音频路径穿越拦截: %s/%s -> %s", category, filename, resolved)
        raise HTTPException(status_code=403, detail="不允许访问受控目录之外的文件")

    if not resolved.is_file():
        raise HTTPException(status_code=404, detail="音频文件不存在")

    return FileResponse(path=str(resolved), media_type=media_type, filename=resolved.name)
