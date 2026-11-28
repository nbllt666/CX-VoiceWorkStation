"""pytest 全局夹具与测试环境隔离。

仓库根的 `config.json` 是开发机的真实用户配置（例如把 data/engines/voice_refs
指向 `%APPDATA%`）。它参与 `workstation.config.load_settings()` 的三层合并，会让
「默认路径落在项目根」这类用例在开发机上必然失败（审查报告 2026-11-28 P1 #53）。

这里在测试会话最早期（conftest 先于测试模块导入）通过 `CXO_VWS_USER_CONFIG=""`
跳过用户配置，使测试只依赖 `config.default.json` + 环境变量，结果与开发机状态无关。
需要自定义配置的用例仍可用 monkeypatch 显式覆盖字段。
"""
from __future__ import annotations

import os

os.environ.setdefault("CXO_VWS_USER_CONFIG", "")
os.environ.pop("CXO_VWS_CORS_ORIGINS", None)
