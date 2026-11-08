"""So-VITS-SVC 引擎适配器：薄封装既有 ``SoVITSSVCInferer``。

行为/输出保持不变（spec D6/D8）：默认引擎、输出目录 ``data/svc-results``、
300s 子进程超时、输入/模型白名单全部沿用原实现。回退方式 = 摘掉注册表挂载。
"""
from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from typing import Any

from workstation.services.security_utils import _WS_ROOT
from workstation.services.sovits_svc_infer import SoVITSSVCInferer
from workstation.services.svc.base import (
    ENGINE_KINDS,
    SvcError,
    SvcReadiness,
    SvcRequest,
    SvcResult,
)
from workstation.services.svc.manifest import engine_settings, resolve_engine_dir, resolve_project_path

logger = logging.getLogger(__name__)

_SDK_VERSION = "1.0"
_INSTALL_HINT = (
    "将 so-vits-svc-4.1-Stable 引擎放入 engines/，或配置 "
    "svc.engines.sovits_svc.dir / sovits_svc.so_vits_svc_dir"
)


def _scan_models(models_dir: Path) -> list[dict[str, Any]]:
    """扫描模型目录（形状与 API /models 一致；T5 接入后统一走注册表）。"""
    models: list[dict[str, Any]] = []
    if models_dir.is_dir():
        for directory in models_dir.iterdir():
            if not directory.is_dir():
                continue
            g_files = sorted(directory.glob("G_*.pth"), key=lambda p: p.stat().st_mtime)
            d_files = sorted(directory.glob("D_*.pth"), key=lambda p: p.stat().st_mtime)
            if g_files or d_files:
                models.append(
                    {
                        "name": directory.name,
                        "path": str(directory),
                        "created": directory.stat().st_mtime,
                        "g_model": str(g_files[-1]) if g_files else None,
                        "d_model": str(d_files[-1]) if d_files else None,
                    }
                )
    models.sort(key=lambda item: item["created"], reverse=True)
    return models


def _looks_like_path(value: str) -> bool:
    """判断配置值是否为路径（裸命令名如 ``python`` 不走存在性校验）。"""
    return bool(value) and (Path(value).is_absolute() or "\\" in value or "/" in value)


class SoVitsSvcEngine:
    """默认引擎（trained）适配器。"""

    id = "sovits_svc"
    display_name = "So-VITS-SVC"
    kind = ENGINE_KINDS["sovits_svc"]

    def __init__(self, settings: Any | None = None):
        self._settings = settings

    def _settings_or_default(self) -> Any:
        """延迟取配置，避免测试注入时触发单例读取。"""
        if self._settings is not None:
            return self._settings
        from workstation.config import get_settings

        return get_settings()

    def _options(self) -> dict[str, Any]:
        return engine_settings(self.id, self._settings_or_default())

    def _engine_dir(self) -> Path:
        return resolve_engine_dir(self.id, self._settings_or_default())

    def _models_dir(self) -> Path:
        options = self._options()
        models_dir = (options.get("checkpoints") or "").strip()
        if models_dir:
            return resolve_project_path(models_dir)
        return _WS_ROOT / "data" / "models" / "sovits_svc"

    def _python_path(self) -> str:
        options = self._options()
        return (options.get("venv_python") or "").strip() or "python"

    async def probe(self) -> SvcReadiness:
        """就绪检测：引擎目录/解释器必须存在；模型目录缺失不致命（models_count=0）。"""
        reasons: list[str] = []
        engine_dir = self._engine_dir()
        if not engine_dir.is_dir():
            reasons.append(f"so-vits-svc 引擎目录不存在: {engine_dir}")

        python_path = self._python_path()
        if _looks_like_path(python_path) and not Path(python_path).exists():
            reasons.append(f"python 解释器不存在: {python_path}")

        models_count = len(_scan_models(self._models_dir()))
        return SvcReadiness(
            id=self.id,
            name=self.display_name,
            kind=self.kind,
            ready=not reasons,
            reasons=reasons,
            models_count=models_count,
            install_hint="" if not reasons else _INSTALL_HINT,
            sdk_version=_SDK_VERSION,
        )

    async def list_models(self) -> list[dict[str, Any]]:
        """列出 models_dir 下的模型（只读）。"""
        return _scan_models(self._models_dir())

    async def infer(self, request: SvcRequest) -> SvcResult:
        """执行推理；超时映射 504，其余失败映射 502。"""
        readiness = await self.probe()
        if not readiness.ready:
            raise SvcError(
                "SVC_ENGINE_NOT_READY",
                "So-VITS-SVC 引擎未就绪: " + "; ".join(readiness.reasons),
                details={"engine": self.id, "reasons": readiness.reasons},
            )

        settings = self._settings_or_default()
        if not request.model_path:
            raise SvcError(
                "SVC_INFER_FAILED",
                "So-VITS-SVC 推理必须提供 model_path",
                details={"engine": self.id},
            )

        engine_params = request.engine_params or {}
        checkpoints = (self._options().get("checkpoints") or "").strip()
        models_dir = (
            str(resolve_project_path(checkpoints))
            if checkpoints
            else settings.sovits_svc.models_dir
        )
        inferer = SoVITSSVCInferer(
            model_path=request.model_path,
            output_dir=settings.sovits_svc.infer_output_dir,
            models_dir=models_dir,
            so_vits_svc_dir=str(self._engine_dir()),
            python_path=self._python_path(),
            allowed_audio_root=request.allowed_audio_root,
        )

        try:
            output_path = await inferer.infer(
                audio_path=request.audio_path,
                speaker_id=request.speaker_id,
                transpose=request.transpose,
                model_path=request.model_path,
                cluster_model_path=engine_params.get("cluster_model_path"),
            )
        except asyncio.TimeoutError as exc:
            raise SvcError(
                "SVC_INFER_TIMEOUT",
                "So-VITS-SVC 推理超时（300s）",
                details={"engine": self.id},
            ) from exc
        except SvcError:
            raise
        except Exception as exc:  # noqa: BLE001 - 统一映射为领域错误
            logger.error("So-VITS-SVC inference failed: %s", exc)
            raise SvcError(
                "SVC_INFER_FAILED",
                f"So-VITS-SVC 推理失败: {exc}",
                details={"engine": self.id},
            ) from exc

        return SvcResult(
            status="success",
            output_filename=output_path.name,
            audio_url=f"/api/audio-files/svc-results/{output_path.name}",
            engine=self.id,
        )


def create_engine(settings: Any | None = None) -> SoVitsSvcEngine:
    """工厂函数（registry 统一入口）。"""
    return SoVitsSvcEngine(settings)
