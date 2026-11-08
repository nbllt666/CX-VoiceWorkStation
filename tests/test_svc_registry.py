"""SVC 注册表测试：三引擎列表、未安装就绪、未知 400、60s 缓存、模型扫描。"""
from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.services.svc import registry  # noqa: E402
from workstation.services.svc.base import (  # noqa: E402
    ENGINE_IDS,
    ERROR_STATUS_CODES,
    SvcError,
    status_code_for,
)


def _fake_settings(
    tmp_path: Path,
    *,
    engine_dir_created: bool = True,
    models_created: bool = False,
    default_engine: str = "sovits_svc",
) -> SimpleNamespace:
    """构造最小配置对象（不触碰真实 config.json）。"""
    engine_dir = tmp_path / "engines" / "so-vits-svc"
    if engine_dir_created:
        engine_dir.mkdir(parents=True, exist_ok=True)
    models_dir = tmp_path / "models"
    if models_created:
        models_dir.mkdir(parents=True, exist_ok=True)

    engines = {
        "sovits_svc": {
            "dir": str(engine_dir),
            "venv_python": "python",
            "entry": "",
            "checkpoints": str(models_dir),
            "device": "auto",
            "timeout_seconds": 300.0,
        },
        "seedvc": {
            "dir": str(tmp_path / "engines" / "seed-vc"),
            "venv_python": "",
            "entry": "",
            "checkpoints": "",
            "device": "auto",
            "timeout_seconds": 900.0,
        },
        "yingmusic": {
            "dir": str(tmp_path / "engines" / "yingmusic-svc"),
            "venv_python": "",
            "entry": "",
            "checkpoints": "",
            "device": "auto",
            "timeout_seconds": 900.0,
        },
    }
    svc = SimpleNamespace(
        default_engine=default_engine,
        engine_root=str(tmp_path / "engines"),
        data_root=str(tmp_path / "data"),
        reference_root=str(tmp_path / "data" / "voice_refs"),
        engines=engines,
    )
    legacy = SimpleNamespace(
        so_vits_svc_dir=str(engine_dir),
        python_path="python",
        models_dir=str(models_dir),
        infer_output_dir=str(tmp_path / "out"),
    )
    return SimpleNamespace(svc=svc, sovits_svc=legacy)


@pytest.fixture(autouse=True)
def _clean_readiness_cache():
    registry.invalidate_readiness()
    yield
    registry.invalidate_readiness()


def test_list_engines_returns_three_in_fixed_order(tmp_path):
    settings = _fake_settings(tmp_path)
    readiness = asyncio.run(registry.list_engines(settings=settings))
    assert [item.id for item in readiness] == list(ENGINE_IDS)
    assert [item.kind for item in readiness] == ["trained", "zero_shot", "zero_shot"]
    assert [item.name for item in readiness] == ["So-VITS-SVC", "Seed-VC", "YingMusic-SVC"]


def test_uninstalled_zero_shot_engines_are_not_ready(tmp_path):
    settings = _fake_settings(tmp_path)
    readiness = asyncio.run(registry.list_engines(settings=settings))
    by_id = {item.id: item for item in readiness}
    for engine_id in ("seedvc", "yingmusic"):
        item = by_id[engine_id]
        assert item.ready is False
        assert item.reasons, f"{engine_id} 未安装时必须给出 reasons"
        assert any("engine.json" in reason for reason in item.reasons)
        assert "install_svc_engine.py" in item.install_hint
        assert item.models_count == 0


def test_sovits_ready_when_engine_dir_exists_and_models_missing(tmp_path):
    """models_dir 不存在不致命：ready=true 且 models_count=0。"""
    settings = _fake_settings(tmp_path, engine_dir_created=True, models_created=False)
    item = asyncio.run(registry.get_readiness("sovits_svc", settings=settings))
    assert item.ready is True
    assert item.reasons == []
    assert item.models_count == 0
    assert item.sdk_version == "1.0"


