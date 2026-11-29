"""
协议契约测试（T2：新增 3 契约 + 18 工具集合；T1：契约升级 1.1.0）

覆盖：
- contracts/voicews_protocols.pyi：@version 1.1.0；已实现函数签名与存根声明一致；
  新增 SVC/音色库声明存在且旧声明保持不变
- 工具集合 = 18（core 6 + 扩展 12）；prompts = 3；resources = 3
- contracts/workstation-config.schema.json：合法（draft-07）+ 覆盖 config.default.json
  全段蛇形键 + 每个字段 default 与 config.default.json 实际值一致
- contracts/audio-project.schema.json：合法 sample 通过；未知字段被 additionalProperties=false 拒绝
"""
from __future__ import annotations

import ast
import inspect
import json
import os
import sys
from pathlib import Path

import pytest
from jsonschema import Draft7Validator

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.protocols import tool_registry  # noqa: E402

_CONTRACTS_DIR = Path(_PROJECT_DIR) / "contracts"
_CONFIG_PATH = Path(_PROJECT_DIR) / "config.default.json"
_MISSING = object()


def _load_json(name: str) -> dict:
    return json.loads((_CONTRACTS_DIR / name).read_text(encoding="utf-8"))


def _load_default_config() -> dict:
    return json.loads(_CONFIG_PATH.read_text(encoding="utf-8"))


def _stub_default(node: ast.expr):
    """将存根中的默认值节点还原为 Python 值（仅支持 None / 字面量）。"""
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.Name) and node.id == "None":
        return None
    raise AssertionError(f"存根默认值不支持的表达式: {ast.dump(node)}")


def _declared_params(node: ast.FunctionDef | ast.AsyncFunctionDef) -> list[tuple[str, object]]:
    """提取存根函数声明的 (参数名, 默认值) 序列（位置 + 关键字）。"""
    args = node.args
    positional = args.posonlyargs + args.args
    defaults = args.defaults
    offset = len(positional) - len(defaults)
    result: list[tuple[str, object]] = []
    for index, arg in enumerate(positional):
        default = _MISSING if index < offset else _stub_default(defaults[index - offset])
        result.append((arg.arg, default))
    for arg, default_node in zip(args.kwonlyargs, args.kw_defaults):
        result.append((arg.arg, _MISSING if default_node is None else _stub_default(default_node)))
    return result


def _actual_params(func) -> list[tuple[str, object]]:
    """提取实现函数的 (参数名, 默认值) 序列。"""
    return [
        (param.name, _MISSING if param.default is inspect.Parameter.empty else param.default)
        for param in inspect.signature(func).parameters.values()
    ]


# ---------------------------------------------------------------------------
# pyi 契约与实现签名
# ---------------------------------------------------------------------------


_IMPLEMENTED_FUNCTIONS = [
    "get_tool_definitions",
    "get_skill_definitions",
    "get_prompt_definitions",
    "get_resource_definitions",
    "call_tool",
    # 1.1.0 新增声明（T5 薄委托实现）
    "list_svc_engines",
    "svc_infer",
    "list_voice_refs",
    "create_voice_ref",
]

_DECLARED_ENTRY_POINTS = ["cxfc_list_tools", "cxfc_list_skills", "cxfc_call", "handle_mcp_request"]

# 1.1.0 新增声明：签名形状固定（T5 已接实现，见 _IMPLEMENTED_FUNCTIONS）
_DECLARED_SVC_FUNCTIONS = [
    "list_svc_engines",
    "svc_infer",
    "list_voice_refs",
    "create_voice_ref",
]


def test_pyi_version_and_declarations():
    """pyi 版本 1.1.0，且声明了注册表函数 + HTTP/MCP 入口 + SVC/音色库入口。"""
    text = (_CONTRACTS_DIR / "voicews_protocols.pyi").read_text(encoding="utf-8")
    assert "@version 1.1.0" in text
    tree = ast.parse(text)
    declarations = {
        node.name: node
        for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
    }
    for name in _IMPLEMENTED_FUNCTIONS:
        assert name in declarations, f"pyi 缺少注册表函数声明: {name}"
    for name in _DECLARED_ENTRY_POINTS:
        assert name in declarations, f"pyi 缺少入口声明: {name}"
    for name in _DECLARED_SVC_FUNCTIONS:
        assert name in declarations, f"pyi 缺少 1.1.0 新增声明: {name}"


