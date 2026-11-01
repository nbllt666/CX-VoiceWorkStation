"""音乐导出端点（spec R17）。

路由（`main.py` 以 prefix="/api/music" 挂载）：
- `GET  /songs/{song_id}/export?format=wav|midi|musicxml|mp3`
- `POST /drafts/{draft_id}/export`（body: `{format, song_id?}`）

语义：
- MIDI / MusicXML 由 music21 从歌谱生成（复用 `protocols/tool_registry._build_music21_stream`
  的谱面构建逻辑，保持与 CXFC `music_export` 工具一致的音符/和弦/歌词处理）；
- WAV 返回既有合成成品 `final.wav` 文件流（不重新合成；未完成/缺文件给可读错误）；
- MP3 仅当 `config.audio_edit.ffmpeg_path` 实际存在时经 ffmpeg 转码，否则 503 可读指引；
- 草稿导出 MIDI/MusicXML 取草稿快照；草稿 WAV/MP3 需提供 `song_id`（草稿本身不含音频）。
"""
from __future__ import annotations

import logging
import os
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

from workstation.config import get_settings
from workstation.music import draft_registry
from workstation.music.score import validate_score
from workstation.protocols.tool_registry import _build_music21_stream
from workstation.services.song_pipeline import get_song_pipeline

logger = logging.getLogger(__name__)
router = APIRouter()

_SUPPORTED_FORMATS = ("wav", "midi", "musicxml", "mp3")
_SCORE_FORMATS = ("midi", "musicxml")
_SUFFIX = {"midi": ".mid", "musicxml": ".musicxml", "wav": ".wav", "mp3": ".mp3"}
_MEDIA_TYPE = {
    "midi": "audio/midi",
    "musicxml": "application/vnd.recordare.musicxml+xml",
    "wav": "audio/wav",
    "mp3": "audio/mpeg",
}
_FFMPEG_TIMEOUT = 120.0


class DraftExportRequest(BaseModel):
    """`POST /api/music/drafts/{draft_id}/export` 请求体。"""

    format: str = Field("midi", description="导出格式：midi/musicxml/wav/mp3")
    song_id: Optional[str] = Field(
        None, description="草稿 WAV/MP3 导出所需的合成任务 id（草稿不含音频）"
    )


# ---------------------------------------------------------------------------
# 辅助
# ---------------------------------------------------------------------------


def _safe_filename(title: str) -> str:
    """歌名 → 安全文件名（剔除路径分隔符与 Windows 非法字符）。"""
    cleaned = re.sub(r'[\\/:*?"<>|]', "_", str(title or "score")).strip()
    return cleaned or "score"


def check_export_format(fmt: str) -> str:
    """规范化并校验导出格式（非法 → 400）。"""
    normalized = str(fmt or "").strip().lower()
    if normalized not in _SUPPORTED_FORMATS:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的导出格式: {fmt!r}（可用: {', '.join(_SUPPORTED_FORMATS)}）",
        )
    return normalized


def render_score_bytes(score: dict, fmt: str) -> bytes:
    """由歌谱生成 MIDI/MusicXML 字节（music21 写临时文件后读取）。"""
    if fmt not in _SCORE_FORMATS:
        raise ValueError(f"仅 midi/musicxml 支持由歌谱渲染: {fmt!r}")
    score_stream = _build_music21_stream(score)
    with tempfile.TemporaryDirectory() as temp_dir:
        target = os.path.join(temp_dir, f"export{_SUFFIX[fmt]}")
        try:
            score_stream.write(fmt, fp=target)
        except Exception as exc:  # music21 异常统一转可读错误
            raise RuntimeError(f"music21 导出失败: {type(exc).__name__}: {exc}") from exc
        with open(target, "rb") as fp:
            return fp.read()


def _validated_score(score: Any) -> dict:
    """校验并规范化歌谱；非法 → 400（逐条错误）。"""
    if not isinstance(score, dict):
        raise HTTPException(status_code=400, detail="歌谱缺失或不是 JSON 对象")
    ok, errors, normalized = validate_score(score)
    if not ok:
        raise HTTPException(status_code=400, detail="歌谱校验失败: " + "; ".join(errors))
    return normalized


def ffmpeg_available() -> tuple[bool, str]:
    """MP3 可用性：仅由 `config.audio_edit.ffmpeg_path` 的实际存在性决定。"""
    ffmpeg_path = getattr(get_settings().audio_edit, "ffmpeg_path", "")
    if not ffmpeg_path:
        return False, "未配置 audio_edit.ffmpeg_path"
    path = Path(ffmpeg_path)
    if not path.is_file():
        return False, f"ffmpeg 未就位: {path}"
    return True, str(path)


