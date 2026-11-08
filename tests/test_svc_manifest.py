"""引擎清单（engines/<id>/engine.json）读写与校验测试。"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest
from jsonschema import Draft7Validator

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.services.svc import manifest  # noqa: E402

_CONTRACTS_DIR = Path(_PROJECT_DIR) / "contracts"


def _build_manifest(tmp_path: Path, **overrides) -> dict:
    """构造一份引用真实存在文件的合法清单。"""
    engine_dir = tmp_path / "engines" / "seed-vc"
    venv = engine_dir / ".venv"
    venv.mkdir(parents=True, exist_ok=True)
    entry = engine_dir / "inference.py"
    entry.write_text("# entry\n", encoding="utf-8")
    weight = engine_dir / "checkpoints" / "g.pth"
    weight.parent.mkdir(parents=True, exist_ok=True)
    weight.write_bytes(b"w")

    data = {
        "schema_version": "1.0",
        "sdk_version": "1.0",
        "engine_id": "seedvc",
        "kind": "zero_shot",
        "repo": {"url": "https://github.com/Plachtaa/seed-vc", "commit": "abc1234"},
        "runtime": {"venv": str(venv), "entry": str(entry)},
        "weights": [
            {
                "id": "g",
                "revision": "main",
                "sha256": "0" * 64,
                "path": str(weight),
            }
        ],
        "cli": {"args_template": ["--source", "{audio_path}"]},
        "health": {"probe": ["--help"], "timeout_s": 60},
        "installed_at": "2026-11-07T00:00:00+00:00",
    }
    data.update(overrides)
    return data


def test_validate_valid_manifest_returns_no_reasons(tmp_path):
    data = _build_manifest(tmp_path)
    assert manifest.validate_manifest(data, "seedvc") == []
    manifest.write_manifest("seedvc", data, tmp_path / "engines")
    _, reasons = manifest.manifest_reasons("seedvc", tmp_path / "engines")
    assert reasons == []


def test_validate_manifest_missing_field(tmp_path):
    data = _build_manifest(tmp_path)
    del data["repo"]
    reasons = manifest.validate_manifest(data, "seedvc")
    assert any("缺少字段: repo" in reason for reason in reasons)


def test_validate_manifest_unknown_sdk_version(tmp_path):
    data = _build_manifest(tmp_path, sdk_version="2.0")
    reasons = manifest.validate_manifest(data, "seedvc")
    assert any("sdk_version 不受支持" in reason for reason in reasons)


def test_validate_manifest_engine_id_mismatch(tmp_path):
    data = _build_manifest(tmp_path)
    reasons = manifest.validate_manifest(data, "yingmusic")
    assert any("engine_id 不匹配" in reason for reason in reasons)


def test_validate_manifest_rejects_bad_weights_shape(tmp_path):
    data = _build_manifest(tmp_path, weights=[{"id": "g"}])
    reasons = manifest.validate_manifest(data, "seedvc")
    assert sum("weights[0] 缺少字段" in reason for reason in reasons) == 3


def test_manifest_reasons_missing_manifest(tmp_path):
    data, reasons = manifest.manifest_reasons("seedvc", tmp_path / "engines")
    assert data is None
    assert len(reasons) == 1
    assert "未找到引擎清单" in reasons[0]


def test_manifest_reasons_missing_weight_file(tmp_path):
    data = _build_manifest(tmp_path)
    manifest.write_manifest("seedvc", data, tmp_path / "engines")
    Path(data["weights"][0]["path"]).unlink()
    _, reasons = manifest.manifest_reasons("seedvc", tmp_path / "engines")
    assert any("权重缺失" in reason for reason in reasons)


def test_manifest_reasons_missing_venv(tmp_path):
    data = _build_manifest(tmp_path)
    manifest.write_manifest("seedvc", data, tmp_path / "engines")
    import shutil

    shutil.rmtree(data["runtime"]["venv"])
    _, reasons = manifest.manifest_reasons("seedvc", tmp_path / "engines")
    assert any("venv 不存在" in reason for reason in reasons)


def test_write_manifest_roundtrip_and_location(tmp_path):
    data = _build_manifest(tmp_path)
    path = manifest.write_manifest("seedvc", data, tmp_path / "engines")
    assert path == tmp_path / "engines" / "seed-vc" / "engine.json"
    assert path.is_file()
    loaded = json.loads(path.read_text(encoding="utf-8"))
    assert loaded == data
    assert manifest.read_manifest("seedvc", tmp_path / "engines") == data


def test_write_manifest_rejects_invalid_structure(tmp_path):
    data = _build_manifest(tmp_path, sdk_version="9.9")
    with pytest.raises(ValueError) as excinfo:
        manifest.write_manifest("seedvc", data, tmp_path / "engines")
    assert "校验失败" in str(excinfo.value)


def test_relative_manifest_path_anchored_to_project_root():
    resolved = manifest.resolve_manifest_path("engines/seed-vc/.venv")
    assert resolved == manifest.PROJECT_ROOT / "engines" / "seed-vc" / ".venv"
    absolute = manifest.resolve_manifest_path(str(manifest.PROJECT_ROOT / "x"))
    assert absolute == manifest.PROJECT_ROOT / "x"


def test_manifest_matches_contract_schema(tmp_path):
    """合法清单通过 svc-engine-manifest.schema.json；未知 sdk_version 被拒绝。"""
    schema = json.loads(
        (_CONTRACTS_DIR / "svc-engine-manifest.schema.json").read_text(encoding="utf-8")
    )
    Draft7Validator.check_schema(schema)
    validator = Draft7Validator(schema)

    data = _build_manifest(tmp_path)
    errors = sorted(validator.iter_errors(data), key=lambda error: list(error.path))
    assert errors == [], [f"{list(e.path)}: {e.message}" for e in errors]

    invalid = dict(data)
    invalid["sdk_version"] = "2.0"
    assert list(validator.iter_errors(invalid))