def test_pyi_new_svc_signatures_declared():
    """1.1.0 新增声明参数形状固定（均为同步函数，dict payload 入参）。"""
    tree = ast.parse((_CONTRACTS_DIR / "voicews_protocols.pyi").read_text(encoding="utf-8"))
    declarations = {
        node.name: node
        for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
    }
    assert declarations["list_svc_engines"].args.args == []
    assert [arg.arg for arg in declarations["svc_infer"].args.args] == ["request"]
    assert [arg.arg for arg in declarations["list_voice_refs"].args.args] == []
    assert [arg.arg for arg in declarations["create_voice_ref"].args.args] == ["payload"]


@pytest.mark.parametrize("name", _IMPLEMENTED_FUNCTIONS)
def test_pyi_signature_matches_implementation(name: str):
    """存根声明的参数名/默认值/同步异步性必须与 tool_registry 实现一致。"""
    tree = ast.parse((_CONTRACTS_DIR / "voicews_protocols.pyi").read_text(encoding="utf-8"))
    declarations = {
        node.name: node
        for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
    }
    node = declarations[name]
    func = getattr(tool_registry, name)
    assert inspect.iscoroutinefunction(func) == isinstance(node, ast.AsyncFunctionDef)
    assert _actual_params(func) == _declared_params(node), f"{name} 签名与存根不一致"


def test_tool_set_is_18():
    """工具集合 = 18，处理器登记齐全；prompts = 3；resources = 3。"""
    tools = tool_registry.get_tool_definitions("full")
    assert len(tools) == 18
    assert len({t["name"] for t in tools}) == 18
    assert len(tool_registry.get_tool_definitions("core")) == 6
    assert len(tool_registry.get_prompt_definitions()) == 3
    assert len(tool_registry.get_resource_definitions()) == 3
    assert set(tool_registry._TOOL_HANDLERS) == {t["name"] for t in tools}  # noqa: SLF001


# ---------------------------------------------------------------------------
# workstation-config.schema.json ↔ config.default.json
# ---------------------------------------------------------------------------


def test_config_schema_is_valid_draft7_and_accepts_defaults():
    """配置契约本身合法（1.2.1），且能校验通过 config.default.json。"""
    schema = _load_json("workstation-config.schema.json")
    Draft7Validator.check_schema(schema)
    assert "draft-07" in schema["$schema"]
    assert schema["x-version"] == "1.2.1"
    assert "@version 1.2.1" in schema["$comment"]
    config = _load_default_config()
    errors = sorted(Draft7Validator(schema).iter_errors(config), key=lambda e: list(e.path))
    assert errors == [], [f"{list(e.path)}: {e.message}" for e in errors]


def test_config_schema_covers_all_sections_with_defaults():
    """契约覆盖 config.default.json 全段/全键，且每个字段 default 与实际值一致。"""
    schema = _load_json("workstation-config.schema.json")
    config = _load_default_config()
    sections = schema["properties"]
    assert set(sections) == set(config), "配置契约段集合与 config.default.json 不一致"
    assert set(schema["required"]) == set(config)
    for section, values in config.items():
        properties = sections[section]["properties"]
        assert set(properties) == set(values), f"配置段 {section} 键集合不一致"
        assert set(sections[section]["required"]) == set(values)
        for key, value in values.items():
            field = properties[key]
            assert "default" in field, f"{section}.{key} 缺 default"
            assert field["default"] == value, f"{section}.{key} default 与 config.default.json 不一致"


# ---------------------------------------------------------------------------
# audio-project.schema.json
# ---------------------------------------------------------------------------

