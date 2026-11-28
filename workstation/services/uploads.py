"""上传与本域音频类型共享工具（2026-11-28 审查 P2 收敛）。

本模块是后端「音频上传」相关事实的**唯一真相源**，用于消除此前分散在
``api/audio_uploads.py`` / ``api/projects.py`` / ``api/voice_refs.py`` /
``api/audio_files.py`` / ``api/protocol_status.py`` 的多份复制：

- 扩展名白名单：``SUPPORTED_AUDIO_SUFFIXES``（全部可接收）/ ``DECODABLE_AUDIO_SUFFIXES``
  （无需转码即可直接送推理或播放的常见容器）；
- 媒体类型表：``AUDIO_MEDIA_TYPES``（供受控文件服务返回 Content-Type，缺失扩展名会
  造成"列表里有 URL、请求必 404"的死链）；
- 流式限额落盘：``spool_upload()``（分块读取 + 超限 400 + 取消安全关闭句柄）。

约定：
- 各端点仍按自身下游能力声明"接受子集"（例如推理入口不接受 ffmpeg 才能解的 webm），
  但子集必须由本模块的集合派生，不得各写一份字面量；
- ``spool_upload`` 写入调用方给定的临时路径（``.part`` 等），临时文件的清理/改名
  由调用方负责，语义与原三处实现完全一致。
"""
from __future__ import annotations

from pathlib import Path

import anyio
from fastapi import HTTPException, UploadFile

# 全部可接收的音频扩展名（大小写不敏感比较，调用方先 lower()）
SUPPORTED_AUDIO_SUFFIXES: frozenset[str] = frozenset(
    {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".webm", ".opus", ".oga", ".aac"}
)

# 常见容器：soundfile/推理端可直接解码，无需 ffmpeg 转码
DECODABLE_AUDIO_SUFFIXES: frozenset[str] = frozenset(
    {".wav", ".mp3", ".flac", ".ogg", ".m4a"}
)

# 需要 ffmpeg 转码才能解码的录制格式（.m4a 多数解码器可直读，故不在此集合；
# 工程侧是否转码仍以 projects.store.CONVERT_SUFFIXES 为准）
TRANSCODE_AUDIO_SUFFIXES: frozenset[str] = SUPPORTED_AUDIO_SUFFIXES - DECODABLE_AUDIO_SUFFIXES

# 扩展名 → media_type；不在表内的扩展名一律 404（不暴露任意文件类型）
AUDIO_MEDIA_TYPES: dict[str, str] = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".opus": "audio/ogg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
}

# 单次读取块大小（内存占用上界 = 1MB + 1 字节探测位）
UPLOAD_CHUNK_BYTES = 1024 * 1024


async def spool_upload(file: UploadFile, destination: Path, max_bytes: int) -> int:
    """流式落盘上传内容到 ``destination``（超限/空文件抛 HTTPException 400）。

    语义与原 ``audio_uploads`` / ``voice_refs`` / ``projects`` 三处实现一致：
    每次最多多读 1 字节探测越界；句柄关闭包在 ``anyio.CancelScope(shield=True)``，
    请求取消时也能在 Windows 上关闭句柄；失败不删除 ``destination``
    （由调用方在 finally 中清理临时文件）。

    Args:
        file: FastAPI 上传对象（multipart 流）
        destination: 落盘目标路径（应为调用方生成的临时路径）
        max_bytes: 允许的最大字节数

    Returns:
        实际写入的字节数。

    Raises:
        HTTPException: 400（文件过大 / 上传文件为空）。
    """
    size = 0
    output = await anyio.open_file(destination, "xb")
    try:
        while True:
            chunk = await file.read(min(UPLOAD_CHUNK_BYTES, max_bytes - size + 1))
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


def unsupported_suffix_detail(suffix: str, allowed: frozenset[str], *, label: str = "音频格式") -> str:
    """统一的"不支持的扩展名"可读文案（中文，含允许列表）。"""
    return (
        f"不支持的{label}: {suffix or '(无扩展名)'}；"
        f"仅允许: {', '.join(sorted(allowed))}"
    )
