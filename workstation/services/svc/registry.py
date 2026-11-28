"""SVC 引擎注册表：解析、就绪聚合（60s 缓存）与懒加载。

- ``sovits_svc`` 为内置默认引擎（``svc/sovits.py``）。
- ``seedvc`` / ``yingmusic`` 适配器由后续任务（T2/T3）落地；此刻懒导入失败时
  返回「未安装」占位引擎，``probe()`` 给出可读 ``reasons`` 而非抛 ImportError。
- 未知 id → ``SvcError("SVC_ENGINE_UNKNOWN")``（400）。
"""
from __future__ import annotations

import importlib
import logging
import time
from collections import deque
from datetime import datetime
from typing import Any

from workstation.config import get_settings
from workstation.services.svc.base import (
    DEFAULT_ENGINE,
    ENGINE_IDS,
    ENGINE_KINDS,
    SvcEngine,
    SvcError,
    SvcReadiness,
    SvcRequest,
    SvcResult,
)
from workstation.services.svc.manifest import engine_root_dir, manifest_reasons

logger = logging.getLogger(__name__)

_READINESS_TTL_SECONDS = 60.0
_readiness_cache: dict[str, tuple[float, SvcReadiness]] = {}

# 进程内推理诊断环形缓冲（供 GET /api/svc/diagnostics 与 T8 诊断页消费）
DIAGNOSTICS_CAPACITY = 20
_diagnostics: deque[dict[str, Any]] = deque(maxlen=DIAGNOSTICS_CAPACITY)

_ENGINE_META: dict[str, dict[str, str]] = {
    "sovits_svc": {"name": "So-VITS-SVC", "kind": ENGINE_KINDS["sovits_svc"]},
    "seedvc": {"name": "Seed-VC", "kind": ENGINE_KINDS["seedvc"]},
    "yingmusic": {"name": "YingMusic-SVC", "kind": ENGINE_KINDS["yingmusic"]},
}

# 引擎级预检缓存失效钩子（engine_id → 适配器模块内的模块级函数名）。
# 目前仅 yingmusic 的 ``--help`` 预检结果缓存 60s；安装成功后必须同步失效。
_PRECHECK_INVALIDATOR_HOOKS: dict[str, str] = {"yingmusic": "invalidate_precheck"}


def _now() -> float:
    """时钟注入点（测试可 monkeypatch 以验证 60s 缓存）。"""
    return time.monotonic()


class _UnavailableEngine:
    """未安装引擎占位：满足 SvcEngine 协议，但 ``ready`` 恒为 False。"""

    def __init__(
        self,
        engine_id: str,
        settings: Any | None = None,
        extra_reason: str | None = None,
    ):
        meta = _ENGINE_META[engine_id]
        self.id = engine_id
        self.display_name = meta["name"]
        self.kind = meta["kind"]
        self._settings = settings
        self._extra_reason = extra_reason

    def _settings_or_default(self) -> Any:
        return self._settings if self._settings is not None else get_settings()

    async def probe(self) -> SvcReadiness:
        data, reasons = manifest_reasons(
            self.id,
            engine_root_dir(self._settings_or_default()),
        )
        if self._extra_reason:
            reasons.append(self._extra_reason)
        else:
            reasons.append(f"{self.display_name} 适配器尚未接入（等待后续任务）")
        sdk_version = ""
        if isinstance(data, dict):
            sdk_version = str(data.get("sdk_version") or "")
        return SvcReadiness(
            id=self.id,
            name=self.display_name,
            kind=self.kind,
            ready=False,
            reasons=reasons,
            models_count=0,
            install_hint=f"python tools/install_svc_engine.py --engine {self.id}",
            sdk_version=sdk_version,
        )

    async def list_models(self) -> list[dict[str, Any]]:
        return []

    async def infer(self, request: Any) -> Any:
        raise SvcError(
            "SVC_ENGINE_NOT_READY",
            f"{self.display_name} 引擎未就绪：安装后重试",
            details={"engine": self.id},
        )