_SAMPLE_PROJECT = {
    "id": "proj-1",
    "title": "音频工程",
    "sample_rate": 44100,
    "created_at": "2026-01-01T00:00:00+00:00",
    "updated_at": "2026-01-01T00:00:00+00:00",
    "tracks": [
        {
            "id": "trk-1",
            "name": "人声",
            "type": "audio",
            "muted": False,
            "solo": False,
            "gain": 1.0,
            "clips": [
                {
                    "id": "clip-1",
                    "asset_id": "asset-1",
                    "start": 0.0,
                    "trim_in": 0.0,
                    "trim_out": 2.0,
                    "gain": 1.0,
                    "fade_in": 0.0,
                    "fade_out": 0.0,
                }
            ],
        }
    ],
    "assets": [
        {
            "id": "asset-1",
            "filename": "voice.wav",
            "path": "assets/voice.wav",
            "duration": 2.0,
            "sample_rate": 44100,
            "channels": 1,
        }
    ],
}


def test_audio_project_schema_accepts_sample():
    """合法工程对象通过校验；版本标注为 1.1.0（#63 新增 revision）。"""
    schema = _load_json("audio-project.schema.json")
    Draft7Validator.check_schema(schema)
    assert schema["x-version"] == "1.1.0"
    assert "revision" not in schema["required"], "revision 必须是可选项（兼容 1.0.0 旧工程文件）"
    errors = sorted(Draft7Validator(schema).iter_errors(_SAMPLE_PROJECT), key=lambda e: list(e.path))
    assert errors == [], [f"{list(e.path)}: {e.message}" for e in errors]


def test_audio_project_schema_accepts_revision_and_rejects_zero():
    """revision 为 integer ≥1；缺省合法，0 非法。"""
    schema = _load_json("audio-project.schema.json")
    validator = Draft7Validator(schema)
    with_revision = json.loads(json.dumps(_SAMPLE_PROJECT))
    with_revision["revision"] = 7
    assert list(validator.iter_errors(with_revision)) == []
    invalid = json.loads(json.dumps(_SAMPLE_PROJECT))
    invalid["revision"] = 0
    assert list(validator.iter_errors(invalid))


def test_audio_project_schema_rejects_unknown_fields():
    """additionalProperties=false：track 上的未知字段被拒绝。"""
    schema = _load_json("audio-project.schema.json")
    invalid = json.loads(json.dumps(_SAMPLE_PROJECT))
    invalid["tracks"][0]["unknown"] = "x"
    errors = list(Draft7Validator(schema).iter_errors(invalid))
    assert any("unknown" in message for error in errors for message in [error.message])


def test_audio_project_schema_required_fields():
    """project/track/clip/asset 必填字段缺失时校验失败。"""
    schema = _load_json("audio-project.schema.json")
    validator = Draft7Validator(schema)

    missing_project = json.loads(json.dumps(_SAMPLE_PROJECT))
    del missing_project["assets"]
    assert list(validator.iter_errors(missing_project))

    missing_clip = json.loads(json.dumps(_SAMPLE_PROJECT))
    del missing_clip["tracks"][0]["clips"][0]["fade_out"]
    assert list(validator.iter_errors(missing_clip))

    missing_asset = json.loads(json.dumps(_SAMPLE_PROJECT))
    del missing_asset["assets"][0]["channels"]
    assert list(validator.iter_errors(missing_asset))


# ---------------------------------------------------------------------------
# voice-ref.schema.json（1.0.0）
# ---------------------------------------------------------------------------

_SAMPLE_VOICE_REF = {
    "id": "vr-20261107-abcd",
    "name": "测试音色",
    "created_at": "2026-11-07T00:00:00+00:00",
    "source": {"kind": "upload", "filename": "ref.wav"},
    "audio": {
        "path": "vr-20261107-abcd/ref.wav",
        "preview_path": "vr-20261107-abcd/preview.wav",
        "duration_seconds": 12.0,
        "sample_rate": 44100,
        "channels": 1,
        "bit_depth": 16,
    },
    "pitch": {
        "median_hz": 220.0,
        "p10_hz": 165.0,
        "p90_hz": 330.0,
        "voiced_ratio": 0.72,
    },
    "quality": {"score": 88.5, "issues": []},
    "tags": ["女声"],
    "rating": 4,
    "compatible_engines": ["sovits_svc", "seedvc"],
    "schema_version": "1.0.0",
}


