"""引擎清单（``engines/<id>/engine.json``）读写与校验。

清单契约见 ``contracts/svc-engine-manifest.schema.json``（1.0.0）。

路径口径：清单内的相对路径一律锚定**项目根**解析（rules-0 §三 禁相对 CWD），
因此安装脚本写入形如 ``engines/seed-vc/.venv`` 的路径时，运行期可稳定解析。
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from workstation.config import get_settings

PROJECT_ROOT = Path(__file__).resolve().parents[3]

MANIFEST_FILENAME = "engine.json"
MANIFEST_SCHEMA_VERSION = "1.0"
MANIFEST_SDK_VERSION = "1.0"
SUPPORTED_SDK_VERSIONS: tuple[str, ...] = ("1.0",)

# 引擎 id → 安装目录名（与 tools/svc_engines 的目录约定一致）
ENGINE_DIR_NAMES: dict[str, str] = {
    "sovits_svc": "so-vits-svc",
    "seedvc": "seed-vc",
    "yingmusic": "yingmusic-svc",
}

_OPTION_DEFAULTS: dict[str, Any] = {
    "dir": "",
    "venv_python": "",
    "entry": "",
    "checkpoints": "",
    "device": "auto",
    "timeout_seconds": 300.0,
}


def resolve_project_path(value: str | os.PathLike[str]) -> Path:
    """相对路径锚定项目根；绝对路径原样返回。"""
    candidate = Path(value)
    if candidate.is_absolute():
        return candidate
    return PROJECT_ROOT / candidate


def engine_root_dir(settings: Any | None = None) -> Path:
    """返回引擎根目录（``svc.engine_root``，缺省项目根 ``engines/``）。"""
    settings = settings or get_settings()
    svc = getattr(settings, "svc", None)
    root = getattr(svc, "engine_root", "") if svc is not None else ""
    if not root:
        return PROJECT_ROOT / "engines"
    return resolve_project_path(root)


def engine_dir(engine_id: str, engine_root: str | os.PathLike[str] | None = None) -> Path:
    """返回指定引擎的安装目录（engine_root 缺省取配置）。"""
    root = resolve_project_path(engine_root) if engine_root is not None else engine_root_dir()
    return root / ENGINE_DIR_NAMES.get(engine_id, engine_id)


def manifest_path(
    engine_id: str,
    engine_root: str | os.PathLike[str] | None = None,
) -> Path:
    """返回 ``engines/<id>/engine.json`` 绝对路径。"""
    return engine_dir(engine_id, engine_root) / MANIFEST_FILENAME


def engine_settings(engine_id: str, settings: Any | None = None) -> dict[str, Any]:
    """返回引擎运行参数，``svc.engines.<id>`` 优先，``sovits_svc`` 回退旧段。"""
    settings = settings or get_settings()
    svc = getattr(settings, "svc", None)
    engines = getattr(svc, "engines", {}) or {}
    options = dict(_OPTION_DEFAULTS)
    options.update(engines.get(engine_id, {}) or {})

    if engine_id == "sovits_svc":
        legacy = getattr(settings, "sovits_svc", None)
        if legacy is not None:
            if not options.get("dir"):
                options["dir"] = getattr(legacy, "so_vits_svc_dir", "") or ""
            if not options.get("venv_python"):
                options["venv_python"] = getattr(legacy, "python_path", "") or "python"
            if not options.get("checkpoints"):
                options["checkpoints"] = getattr(legacy, "models_dir", "") or ""
    return options


def resolve_engine_dir(engine_id: str, settings: Any | None = None) -> Path:
    """解析引擎安装目录：优先 ``svc.engines.<id>.dir``，否则按 engine_root 约定。"""
    options = engine_settings(engine_id, settings)
    configured = (options.get("dir") or "").strip()
    if configured:
        return resolve_project_path(configured)
    return engine_dir(engine_id)


def resolve_manifest_path(value: str) -> Path:
    """解析清单中的路径（相对路径锚定项目根）。"""
    return resolve_project_path(value)


def validate_manifest(data: Any, engine_id: str | None = None) -> list[str]:
    """校验清单结构；返回未就绪原因列表（空列表表示结构合法）。"""
    reasons: list[str] = []
    if not isinstance(data, dict):
        return ["engine.json 必须是 JSON 对象"]

    for field_name in (
        "schema_version",
        "sdk_version",
        "engine_id",
        "kind",
        "repo",
        "runtime",
        "weights",
        "cli",
        "health",
        "installed_at",
    ):
        if field_name not in data:
            reasons.append(f"缺少字段: {field_name}")

    schema_version = data.get("schema_version")
    if schema_version is not None and schema_version != MANIFEST_SCHEMA_VERSION:
        reasons.append(
            f"schema_version 不受支持: {schema_version}（支持: {MANIFEST_SCHEMA_VERSION}）"
        )

    sdk_version = data.get("sdk_version")
    if sdk_version is not None and sdk_version not in SUPPORTED_SDK_VERSIONS:
        reasons.append(
            f"sdk_version 不受支持: {sdk_version}（支持: {', '.join(SUPPORTED_SDK_VERSIONS)}）"
        )

    declared_id = data.get("engine_id")
    if declared_id is not None and engine_id is not None and declared_id != engine_id:
        reasons.append(f"engine_id 不匹配: 清单为 {declared_id}，期望 {engine_id}")

    kind = data.get("kind")
    if kind is not None and kind not in ("trained", "zero_shot"):
        reasons.append(f"kind 取值非法: {kind}（支持: trained / zero_shot）")

    repo = data.get("repo")
    if repo is not None:
        if not isinstance(repo, dict):
            reasons.append("repo 必须是对象")
        else:
            for key in ("url", "commit"):
                if not isinstance(repo.get(key), str) or not repo.get(key).strip():
                    reasons.append(f"repo.{key} 不能为空")

    runtime = data.get("runtime")
    if runtime is not None:
        if not isinstance(runtime, dict):
            reasons.append("runtime 必须是对象")
        else:
            for key in ("venv", "entry"):
                if not isinstance(runtime.get(key), str) or not runtime.get(key).strip():
                    reasons.append(f"runtime.{key} 不能为空")

    weights = data.get("weights")
    if weights is not None:
        if not isinstance(weights, list):
            reasons.append("weights 必须是数组")
        else:
            for index, item in enumerate(weights):
                if not isinstance(item, dict):
                    reasons.append(f"weights[{index}] 必须是对象")
                    continue
                for key in ("id", "revision", "sha256", "path"):
                    if key not in item:
                        reasons.append(f"weights[{index}] 缺少字段: {key}")

    cli = data.get("cli")
    if cli is not None:
        if not isinstance(cli, dict):
            reasons.append("cli 必须是对象")
        elif not isinstance(cli.get("args_template"), list) or not cli.get("args_template"):
            reasons.append("cli.args_template 必须是非空数组")

    health = data.get("health")
    if health is not None:
        if not isinstance(health, dict):
            reasons.append("health 必须是对象")
        else:
            if not isinstance(health.get("probe"), list):
                reasons.append("health.probe 必须是数组")
            timeout_s = health.get("timeout_s")
            if not isinstance(timeout_s, (int, float)) or float(timeout_s) <= 0:
                reasons.append("health.timeout_s 必须是正数")

    installed_at = data.get("installed_at")
    if installed_at is not None and not isinstance(installed_at, str):
        reasons.append("installed_at 必须是字符串")

    return reasons


def _missing_runtime_files(data: dict[str, Any]) -> list[str]:
    """检查清单声明的 venv/入口/权重文件是否存在。"""
    reasons: list[str] = []
    runtime = data.get("runtime") or {}
    venv = runtime.get("venv")
    if isinstance(venv, str) and venv.strip():
        path = resolve_manifest_path(venv)
        if not path.exists():
            reasons.append(f"venv 不存在: {path}")
    entry = runtime.get("entry")
    if isinstance(entry, str) and entry.strip():
        path = resolve_manifest_path(entry)
        if not path.exists():
            reasons.append(f"推理入口不存在: {path}")

    for item in data.get("weights") or []:
        if not isinstance(item, dict):
            continue
        weight_path = item.get("path")
        if isinstance(weight_path, str) and weight_path.strip():
            path = resolve_manifest_path(weight_path)
            if not path.exists():
                reasons.append(f"权重缺失: {path}")
    return reasons


def read_manifest(
    engine_id: str,
    engine_root: str | os.PathLike[str] | None = None,
) -> dict[str, Any] | None:
    """读取清单；文件缺失或非法 JSON 时返回 None。"""
    path = manifest_path(engine_id, engine_root)
    try:
        with open(path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def manifest_reasons(
    engine_id: str,
    engine_root: str | os.PathLike[str] | None = None,
) -> tuple[dict[str, Any] | None, list[str]]:
    """返回 ``(清单数据, 未就绪原因)``；数据缺失时为 ``(None, [原因])``。"""
    path = manifest_path(engine_id, engine_root)
    if not path.is_file():
        return None, [f"未找到引擎清单: {path}"]
    try:
        with open(path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError) as exc:
        return None, [f"引擎清单读取失败: {path}: {exc}"]
    if not isinstance(data, dict):
        return None, [f"引擎清单必须是 JSON 对象: {path}"]

    reasons = validate_manifest(data, engine_id)
    if reasons:
        return data, reasons
    return data, _missing_runtime_files(data)


def write_manifest(
    engine_id: str,
    data: dict[str, Any],
    engine_root: str | os.PathLike[str] | None = None,
) -> Path:
    """校验并原子写入 ``engines/<id>/engine.json``；结构非法时抛 ValueError。"""
    reasons = validate_manifest(data, engine_id)
    if reasons:
        raise ValueError("engine.json 校验失败: " + "; ".join(reasons))

    path = manifest_path(engine_id, engine_root)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(".json.tmp")
    with open(tmp_path, "w", encoding="utf-8") as fp:
        json.dump(data, fp, ensure_ascii=False, indent=2)
        fp.write("\n")
    os.replace(tmp_path, path)
    return path