def _default_engine_id(settings: Any) -> str:
    svc = getattr(settings, "svc", None)
    value = getattr(svc, "default_engine", "") if svc is not None else ""
    return (value or DEFAULT_ENGINE).strip()


def _build_engine(engine_id: str, settings: Any) -> SvcEngine:
    """按 id 构造引擎实例；缺失适配器时返回占位实例。"""
    if engine_id == "sovits_svc":
        from workstation.services.svc.sovits import create_engine

        return create_engine(settings)

    try:
        module = importlib.import_module(f"{__package__}.{engine_id}")
    except ImportError:
        return _UnavailableEngine(engine_id, settings)
    except Exception as exc:  # noqa: BLE001 - 依赖缺失等导入异常降级为未就绪
        logger.error("SVC engine %s import failed: %s", engine_id, exc)
        return _UnavailableEngine(engine_id, settings, extra_reason=f"适配器导入失败: {exc}")

    factory = getattr(module, "create_engine", None)
    if not callable(factory):
        return _UnavailableEngine(engine_id, settings, extra_reason="适配器缺少 create_engine()")

    try:
        try:
            return factory(settings)
        except TypeError:
            # 仅接受零参的历史适配器：显式回退，避免签名差异直接降级为未就绪
            return factory()
    except Exception as exc:  # noqa: BLE001 - 构造失败同样降级为未就绪
        logger.error("SVC engine %s construction failed: %s", engine_id, exc)
        return _UnavailableEngine(engine_id, settings, extra_reason=f"适配器初始化失败: {exc}")


def resolve_engine(engine_id: str | None = None, *, settings: Any | None = None) -> SvcEngine:
    """按 id 解析引擎；id 缺省取配置默认引擎，未知 id 抛 400。"""
    settings = settings if settings is not None else get_settings()
    resolved_id = (engine_id or "").strip() or _default_engine_id(settings)
    if resolved_id not in ENGINE_IDS:
        raise SvcError(
            "SVC_ENGINE_UNKNOWN",
            f"未知 SVC 引擎: {resolved_id}；可用引擎: {', '.join(ENGINE_IDS)}",
            details={"engine": resolved_id, "available": list(ENGINE_IDS)},
        )
    return _build_engine(resolved_id, settings)


async def get_readiness(engine_id: str, *, settings: Any | None = None) -> SvcReadiness:
    """返回单个引擎就绪态（60s 缓存）。"""
    cached = _readiness_cache.get(engine_id)
    now = _now()
    if cached is not None and now - cached[0] < _READINESS_TTL_SECONDS:
        return cached[1]

    engine = resolve_engine(engine_id, settings=settings)
    readiness = await engine.probe()
    _readiness_cache[engine_id] = (now, readiness)
    return readiness


async def list_engines(*, settings: Any | None = None) -> list[SvcReadiness]:
    """按固定顺序返回三引擎就绪态（sovits_svc / seedvc / yingmusic）。"""
    return [await get_readiness(engine_id, settings=settings) for engine_id in ENGINE_IDS]


async def get_engine_models(
    engine_id: str,
    *,
    settings: Any | None = None,
) -> list[dict[str, Any]]:
    """返回指定引擎的模型/权重列表；未知 id 抛 400。"""
    engine = resolve_engine(engine_id, settings=settings)
    return await engine.list_models()


def invalidate_readiness(engine_id: str | None = None) -> None:
    """清空就绪缓存；安装/卸载引擎后必须调用。

    除注册表级 60s 就绪缓存外，同时失效引擎适配器**自身**的预检缓存
    （如 ``yingmusic._precheck_cache`` 的 60s TTL）。否则安装成功后最长 60s
    内仍会报"未就绪"（假未就绪）。``engine_id=None`` 表示全部清理。
    """
    if engine_id is None:
        _readiness_cache.clear()
    else:
        _readiness_cache.pop(engine_id, None)
    _invalidate_engine_precheck(engine_id)


