"""统一 SVC 引擎 API（spec R5/R6：`/api/svc/*`）。

挂载：``main.py`` 以 prefix ``/api/svc`` 注册。

- GET  /engines                 三引擎就绪列表（含 reasons / install_hint / sdk_version）
- GET  /engines/{id}/models     指定引擎的模型/权重列表（未知引擎 400）
- POST /engines/{id}/install    触发零样本引擎在线安装（内置/未知引擎 400）
- GET  /engines/{id}/install    安装任务状态（idle/running/succeeded/failed + 事件/日志）
- POST /infer                   统一推理（engine 缺省取配置默认引擎）
- GET  /diagnostics             最近 20 次推理的诊断环（engine/耗时/退出码/时间）

错误映射集中在 ``services/svc/base.ERROR_STATUS_CODES``：
未知引擎 400、未就绪 503、推理失败 502、超时 504；内置引擎不可安装 400。
"""
from __future__ import annotations

import logging
from typing import Any, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from workstation.services.svc import install_manager, registry
from workstation.services.svc.base import (
    SvcError,
    SvcRequest,
    allowed_audio_root,
    resolve_allowed_audio_path,
)

logger = logging.getLogger(__name__)
router = APIRouter()


class SvcInferRequest(BaseModel):
    """POST /infer 请求体（与 ``SvcRequest`` 字段一一对应）。"""

    engine: Optional[str] = Field(
        None, description="引擎 id（sovits_svc/seedvc/yingmusic；缺省取配置默认引擎）"
    )
    audio_path: str = Field(..., description="输入音频路径（受控目录内）")
    model_path: Optional[str] = Field(None, description="模型/checkpoint 路径（sovits_svc 必填）")
    speaker_id: int = Field(0, description="说话人 id（sovits_svc 生效）")
    transpose: int = Field(0, description="变调半音数")
    reference_audio_path: Optional[str] = Field(
        None, description="参考音频路径（零样本引擎；与 voice_ref_id 二选一）"
    )
    voice_ref_id: Optional[str] = Field(
        None, description="音色卡 id（零样本引擎；优先于 reference_audio_path）"
    )
    engine_params: dict[str, Any] = Field(
        default_factory=dict, description="引擎私有参数（如 diffusion_steps/cluster_model_path）"
    )


class SvcInstallRequest(BaseModel):
    """POST /engines/{id}/install 请求体（未声明字段直接 422，避免误触发）。

    仅暴露 ``device`` / ``mirror``；``--dry-run`` 等 CLI 参数不得经 API 透传。
    """

    model_config = ConfigDict(extra="forbid")

    device: Optional[str] = Field(
        None, description="推理设备 auto|cpu|cuda（可选，仅显式提供时透传）"
    )
    mirror: Optional[str] = Field(
        None, description="下载镜像 hf|modelscope|none（可选，仅显式提供时透传）"
    )


def _to_http(exc: SvcError) -> HTTPException:
    """SvcError → HTTPException（保留错误码于 detail.code）。"""
    return HTTPException(
        status_code=exc.status_code,
        detail={"code": exc.code, "message": exc.message, "details": exc.details},
    )


def _build_request(payload: SvcInferRequest) -> SvcRequest:
    """把 API 请求体转为领域请求（engine 空串表示使用配置默认引擎）。

    N-2 收口：入口即做 fail-closed 路径校验（越界/不存在 → ``SvcError`` 400，
    错误码 ``SVC_AUDIO_PATH_INVALID``），并把 resolve 后的绝对路径与白名单根
    ``data/`` 一起注入 ``SvcRequest``——否则 ``sovits_svc`` 适配器会退回
    ``data/input`` 单根（``sovits_svc_infer`` 的 ``allowed_audio_root is None`` 分支），
    与 seedvc/yingmusic 的三根口径不一致。
    """
    root = allowed_audio_root()
    audio_path = resolve_allowed_audio_path(payload.audio_path, root=root)
    reference_audio_path = (
        resolve_allowed_audio_path(
            payload.reference_audio_path, root=root, field="reference_audio_path"
        )
        if (payload.reference_audio_path or "").strip()
        else None
    )
    return SvcRequest(
        engine=(payload.engine or "").strip(),
        audio_path=str(audio_path),
        model_path=payload.model_path,
        speaker_id=payload.speaker_id,
        transpose=payload.transpose,
        reference_audio_path=str(reference_audio_path) if reference_audio_path else None,
        voice_ref_id=payload.voice_ref_id,
        engine_params=dict(payload.engine_params or {}),
        allowed_audio_root=root,
    )