def test_voice_ref_schema_accepts_sample_and_rejects_unknown_field():
    schema = _load_json("voice-ref.schema.json")
    Draft7Validator.check_schema(schema)
    assert schema["x-version"] == "1.0.0"
    validator = Draft7Validator(schema)

    errors = sorted(validator.iter_errors(_SAMPLE_VOICE_REF), key=lambda e: list(e.path))
    assert errors == [], [f"{list(e.path)}: {e.message}" for e in errors]

    invalid = json.loads(json.dumps(_SAMPLE_VOICE_REF))
    invalid["unknown"] = "x"
    assert list(validator.iter_errors(invalid))


def test_voice_ref_schema_required_fields_and_enum():
    schema = _load_json("voice-ref.schema.json")
    validator = Draft7Validator(schema)

    missing = json.loads(json.dumps(_SAMPLE_VOICE_REF))
    del missing["pitch"]
    assert list(validator.iter_errors(missing))

    bad_engine = json.loads(json.dumps(_SAMPLE_VOICE_REF))
    bad_engine["compatible_engines"] = ["unknown_engine"]
    assert list(validator.iter_errors(bad_engine))

    bad_audio = json.loads(json.dumps(_SAMPLE_VOICE_REF))
    bad_audio["audio"]["bit_depth"] = 24
    assert list(validator.iter_errors(bad_audio))


# ---------------------------------------------------------------------------
# enginepack-lock.schema.json（1.1.0）
# ---------------------------------------------------------------------------

_SAMPLE_ENGINEPACK_LOCK = {
    "pack_id": "seedvc-0.1.0-win-x64-cpu",
    "engine_id": "seedvc",
    "version": "0.1.0",
    "platform": "win-x64",
    "torch": "cpu",
    "repo_commit": "abc1234",
    "hf_revision": "main",
    "files": [
        {"path": "payload/engine/inference.py", "sha256": "a" * 64, "size": 1234},
        {"path": "pack.meta.json", "sha256": "b" * 64, "size": 42},
    ],
    "pip": {"torch": "2.5.1", "numpy": "2.1.0"},
    "created_at": "2026-11-07T00:00:00+00:00",
}


def test_enginepack_lock_schema_accepts_sample():
    schema = _load_json("enginepack-lock.schema.json")
    Draft7Validator.check_schema(schema)
    assert schema["x-version"] == "1.1.0"
    errors = sorted(
        Draft7Validator(schema).iter_errors(_SAMPLE_ENGINEPACK_LOCK),
        key=lambda e: list(e.path),
    )
    assert errors == [], [f"{list(e.path)}: {e.message}" for e in errors]


def test_enginepack_lock_schema_rejects_bad_paths():
    """path 只允许 payload/* 与 pack.meta.json；.. / 盘符 / 绝对路径一律非法。"""
    schema = _load_json("enginepack-lock.schema.json")
    validator = Draft7Validator(schema)

    for bad_path in ("evil.py", "../evil.py", "C:\\Windows\\x", "/etc/passwd", "payload/../../evil.py"):
        lock = json.loads(json.dumps(_SAMPLE_ENGINEPACK_LOCK))
        lock["files"] = [{"path": bad_path, "sha256": "a" * 64, "size": 1}]
        assert list(validator.iter_errors(lock)), f"应拒绝越界/未知路径: {bad_path}"


def test_enginepack_lock_schema_rejects_bad_hash_and_missing_files():
    schema = _load_json("enginepack-lock.schema.json")
    validator = Draft7Validator(schema)

    bad_hash = json.loads(json.dumps(_SAMPLE_ENGINEPACK_LOCK))
    bad_hash["files"][0]["sha256"] = "not-a-hash"
    assert list(validator.iter_errors(bad_hash))

    missing_files = json.loads(json.dumps(_SAMPLE_ENGINEPACK_LOCK))
    del missing_files["files"]
    assert list(validator.iter_errors(missing_files))

    bad_version = json.loads(json.dumps(_SAMPLE_ENGINEPACK_LOCK))
    bad_version["version"] = "v1"
    assert list(validator.iter_errors(bad_version))
