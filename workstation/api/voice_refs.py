"""音色库 REST API（Task 4）。

挂载：``main.py`` 以 prefix ``/api/voice-refs`` 注册。
- GET    /api/voice-refs                    列表摘要（index.json）
- POST   /api/voice-refs                    建卡（multipart: file/name/tags/rating）
- POST   /api/voice-refs/import             导入 .cxvoice / .cxvoicelib（multipart file）
- GET    /api/voice-refs/{id}               完整音色卡
- DELETE /api/voice-refs/{id}               删除卡片
- GET    /api/voice-refs/{id}/export        导出 .cxvoice（zip 下载）
- POST   /api/voice-refs/{id}/ab            A/B 双引擎试听（可选评分回写）
"""
from __future__ import annotations

import logging
import uuid
from pathlib import Path
from typing import Optional

import anyio
from fastapi import APIRouter, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from workstation.config import get_settings
from workstation.services.svc.base import SvcError
from workstation.services.voice_refs import abtest, store

logger = logging.getLogger(__name__)
router = APIRouter()

_ALLOWED_EXTENSIONS = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aac", ".opus"}
_IMPORT_EXTENSIONS = {store.EXPORT_SUFFIX, store.LIBRARY_EXPORT_SUFFIX}
_UPLOAD_CHUNK_BYTES = 1024 * 1024


class AbTestRequest(BaseModel):
    """A/B 请求体（两路共用输入音频与音色卡）。"""

    audio_path: str = Field(..., description="输入音频绝对路径（受控目录内）")
    engine_a: str = Field(..., description="A 路引擎 id")
    engine_b: str = Field(..., description="B 路引擎 id")
    ratings: Optional[dict] = Field(
        None, description="可选人工评分 {A: 0–5, B: 0–5}，回写音色卡 rating"
    )


def _to_http(exc: Exception) -> HTTPException:
    """领域异常 → HTTPException（保留可读中文消息）。"""
    if isinstance(exc, store.VoiceRefError):
        return HTTPException(status_code=exc.status_code, detail=exc.message)
    if isinstance(exc, abtest.AbTestError):
        return HTTPException(status_code=exc.status_code, detail=exc.message)
    if isinstance(exc, SvcError):
        return HTTPException(status_code=exc.status_code, detail=exc.message)
    return HTTPException(status_code=500, detail=str(exc))


async def _spool_upload(file: UploadFile, destination: Path, max_bytes: int) -> int:
    """流式落盘上传内容到受控临时文件（超限/空文件 400）。"""
    size = 0
    output = await anyio.open_file(destination, "xb")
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


def _temp_dir() -> Path:
    """上传临时目录（音色库根内，保证 realpath 白名单口径一致）。"""
    directory = store.root_dir() / ".uploads"
    directory.mkdir(parents=True, exist_ok=True)
    return directory


@router.get("")
async def list_voice_refs():
    """列出音色卡摘要（id 顺序按 created_at 升序）。"""
    try:
        items = store.list_summaries()
    except store.VoiceRefError as exc:
        raise _to_http(exc)
    return {"status": "success", "items": items}


@router.post("", status_code=201)
async def create_voice_ref(
    file: UploadFile = File(...),
    name: str = Form(""),
    tags: str = Form(""),
    rating: int = Form(0),
):
    """上传参考音频建卡（后端统一归一化为 16-bit PCM mono 44.1k）。"""
    original_name = file.filename or ""
    suffix = Path(original_name).suffix.lower()
    if suffix not in _ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"不支持的音频格式: {suffix or '(无扩展名)'}；"
                f"仅允许: {', '.join(sorted(_ALLOWED_EXTENSIONS))}"
            ),
        )

    settings = get_settings()
    max_bytes = max(1, int(settings.voice_library.max_upload_mb)) * 1024 * 1024
    if file.size is not None and file.size > max_bytes:
        raise HTTPException(
            status_code=400,
            detail=f"文件过大: {file.size} 字节，超过上限 {settings.voice_library.max_upload_mb}MB",
        )

    temporary = _temp_dir() / f"{uuid.uuid4().hex[:12]}{suffix}"
    try:
        await _spool_upload(file, temporary, max_bytes)
        meta = store.create_card(
            name,
            temporary,
            tags=tags,
            rating=rating,
            original_filename=original_name,
        )
    except (store.VoiceRefError, HTTPException) as exc:
        if isinstance(exc, HTTPException):
            raise
        raise _to_http(exc)
    finally:
        temporary.unlink(missing_ok=True)
    return {"status": "success", "card": meta}