def convert_wav_to_mp3(wav_path: Path) -> bytes:
    """WAV → MP3（ffmpeg 子进程，超时/失败可读错误）。"""
    available, detail = ffmpeg_available()
    if not available:
        raise HTTPException(
            status_code=503,
            detail=(
                f"MP3 导出不可用：{detail}。MIDI/MusicXML/WAV 导出不受影响；"
                "将 ffmpeg 放入 tools/ffmpeg 或配置 audio_edit.ffmpeg_path 后启用"
            ),
        )
    with tempfile.TemporaryDirectory() as temp_dir:
        target = Path(temp_dir) / "export.mp3"
        command = [
            detail,
            "-y",
            "-i",
            str(wav_path),
            "-codec:a",
            "libmp3lame",
            "-q:a",
            "2",
            str(target),
        ]
        try:
            completed = subprocess.run(
                command,
                capture_output=True,
                timeout=_FFMPEG_TIMEOUT,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(
                status_code=500, detail=f"MP3 转换失败: {type(exc).__name__}: {exc}"
            ) from exc
        if completed.returncode != 0 or not target.is_file():
            tail = (completed.stderr or b"").decode("utf-8", errors="replace")[-400:]
            raise HTTPException(
                status_code=500,
                detail=f"MP3 转换失败（ffmpeg 退出码 {completed.returncode}）: {tail.strip()}",
            )
        return target.read_bytes()


def _song_final_wav(song_id: str) -> Path:
    """定位歌曲成品 final.wav（防穿越双保险）。"""
    songs_dir = Path(get_settings().music.songs_dir).resolve()
    audio_path = (songs_dir / song_id / "final.wav").resolve()
    if not audio_path.is_relative_to(songs_dir):
        raise HTTPException(status_code=403, detail="非法歌曲路径")
    return audio_path


def _file_response(payload: bytes, fmt: str, filename: str) -> Response:
    """构造附件下载响应（文件名支持中文：ASCII 兜底 + RFC 5987 `filename*`）。"""
    from urllib.parse import quote

    ascii_fallback = filename.encode("ascii", "ignore").decode("ascii").strip()
    if not ascii_fallback or ascii_fallback.startswith("."):
        ascii_fallback = f"export{_SUFFIX[fmt]}"
    disposition = (
        f'attachment; filename="{ascii_fallback}"; '
        f"filename*=UTF-8''{quote(filename, safe='')}"
    )
    return Response(
        content=payload,
        media_type=_MEDIA_TYPE[fmt],
        headers={"Content-Disposition": disposition},
    )


def _export_from_score(score: dict, fmt: str) -> Response:
    """按歌谱导出 MIDI/MusicXML。"""
    normalized = _validated_score(score)
    try:
        payload = render_score_bytes(normalized, fmt)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    title = _safe_filename(normalized.get("title", "score"))
    return _file_response(payload, fmt, f"{title}{_SUFFIX[fmt]}")


def _export_song_audio(song_id: str, fmt: str) -> Response:
    """导出歌曲成品音频：wav 直接文件流，mp3 经 ffmpeg 转码。"""
    info = get_song_pipeline().get_task(song_id)
    if info is None:
        raise HTTPException(status_code=404, detail=f"歌曲不存在: {song_id}")
    if info.get("status") != "completed":
        raise HTTPException(
            status_code=409,
            detail=f"歌曲尚未完成合成（status={info.get('status')}），暂无可导出的音频",
        )
    wav_path = _song_final_wav(song_id)
    if not wav_path.is_file():
        raise HTTPException(status_code=404, detail=f"歌曲成品音频缺失: {wav_path.name}")
    title = _safe_filename(info.get("title") or song_id)
    if fmt == "wav":
        payload = wav_path.read_bytes()
    else:
        payload = convert_wav_to_mp3(wav_path)
    return _file_response(payload, fmt, f"{title}{_SUFFIX[fmt]}")


# ---------------------------------------------------------------------------
# 端点
# ---------------------------------------------------------------------------


@router.get("/songs/{song_id}/export")
async def export_song(song_id: str, format: str = Query("wav", description="导出格式")):
    """导出歌曲：wav（成品文件流）/ midi / musicxml / mp3（ffmpeg 可用时）。"""
    fmt = check_export_format(format)
    if fmt in _SCORE_FORMATS:
        info = get_song_pipeline().get_task(song_id)
        if info is None:
            raise HTTPException(status_code=404, detail=f"歌曲不存在: {song_id}")
        score = info.get("score")
        if not isinstance(score, dict):
            raise HTTPException(status_code=409, detail=f"歌曲元数据缺少歌谱快照: {song_id}")
        return _export_from_score(score, fmt)
    return _export_song_audio(song_id, fmt)


@router.post("/drafts/{draft_id}/export")
async def export_draft(draft_id: str, request: DraftExportRequest):
    """导出草稿：midi / musicxml 取草稿快照；wav / mp3 需提供已完成的 song_id。"""
    fmt = check_export_format(request.format)
    if fmt in _SCORE_FORMATS:
        result = draft_registry.get_draft(draft_id)
        if not result.get("success"):
            raise HTTPException(status_code=404, detail=f"草稿不存在: {draft_id}")
        return _export_from_score(result.get("snapshot") or {}, fmt)

    song_id = (request.song_id or "").strip()
    if not song_id:
        raise HTTPException(
            status_code=400,
            detail="草稿不含音频：wav/mp3 导出需要提供 song_id（经 music_sing 合成后的任务 id）",
        )
    return _export_song_audio(song_id, fmt)