def test_sovits_not_ready_when_engine_dir_missing(tmp_path):
    settings = _fake_settings(tmp_path, engine_dir_created=False)
    item = asyncio.run(registry.get_readiness("sovits_svc", settings=settings))
    assert item.ready is False
    assert any("引擎目录不存在" in reason for reason in item.reasons)
    assert "svc.engines.sovits_svc.dir" in item.install_hint


def test_unknown_engine_raises_400(tmp_path):
    settings = _fake_settings(tmp_path)
    with pytest.raises(SvcError) as excinfo:
        registry.resolve_engine("nope", settings=settings)
    error = excinfo.value
    assert error.code == "SVC_ENGINE_UNKNOWN"
    assert error.status_code == 400
    assert "nope" in error.message
    assert error.details["available"] == list(ENGINE_IDS)


def test_resolve_engine_uses_default_from_settings(tmp_path):
    settings = _fake_settings(tmp_path, default_engine="sovits_svc")
    assert registry.resolve_engine(settings=settings).id == "sovits_svc"

    settings.svc.default_engine = "seedvc"
    assert registry.resolve_engine(settings=settings).id == "seedvc"


def test_resolve_engine_default_missing_config_falls_back_to_sovits(tmp_path):
    settings = _fake_settings(tmp_path)
    delattr(settings, "svc")
    settings2 = SimpleNamespace(sovits_svc=settings.sovits_svc)
    engine = registry.resolve_engine(settings=settings2)
    assert engine.id == "sovits_svc"


def test_readiness_cache_ttl_60s(tmp_path, monkeypatch):
    settings = _fake_settings(tmp_path)
    fake_now = [1000.0]
    monkeypatch.setattr(registry, "_now", lambda: fake_now[0])

    first = asyncio.run(registry.get_readiness("sovits_svc", settings=settings))
    second = asyncio.run(registry.get_readiness("sovits_svc", settings=settings))
    assert first is second, "TTL 内必须命中缓存（同一对象）"

    fake_now[0] += 61.0
    third = asyncio.run(registry.get_readiness("sovits_svc", settings=settings))
    assert third is not first, "超过 60s 必须重新探测"


def test_invalidate_readiness_forces_reprobe(tmp_path, monkeypatch):
    settings = _fake_settings(tmp_path)
    monkeypatch.setattr(registry, "_now", lambda: 2000.0)
    first = asyncio.run(registry.get_readiness("seedvc", settings=settings))
    registry.invalidate_readiness("seedvc")
    second = asyncio.run(registry.get_readiness("seedvc", settings=settings))
    assert second is not first


def test_get_engine_models_scans_sovits_models(tmp_path):
    settings = _fake_settings(tmp_path, models_created=True)
    model_dir = tmp_path / "models" / "speaker_a"
    model_dir.mkdir(parents=True)
    (model_dir / "G_1000.pth").write_bytes(b"g")
    (model_dir / "D_1000.pth").write_bytes(b"d")

    models = asyncio.run(registry.get_engine_models("sovits_svc", settings=settings))
    assert len(models) == 1
    assert set(models[0]) == {"name", "path", "created", "g_model", "d_model"}
    assert models[0]["name"] == "speaker_a"
    assert models[0]["g_model"].endswith("G_1000.pth")


def test_get_engine_models_unknown_engine_raises(tmp_path):
    settings = _fake_settings(tmp_path)
    with pytest.raises(SvcError) as excinfo:
        asyncio.run(registry.get_engine_models("nope", settings=settings))
    assert excinfo.value.code == "SVC_ENGINE_UNKNOWN"


def test_error_status_code_mapping():
    assert ERROR_STATUS_CODES == {
        "SVC_ENGINE_UNKNOWN": 400,
        "SVC_ENGINE_NOT_READY": 503,
        "SVC_INFER_FAILED": 502,
        "SVC_INFER_TIMEOUT": 504,
        "VOICE_REF_INVALID": 400,
    }
    assert status_code_for("SVC_ENGINE_NOT_READY") == 503
    assert status_code_for("NOT_REGISTERED") == 500