def _invalidate_engine_precheck(engine_id: str | None) -> None:
    """按引擎惰性调用适配器的模块级预检失效钩子。

    ``base.py`` 的引擎协议没有该抽象（且不宜为测试便利扩张协议），故以
    ``engine_id → 钩子函数名`` 映射 + 惰性 import 实现：钩子缺失、模块导入
    失败或钩子抛错都只告警，不影响就绪缓存已清空的事实。
    """
    targets = (
        list(_PRECHECK_INVALIDATOR_HOOKS)
        if engine_id is None
        else [engine_id] if engine_id in _PRECHECK_INVALIDATOR_HOOKS else []
    )
    for target in targets:
        hook_name = _PRECHECK_INVALIDATOR_HOOKS[target]
        try:
            module = importlib.import_module(f"{__package__}.{target}")
        except Exception as exc:  # noqa: BLE001 - 适配器未安装/依赖缺失时无缓存可清
            logger.warning("SVC 预检缓存失效跳过: engine=%s error=%s", target, exc)
            continue
        hook = getattr(module, hook_name, None)
        if not callable(hook):
            logger.debug("SVC 适配器缺少预检失效钩子: engine=%s hook=%s", target, hook_name)
            continue
        try:
            hook()
        except Exception as exc:  # noqa: BLE001 - 钩子失败不改变安装成功语义
            logger.warning(
                "SVC 预检缓存失效失败: engine=%s hook=%s error=%s", target, hook_name, exc
            )


def default_engine_id(settings: Any | None = None) -> str:
    """返回配置的默认引擎 id（缺省 ``sovits_svc``）。"""
    return _default_engine_id(settings if settings is not None else get_settings())


def _record_diagnostic(
    engine_id: str,
    *,
    status: str,
    elapsed_ms: float,
    returncode: int | None,
    error_code: str,
    output_filename: str,
) -> None:
    """写入推理诊断环形缓冲（固定容量 20，满后自动淘汰最旧项）。"""
    _diagnostics.append(
        {
            "engine": engine_id,
            "status": status,
            "elapsed_ms": round(float(elapsed_ms), 1),
            "returncode": returncode,
            "error_code": error_code,
            "output_filename": output_filename,
            "finished_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        }
    )


def recent_inferences() -> list[dict[str, Any]]:
    """返回最近推理诊断（按发生顺序，最多 20 条）。"""
    return list(_diagnostics)


def clear_diagnostics() -> None:
    """清空诊断环（测试/诊断页重置用）。"""
    _diagnostics.clear()


async def infer(request: SvcRequest, *, settings: Any | None = None) -> SvcResult:
    """统一推理入口：解析引擎 → 执行 → 记录诊断。

    诊断条目仅落在进程内环形缓冲，不写盘；失败时按 ``SvcError`` 透传错误码，
    未预期异常统一收敛为 ``SVC_INFER_FAILED``（502）。
    """
    engine = resolve_engine(request.engine, settings=settings)
    request.engine = engine.id
    started = _now()
    try:
        result = await engine.infer(request)
    except SvcError as exc:
        _record_diagnostic(
            engine.id,
            status="failed",
            elapsed_ms=(_now() - started) * 1000.0,
            returncode=exc.details.get("returncode"),
            error_code=exc.code,
            output_filename="",
        )
        raise
    except Exception as exc:  # noqa: BLE001 - 未预期异常统一收敛
        _record_diagnostic(
            engine.id,
            status="failed",
            elapsed_ms=(_now() - started) * 1000.0,
            returncode=None,
            error_code="SVC_INFER_FAILED",
            output_filename="",
        )
        logger.error("SVC 推理未预期失败: engine=%s error=%s", engine.id, exc)
        raise SvcError(
            "SVC_INFER_FAILED",
            f"{engine.id} 推理失败: {exc}",
            details={"engine": engine.id},
        ) from exc

    _record_diagnostic(
        engine.id,
        status="success",
        elapsed_ms=(_now() - started) * 1000.0,
        returncode=0,
        error_code="",
        output_filename=result.output_filename,
    )
    return result
