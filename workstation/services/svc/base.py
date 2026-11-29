"""SVC 引擎抽象基座：统一请求/结果/就绪 DTO、协议与错误码。

设计约束（spec §9.2 冻结值）：
- 三者引擎 id 固定为 ``sovits_svc`` / ``seedvc`` / ``yingmusic``，默认 ``sovits_svc``。
- 统一响应形状 ``{status, output_filename, audio_url, engine}``。
- 错误码到 HTTP 状态码的映射集中在本模块，API 层只做转发。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol, runtime_checkable

DEFAULT_ENGINE = "sovits_svc"

# 项目根（workstation/services/svc/base.py → 上三级），仅用于配置缺失时的兜底锚点
_PROJECT_ROOT = Path(__file__).resolve().parents[3]

# 输入音频路径非法（越界 / 不存在 / 非法字符）；不登记进 ERROR_STATUS_CODES
# （该映射表为 spec §9.2 冻结值），由 helper 显式带 status_code=400。
AUDIO_PATH_INVALID_CODE = "SVC_AUDIO_PATH_INVALID"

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


def allowed_audio_root(settings: Any | None = None) -> str:
    """返回输入音频白名单根（数据根 ``data/``），供 API/工具层注入 ``SvcRequest``。

    为什么取数据根而不是 ``data/input``：SVC 推理的合法输入同时来自
    ``data/input``（上传落盘点）、``data/music/songs``（歌曲流水线产物）与
    ``data/voice_refs``（音色卡参考音频），三者同属 ``data/``。与
    ``services/svc/seedvc.py`` 的 ``_allowed_audio_roots()`` 三根同源，
    也与 ``song_pipeline`` / ``duet_pipeline`` / ``voice_refs/abtest`` 的既有
    注入先例一致（单根适配器只能收一个根，故取公共祖先）。

    派生顺序（不跨越模块下划线私有函数）：
    1. ``settings.audio_upload.input_dir`` 的父目录——上传落盘点的父即数据根，
       且测试替换 input_dir 时白名单根随之隔离；
    2. 回退 ``settings.svc.data_root``；
    3. 再回退项目根下 ``data/``。

    Args:
        settings: 可选配置对象（缺省读取 ``get_settings()``）。

    Returns:
        resolve 后的绝对路径字符串。
    """
    if settings is None:
        from workstation.config import get_settings

        settings = get_settings()

    input_dir = str(getattr(getattr(settings, "audio_upload", None), "input_dir", "") or "").strip()
    if input_dir:
        return str(Path(input_dir).resolve().parent)

    data_root = str(getattr(getattr(settings, "svc", None), "data_root", "") or "").strip()
    if data_root:
        return str(Path(data_root).resolve())

    return str((_PROJECT_ROOT / "data").resolve())


def resolve_allowed_audio_path(
    audio_path: str | None,
    *,
    root: str | None = None,
    field: str = "audio_path",
    settings: Any | None = None,
) -> Path:
    """fail-closed 校验输入音频路径：resolve 后必须落在白名单根内且文件已存在。

    相对路径锚**项目根**解析（复用 ``services/svc/manifest.resolve_project_path``），
    与 ``seedvc`` / ``yingmusic`` 适配器同口径，不锚定进程 CWD。

    Args:
        audio_path: 用户/工具提供的音频路径（相对或绝对）。
        root: 白名单根（缺省 ``allowed_audio_root(settings)``）。
        field: 报错时回显的字段名（``audio_path`` / ``reference_audio_path``）。
        settings: 可选配置对象。

    Returns:
        resolve 后的绝对路径。

    Raises:
        SvcError: 空路径 / 解析失败 / 越出白名单根 / 白名单内文件不存在
            （错误码 ``SVC_AUDIO_PATH_INVALID``，HTTP 400）。
    """
    from workstation.services.svc.manifest import resolve_project_path

    root_path = Path(root or allowed_audio_root(settings)).resolve()
    raw = str(audio_path or "").strip()
    if not raw:
        raise SvcError(
            AUDIO_PATH_INVALID_CODE,
            f"{field} 不能为空",
            status_code=400,
            details={"field": field},
        )
    try:
        resolved = resolve_project_path(raw).resolve()
    except (OSError, RuntimeError, ValueError) as exc:
        raise SvcError(
            AUDIO_PATH_INVALID_CODE,
            f"非法 {field}: {raw}（解析失败）",
            status_code=400,
            details={"field": field},
        ) from exc
    if not resolved.is_relative_to(root_path):
        # 只回显用户输入与白名单根名，不展开服务端目录结构
        raise SvcError(
            AUDIO_PATH_INVALID_CODE,
            f"{field} 不在白名单目录内（仅允许 {root_path.name}/ 下的音频）: {raw}",
            status_code=400,
            details={"field": field, "allowed_root": str(root_path)},
        )
    if not resolved.is_file():
        raise SvcError(
            AUDIO_PATH_INVALID_CODE,
            f"{field} 文件不存在（白名单目录内）: {resolved.name}",
            status_code=400,
            details={"field": field},
        )
    return resolved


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