@router.post("/import", status_code=201)
async def import_voice_refs(file: UploadFile = File(...)):
    """导入单卡（.cxvoice）或多卡（.cxvoicelib）包；id 冲突自动改名并标注来源。"""
    original_name = file.filename or ""
    suffix = Path(original_name).suffix.lower()
    if suffix not in _IMPORT_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"不支持的导入格式: {suffix or '(无扩展名)'}；"
                f"仅允许: {', '.join(sorted(_IMPORT_EXTENSIONS))}"
            ),
        )

    settings = get_settings()
    max_bytes = max(1, int(settings.voice_library.max_upload_mb)) * 1024 * 1024
    if file.size is not None and file.size > max_bytes:
        raise HTTPException(
            status_code=400,
            detail=f"文件过大: {file.size} 字节，超过上限 {settings.voice_library.max_upload_mb}MB",
        )

    temporary = _temp_dir() / f"{uuid.uuid4().hex[:12]}{suffix}"
    try:
        await _spool_upload(file, temporary, max_bytes)
        imported = store.import_archive(temporary, original_name)
    except (store.VoiceRefError, HTTPException) as exc:
        if isinstance(exc, HTTPException):
            raise
        raise _to_http(exc)
    finally:
        temporary.unlink(missing_ok=True)
    return {"status": "success", "imported": imported}


@router.get("/{vr_id}")
async def get_voice_ref(vr_id: str):
    """读取完整音色卡。"""
    try:
        return {"status": "success", "card": store.get_card(vr_id)}
    except store.VoiceRefError as exc:
        raise _to_http(exc)


@router.delete("/{vr_id}")
async def delete_voice_ref(vr_id: str):
    """删除音色卡（目录 + 索引摘要）。"""
    try:
        store.delete_card(vr_id)
    except store.VoiceRefError as exc:
        raise _to_http(exc)
    return {"status": "success", "id": vr_id}


@router.get("/{vr_id}/preview")
async def preview_voice_ref(vr_id: str):
    """试听：返回 ``preview.wav``（缺失时回落 ``ref.wav``）。"""
    try:
        reference = store.resolve_path(vr_id)
    except store.VoiceRefError as exc:
        raise _to_http(exc)
    preview = reference.with_name("preview.wav")
    candidate = preview if preview.is_file() else reference
    return FileResponse(
        str(candidate),
        media_type="audio/wav",
        filename=f"{vr_id}_{candidate.name}",
    )


@router.get("/{vr_id}/export")
async def export_voice_ref(vr_id: str):
    """导出单卡 ``.cxvoice``（zip{meta.json, ref.wav, preview.wav}）。"""
    try:
        payload = store.export_card(vr_id)
    except store.VoiceRefError as exc:
        raise _to_http(exc)
    return Response(
        content=payload,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{vr_id}{store.EXPORT_SUFFIX}"'},
    )


@router.post("/{vr_id}/ab")
async def ab_test(vr_id: str, request: AbTestRequest):
    """A/B：两引擎各推理一次，产物落盘并可回写评分。"""
    try:
        job = await abtest.run_ab(
            request.audio_path,
            vr_id,
            request.engine_a,
            request.engine_b,
            ratings=request.ratings,
        )
    except (store.VoiceRefError, abtest.AbTestError, SvcError) as exc:
        raise _to_http(exc)
    return {"status": "success", "ab": job}
