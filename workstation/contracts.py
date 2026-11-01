"""契约路径单点解析（迁移后自包含）。

所有冻结契约位于项目根 `contracts/`，禁止各模块自行推导 CX-O 仓层级。
"""
from __future__ import annotations

import json
import os
from typing import Any

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONTRACTS_DIR = os.path.join(PROJECT_ROOT, "contracts")


def contract_path(filename: str) -> str:
    """返回项目内契约文件的绝对路径。"""
    return os.path.join(CONTRACTS_DIR, filename)


def load_contract_json(filename: str) -> Any:
    """读取并解析项目内 JSON 契约。"""
    with open(contract_path(filename), "r", encoding="utf-8") as fp:
        return json.load(fp)
