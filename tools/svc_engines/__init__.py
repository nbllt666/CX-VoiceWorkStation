"""SVC 引擎安装插件包。

插件按现有机制注册：各模块暴露模块级 ``PLUGIN``，由 :func:`base.get_plugin`
动态导入发现；本文件仅做统一导出，不改变安装器核心行为。
"""
from __future__ import annotations

from .base import (
    ENGINE_CATALOG,
    EnginePlugin,
    PendingEnginePlugin,
    WeightSpec,
    get_plugin,
)
from .seedvc import PLUGIN as SEEDVC_PLUGIN
from .seedvc import SeedVCPlugin

__all__ = [
    "ENGINE_CATALOG",
    "EnginePlugin",
    "PendingEnginePlugin",
    "SEEDVC_PLUGIN",
    "SeedVCPlugin",
    "WeightSpec",
    "get_plugin",
]
