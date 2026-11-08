"""
So-VITS-SVC 推理与模型列表 API（兼容别名）

职责（spec R6：保留旧路径与响应形状）：
- POST /infer  ：等价 ``POST /api/svc/infer`` + ``engine=sovits_svc``；
                 响应仅含 {status, output_filename, audio_url}（不含 engine）
- GET  /models ：等价 ``GET /api/svc/engines/sovits_svc/models``，形状
                 {name, path, created, g_model, d_model} 保持不变

实际执行统一走 ``services/svc/registry``（不直接实例化适配器），
训练全链路已迁至 CXO-ModelStation（端口 8300）。
"""
from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from workstation.services.svc import registry
from workstation.services.svc.base import SvcError, SvcRequest

logger = logging.getLogger(__name__)
router = APIRouter()

_ENGINE_ID = "sovits_svc"


class SVCInferRequest(BaseModel):
    audio_path: str
    model_path: Optional[str] = None
    speaker_id: int = 0
    transpose: int = 0
    cluster_model_path: Optional[str] = None


@router.post("/infer")
async def infer(request: SVCInferRequest):
    """So-VITS-SVC 推理（翻唱变声），旧响应形状保持不变。"""
    engine_params = (
        {"cluster_model_path": request.cluster_model_path}
        if request.cluster_model_path
        else {}
    )
    svc_request = SvcRequest(
        engine=_ENGINE_ID,
        audio_path=request.audio_path,
        model_path=request.model_path,
        speaker_id=request.speaker_id,
        transpose=request.transpose,
        engine_params=engine_params,
    )
    try:
        result = await registry.infer(svc_request)
    except SvcError as exc:
        logger.error("So-VITS-SVC infer error: %s", exc.message)
        raise HTTPException(status_code=exc.status_code, detail=exc.message)
    except Exception as e:  # 兜底：与旧实现一致，未预期异常映射 500
        logger.error("So-VITS-SVC infer error: %s", e)
        raise HTTPException(status_code=500, detail=str(e))

    return {
        "status": result.status,
        "output_filename": result.output_filename,
        "audio_url": result.audio_url,
    }


@router.get("/models")
async def list_models():
    """列出可用模型（引擎适配器只读扫描模型目录，形状保持不变）。"""
    try:
        models = await registry.get_engine_models(_ENGINE_ID)
    except SvcError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message)
    except Exception as e:
        logger.error("Failed to list So-VITS-SVC models: %s", e)
        raise HTTPException(status_code=500, detail=str(e))
    return {"status": "success", "models": models}
