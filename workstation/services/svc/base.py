"""SVC 引擎抽象基座：统一请求/结果/就绪 DTO、协议与错误码。

设计约束（spec §9.2 冻结值）：
- 三者引擎 id 固定为 ``sovits_svc`` / ``seedvc`` / ``yingmusic``，默认 ``sovits_svc``。
- 统一响应形状 ``{status, output_filename, audio_url, engine}``。
- 错误码到 HTTP 状态码的映射集中在本模块，API 层只做转发。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable

DEFAULT_ENGINE = "sovits_svc"

ENGINE_IDS: tuple[str, ...] = ("sovits_svc", "seedvc", "yingmusic")

ENGINE_KINDS: dict[str, str] = {
    "sovits_svc": "trained",
    "seedvc": "zero_shot",
    "yingmusic": "zero_shot",
}

ERROR_STATUS_CODES: dict[str, int] = {
    "SVC_ENGINE_UNKNOWN": 400,
    "SVC_ENGINE_NOT_READY": 503,
    "SVC_INFER_FAILED": 502,
    "SVC_INFER_TIMEOUT": 504,
    "VOICE_REF_INVALID": 400,
}


def status_code_for(code: str) -> int:
    """返回错误码对应的 HTTP 状态码；未登记的错误码按 500 处理。"""
    return ERROR_STATUS_CODES.get(code, 500)


@dataclass
class SvcRequest:
    """统一 SVC 推理请求（engine 缺省为默认引擎）。"""

    engine: str = DEFAULT_ENGINE
    audio_path: str = ""
    model_path: str | None = None
    speaker_id: int = 0
    transpose: int = 0
    reference_audio_path: str | None = None
    voice_ref_id: str | None = None
    engine_params: dict[str, Any] = field(default_factory=dict)
    # 调用方声明的输入白名单根（流水线产物目录；缺省由适配器按 data/input 兜底）
    allowed_audio_root: str | None = None


@dataclass
class SvcResult:
    """统一 SVC 推理结果（响应形状与旧 /api/sovits-svc/infer 对齐并追加 engine）。"""

    status: str
    output_filename: str
    audio_url: str
    engine: str

    def to_dict(self) -> dict[str, Any]:
        """转为可 JSON 序列化的响应字典。"""
        return {
            "status": self.status,
            "output_filename": self.output_filename,
            "audio_url": self.audio_url,
            "engine": self.engine,
        }


@dataclass
class SvcReadiness:
    """引擎就绪 DTO（spec §9.2 冻结形状）。"""

    id: str
    name: str
    kind: str
    ready: bool
    reasons: list[str] = field(default_factory=list)
    models_count: int = 0
    install_hint: str = ""
    sdk_version: str = ""

    def to_dict(self) -> dict[str, Any]:
        """转为 GET /api/svc/engines 的单项字典。"""
        return {
            "id": self.id,
            "name": self.name,
            "kind": self.kind,
            "ready": self.ready,
            "reasons": list(self.reasons),
            "models_count": self.models_count,
            "install_hint": self.install_hint,
            "sdk_version": self.sdk_version,
        }


class SvcError(Exception):
    """SVC 领域异常：携带错误码与 HTTP 状态码，供 API 层统一映射。"""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status_code: int | None = None,
        details: dict[str, Any] | None = None,
    ):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code_for(code) if status_code is None else status_code
        self.details = dict(details or {})

    def to_dict(self) -> dict[str, Any]:
        """转为错误响应字典（API 层可直接使用）。"""
        return {"code": self.code, "message": self.message, "details": dict(self.details)}


@runtime_checkable
class SvcEngine(Protocol):
    """所有 SVC 引擎实现必须满足的协议。"""

    id: str
    display_name: str
    kind: str

    async def probe(self) -> SvcReadiness:
        """返回就绪状态；不得因引擎未安装而抛出异常。"""
        ...

    async def list_models(self) -> list[dict[str, Any]]:
        """返回可用模型/权重列表（形状由各引擎定义）。"""
        ...

    async def infer(self, request: SvcRequest) -> SvcResult:
        """执行推理；失败必须抛 SvcError（含错误码）。"""
        ...
