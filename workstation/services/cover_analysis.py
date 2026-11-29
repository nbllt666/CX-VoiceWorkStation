"""翻唱音域分析的可复用边界（协议层 / API 层共用的唯一实现）。

从 `workstation/api/cover.py` 下沉而来（13#5 / O-9）：`protocols/tool_registry.py`
此前在运行期 `from workstation.api import cover` 反向依赖 API 层，导致协议层与
HTTP 层耦合。本模块只依赖 `config` 与 `services/*`，供两侧共同导入。

包含：
- `separation_ready()` / `separation_unavailable_detail()`：分离引擎就绪与指引
- `validate_input_path()`：`audio_path` 白名单校验（`data/input`，越界抛 `UploadPathError`）
- `build_transpose_advice()`：对照目标画像填充推荐转调（原地修改 dict）
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from workstation.config import get_settings
from workstation.services.security_utils import UploadPathError, resolve_input_audio_path
from workstation.services.voice_profile_store import get_profile

# 推荐转调钳制范围（±12 半音，spec 冻结）
TRANSPOSE_CLAMP = 12


def separation_ready() -> bool:
    """分离引擎就绪判定：`enabled=true` 且两引擎目录均存在。"""
    settings = get_settings()
    separation = settings.separation
    if not separation.enabled:
        return False
    return (
        Path(separation.demucs_engine_dir).exists()
        and Path(separation.audiosep_engine_dir).exists()
    )


def separation_unavailable_detail() -> str:
    """引擎未就绪时的统一错误提示（含 setup 指引）。"""
    settings = get_settings()
    if not settings.separation.enabled:
        return "分离引擎未启用（separation.enabled=false），如需使用请在配置中开启"
    return (
        "分离引擎未就绪（engines/demucs 或 engines/AudioSep 缺失）。"
        "请执行 python tools/setup_separation.py --clone 克隆引擎，"
        "并按 DEPLOY-SEPARATION.md 安装依赖与权重"
    )


def validate_input_path(audio_path: str) -> Path:
    """`audio_path` 必须 resolve 后位于 `data/input` 内；越界抛 `UploadPathError`。

    HTTP 层（`api/cover.py`）自行把该异常映射为 400；协议层映射为
    `COVER_AUDIO_INVALID`。两侧共用同一份白名单实现。
    """
    return resolve_input_audio_path(audio_path, get_settings().audio_upload.input_dir)


async def build_transpose_advice(body: dict, profile: Any, model_name: str) -> None:
    """对照目标模型画像填充推荐转调（原地修改 body）。

    目标画像不可算 → 附 `profile_unavailable`（HTTP 200，spec 明确不报错）；
    可算 → `recommended_transpose`（clamp ±12）+ 源跨度超目标时的 `range_warning`。
    画像计算含训练集扫描 / MD5（慢操作）→ 线程池执行，避免阻塞事件循环。
    """
    body["model_name"] = model_name
    target = await asyncio.to_thread(get_profile, model_name)
    if target is None:
        body["profile_unavailable"] = "模型训练数据不可得，无法推荐 transpose"
        return
    delta = profile.f0_median_midi - float(target["f0_median_midi"])
    recommended = int(min(max(round(delta), -TRANSPOSE_CLAMP), TRANSPOSE_CLAMP))
    body["target_profile"] = target
    body["recommended_transpose"] = recommended
    source_span = float(profile.range_span_semitones)
    target_span = float(target["range_span_semitones"])
    if source_span > target_span:
        body["range_warning"] = (
            f"源音频音域跨度 {source_span:.1f} 半音，超过目标模型音域跨度 "
            f"{target_span:.1f} 半音，翻唱后音区覆盖可能不足"
        )
