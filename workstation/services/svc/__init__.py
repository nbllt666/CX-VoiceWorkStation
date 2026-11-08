"""SVC 引擎抽象包（薄封装子进程 + manifest 就绪检测）。

对外仅暴露注册表与 DTO；除 ``sovits.py`` 内部外，其他模块不得直接实例化具体引擎。
"""
from __future__ import annotations

from workstation.services.svc.base import (
    DEFAULT_ENGINE,
    ENGINE_IDS,
    ENGINE_KINDS,
    ERROR_STATUS_CODES,
    SvcEngine,
    SvcError,
    SvcReadiness,
    SvcRequest,
    SvcResult,
    status_code_for,
)
from workstation.services.svc.registry import (
    DIAGNOSTICS_CAPACITY,
    clear_diagnostics,
    default_engine_id,
    get_engine_models,
    get_readiness,
    infer,
    invalidate_readiness,
    list_engines,
    recent_inferences,
    resolve_engine,
)

__all__ = [
    "DEFAULT_ENGINE",
    "DIAGNOSTICS_CAPACITY",
    "ENGINE_IDS",
    "ENGINE_KINDS",
    "ERROR_STATUS_CODES",
    "SvcEngine",
    "SvcError",
    "SvcReadiness",
    "SvcRequest",
    "SvcResult",
    "clear_diagnostics",
    "default_engine_id",
    "get_engine_models",
    "get_readiness",
    "infer",
    "invalidate_readiness",
    "list_engines",
    "recent_inferences",
    "resolve_engine",
    "status_code_for",
]