def _ensure_installable(engine_id: str) -> None:
    """校验引擎可在线安装：内置引擎/未知引擎均 400，且不会启动子进程。"""
    if engine_id in install_manager.BUILTIN_ENGINES:
        raise SvcError(
            "SVC_ENGINE_BUILTIN",
            f"{engine_id} 为内置引擎，无需安装",
            status_code=400,
            details={"engine": engine_id},
        )
    if engine_id not in install_manager.INSTALLABLE_ENGINES:
        raise SvcError(
            "SVC_ENGINE_UNKNOWN",
            f"未知 SVC 引擎: {engine_id}；可安装引擎: "
            f"{', '.join(install_manager.INSTALLABLE_ENGINES)}（sovits_svc 为内置引擎）",
            details={
                "engine": engine_id,
                "installable": list(install_manager.INSTALLABLE_ENGINES),
            },
        )


@router.get("/engines")
async def list_svc_engines():
    """三引擎就绪列表（固定顺序 sovits_svc/seedvc/yingmusic）。"""
    items = await registry.list_engines()
    return {
        "status": "success",
        "default_engine": registry.default_engine_id(),
        "engines": [item.to_dict() for item in items],
    }


@router.get("/engines/{engine_id}/models")
async def list_engine_models(engine_id: str):
    """指定引擎的模型/权重列表；未知引擎 → 400。"""
    try:
        models = await registry.get_engine_models(engine_id)
    except SvcError as exc:
        raise _to_http(exc)
    return {"status": "success", "engine": engine_id, "models": models}


@router.post("/engines/{engine_id}/install")
async def start_engine_install(
    engine_id: str,
    request: Optional[SvcInstallRequest] = None,
):
    """触发零样本引擎在线安装。

    - ``sovits_svc`` / 未知引擎 → 400，不启动子进程；
    - 运行中重复触发 → 200 + 同一 ``task_id``（不并发启动第二个子进程）；
    - ``idle/succeeded/failed`` 再次触发 → 200 + 新 ``task_id``（重新安装）。
    """
    try:
        _ensure_installable(engine_id)
    except SvcError as exc:
        raise _to_http(exc)

    payload = request or SvcInstallRequest()
    try:
        task = await install_manager.start_install(
            engine_id, device=payload.device, mirror=payload.mirror
        )
    except SvcError as exc:  # 保留未来可能的领域错误映射
        raise _to_http(exc)
    return task


@router.get("/engines/{engine_id}/install")
async def get_engine_install(engine_id: str):
    """安装任务状态：idle/running/succeeded/failed + events/log_tail/exit_code/error。"""
    try:
        _ensure_installable(engine_id)
    except SvcError as exc:
        raise _to_http(exc)
    return install_manager.get_install_status(engine_id)


@router.post("/infer")
async def infer(request: SvcInferRequest):
    """统一推理入口：响应形状 {status, output_filename, audio_url, engine}。"""
    try:
        result = await registry.infer(_build_request(request))
    except SvcError as exc:
        raise _to_http(exc)
    return result.to_dict()


@router.get("/diagnostics")
async def diagnostics():
    """最近 20 次推理诊断（进程内环形缓冲，按发生顺序）。"""
    items = registry.recent_inferences()
    return {
        "status": "success",
        "capacity": registry.DIAGNOSTICS_CAPACITY,
        "count": len(items),
        "items": items,
    }
