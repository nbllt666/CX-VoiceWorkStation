"""
双人合唱 API（change-id: enhance-cover-pitch-analysis-duet Task 3）

最终 URL（main.py 注册 prefix="/api/cover"，本 router 内路径以 /duet 开头）：
- POST /api/cover/duet          ：提交双人合唱任务 → 202 {status, task_id}
- GET  /api/cover/duet/{task_id}：任务状态/当前阶段/进度/实际采用 transpose/错误
- GET  /api/cover/duet          ：能力就绪情况（Task 1 骨架保留，无副作用）

守卫：separation 未就绪（enabled=false 或引擎目录缺失）→ 503，
复用 api/cover.py 的 separation_ready / separation_unavailable_detail。
输入白名单与 /api/cover/analyze 完全同源（services/security_utils.resolve_input_audio_path，
仅允许 data/input 上传产物），白名单外/不存在一律 400（2026-11-28 审查 P1 #5）。
成品播放：/api/audio-files/duet/{task_id}/final.wav（audio_files duet 类别）。
"""
from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from workstation.api.cover import separation_ready, separation_unavailable_detail
from workstation.config import get_settings
from workstation.services import duet_pipeline
from workstation.services.security_utils import UploadPathError, resolve_input_audio_path

logger = logging.getLogger(__name__)
router = APIRouter()


class DuetCreateRequest(BaseModel):
    """双人合唱任务提交参数（与 duet_pipeline._normalize_params 对齐）。

    model_a/model_b 为空 = 该声部保留原声；transpose_a/transpose_b 显式给值时
    覆盖自动推荐；query_a/query_b 为 AudioSep 文本查询描述。
    """

    audio_path: str
    model_a: Optional[str] = None
    model_b: Optional[str] = None
    svc_engine: Optional[str] = None
    voice_ref_id: Optional[str] = None
    reference_audio_path: Optional[str] = None
    voice_ref_id_a: Optional[str] = None
    voice_ref_id_b: Optional[str] = None
    reference_audio_path_a: Optional[str] = None
    reference_audio_path_b: Optional[str] = None
    # 前端分路字段别名（与 voice_ref_id_a/b 等价）
    engine_a: Optional[str] = None
    engine_b: Optional[str] = None
    voice_ref_a: Optional[str] = None
    voice_ref_b: Optional[str] = None
    reference_audio_a: Optional[str] = None
    reference_audio_b: Optional[str] = None
    transpose_a: Optional[int] = None
    transpose_b: Optional[int] = None
    auto_transpose: bool = True
    query_a: Optional[str] = None
    query_b: Optional[str] = None
    gain_a: float = 1.0
    gain_b: float = 1.0
    accompaniment_gain: float = 0.8

    def normalized(self) -> dict:
        """归一分路别名为规范字段；同引擎（或未指定）时回落单值字段。"""
        data = self.model_dump()
        engine_a = data.pop("engine_a", None)
        engine_b = data.pop("engine_b", None)
        data["voice_ref_id_a"] = data.get("voice_ref_id_a") or data.pop("voice_ref_a", None)
        data["voice_ref_id_b"] = data.get("voice_ref_id_b") or data.pop("voice_ref_b", None)
        data["reference_audio_path_a"] = data.get("reference_audio_path_a") or data.pop(
            "reference_audio_a", None
        )
        data["reference_audio_path_b"] = data.get("reference_audio_path_b") or data.pop(
            "reference_audio_b", None
        )
        if engine_a and not data.get("svc_engine"):
            data["svc_engine"] = engine_a
        # 两路引擎不同时，以 A 路为任务引擎并在参数中显式记录（当前引擎模型为单值）
        if engine_a and engine_b and engine_a != engine_b:
            data["svc_engine"] = engine_a
            data["engine_b"] = engine_b
        return data


@router.post("/duet", status_code=202)
async def create_duet(request: DuetCreateRequest):
    """提交双人合唱任务（202 Accepted，任务异步执行）。"""
    if not separation_ready():
        raise HTTPException(status_code=503, detail=separation_unavailable_detail())
    # 输入白名单：与 /api/cover/analyze 同源实现（data/input），越界不进入流水线。
    # #19 残余收口：resolve 结果必须写回下传参数，否则「校验点」与「消费点」不同源
    # （原先丢弃返回值，相对路径仍按进程 CWD 在下游二次解析）。
    try:
        resolved_audio = resolve_input_audio_path(
            request.audio_path, get_settings().audio_upload.input_dir
        )
    except UploadPathError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    params = request.normalized()
    params["audio_path"] = str(resolved_audio)
    try:
        task_id = await duet_pipeline.create_duet_task(params)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"status": "accepted", "task_id": task_id}


@router.get("/duet/{task_id}")
async def get_duet_task_status(task_id: str):
    """查询双人合唱任务状态/当前阶段/进度/实际采用 transpose/错误。"""
    task = duet_pipeline.get_duet_task(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"任务不存在: {task_id}")
    return task


@router.get("/duet")
async def duet_capability_status():
    """能力就绪情况端点（GET /api/cover/duet，Task 1 骨架保留，无副作用）。"""
    settings = get_settings()
    ready = separation_ready()
    payload = {
        "status": "success",
        "enabled": bool(settings.separation.enabled),
        "separation_ready": ready,
        "note": "POST /duet 提交任务，GET /duet/{task_id} 查询状态（Task 3 已填充）",
    }
    if not ready:
        payload["hint"] = separation_unavailable_detail()
    return payload
