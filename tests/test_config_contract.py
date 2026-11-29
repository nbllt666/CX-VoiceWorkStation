"""配置契约测试：路径字段归一化边界 + 三层合并 + 新增配置段默认值。"""
from __future__ import annotations

import json
from pathlib import Path

from workstation.config import get_settings, reset_settings_cache


def test_non_path_fields_are_not_resolved():
    reset_settings_cache()
    s = get_settings()
    assert s.mcp.http_path == "/mcp"
    assert s.sovits_svc.python_path == "python"
    assert s.separation.demucs_python_path == "python"
    assert s.separation.audiosep_python_path == "python"
    assert s.music.diffsinger_python == ""
    assert s.svc.default_engine == "sovits_svc"


def test_path_fields_resolved_against_project_root():
    reset_settings_cache()
    s = get_settings()
    root = Path(__file__).resolve().parent.parent
    assert Path(s.projects.data_dir).is_absolute()
    assert Path(s.audio_edit.ffmpeg_path).is_absolute()
    assert Path(s.separation.demucs_engine_dir).is_absolute()
    assert Path(s.projects.data_dir) == root / "data" / "projects"
    assert s.sovits_svc.models_dir.startswith("C:\\") or s.sovits_svc.models_dir.startswith("/")


def test_new_config_sections_present():
    reset_settings_cache()
    s = get_settings()
    assert s.mcp.enabled is True
    assert s.mcp.tool_scope == "full"
    assert s.cxfc.tool_scope == "core"
    assert s.events.enabled is True
    assert s.events.ring_size == 200
    assert s.projects.enabled is True
    assert s.audio_edit.enabled is True


def test_svc_section_defaults_and_engine_matrix():
    """svc 段：默认引擎 sovits_svc，三引擎参数齐全且路径字段锚定项目根。"""
    reset_settings_cache()
    s = get_settings()
    root = Path(__file__).resolve().parent.parent
    assert s.svc.default_engine == "sovits_svc"
    assert Path(s.svc.engine_root) == root / "engines"
    assert Path(s.svc.data_root) == root / "data"
    assert Path(s.svc.reference_root) == root / "data" / "voice_refs"
    assert set(s.svc.engines) == {"sovits_svc", "seedvc", "yingmusic"}
    for engine_id in ("sovits_svc", "seedvc", "yingmusic"):
        options = s.svc.engines[engine_id]
        assert set(options) == {
            "dir",
            "venv_python",
            "entry",
            "checkpoints",
            "device",
            "timeout_seconds",
        }
    assert s.svc.engines["sovits_svc"]["timeout_seconds"] == 300.0
    assert s.svc.engines["seedvc"]["timeout_seconds"] == 900.0


def test_sovits_svc_legacy_section_retained_as_compat_source():
    """旧 sovits_svc 段保留，且 svc.engines.sovits_svc 的空值回退到旧段。"""
    reset_settings_cache()
    s = get_settings()
    assert s.sovits_svc.so_vits_svc_dir
    assert s.sovits_svc.models_dir
    assert s.sovits_svc.infer_output_dir
    assert s.svc.engines["sovits_svc"]["dir"] == ""


def test_new_sections_voice_library_desktop_updater_enginepack():
    reset_settings_cache()
    s = get_settings()
    root = Path(__file__).resolve().parent.parent
    assert Path(s.voice_library.data_dir) == root / "data" / "voice_refs"
    assert s.voice_library.min_duration_seconds == 8.0
    assert s.voice_library.max_duration_seconds == 60.0
    assert s.voice_library.sample_rate == 44100
    assert s.voice_library.max_upload_mb == 50

    assert s.desktop.enabled is False
    assert s.desktop.tray is True
    assert s.desktop.autostart is False
    assert s.desktop.port_range == [8200, 8210]
    assert s.desktop.restart["max_retries"] == 3
    assert s.desktop.restart["backoff_seconds"] == [1, 2, 4, 8]

    assert s.updater.channel == "stable"
    assert s.updater.feed_url == ""
    assert s.updater.public_key == ""

    assert Path(s.enginepack.dist_dir) == root / "dist" / "enginepacks"
    assert Path(s.enginepack.index_path) == root / "dist" / "enginepacks" / "INDEX.json"
    assert s.enginepack.allow_diff is True


def test_music_config_field_set_matches_contract():
    """#25：MusicConfig 字段集 == music-config.schema.json properties；新增字段默认值逐字对齐。"""
    import json
    from dataclasses import fields

    from workstation.config import MusicConfig
    from workstation.contracts import contract_path
    from workstation.music import draft_registry

    schema = json.loads(Path(contract_path("music-config.schema.json")).read_text(encoding="utf-8"))
    properties = schema["properties"]
    assert {f.name for f in fields(MusicConfig)} == set(properties)

    reset_settings_cache()
    s = get_settings()
    root = Path(__file__).resolve().parent.parent
    assert Path(s.music.drafts_dir) == root / properties["drafts_dir"]["default"]
    assert s.music.draft_ttl_days == properties["draft_ttl_days"]["default"]
    assert s.music.undo_stack_limit == properties["undo_stack_limit"]["default"]
    assert s.music.default_vocal_gain == properties["default_vocal_gain"]["default"]
    assert s.music.default_accompaniment_gain == properties["default_accompaniment_gain"]["default"]
    assert isinstance(s.music.draft_ttl_days, int)
    assert isinstance(s.music.undo_stack_limit, int)
    assert isinstance(s.music.default_vocal_gain, float)
    assert isinstance(s.music.default_accompaniment_gain, float)

    # 配置层真正驱动 draft_registry（不再只靠模块内常量兜底）
    assert draft_registry._ttl_days() == properties["draft_ttl_days"]["default"]  # noqa: SLF001
    assert draft_registry._undo_limit() == properties["undo_stack_limit"]["default"]  # noqa: SLF001
    assert Path(draft_registry._drafts_dir_abs()) == root / properties["drafts_dir"]["default"]  # noqa: SLF001


def test_env_override_applies(monkeypatch):
    reset_settings_cache()
    monkeypatch.setenv("CXO_VWS_MCP_TOOL_SCOPE", "core")
    monkeypatch.setenv("CXO_VWS_SINGING_ENGINE", "mock")
    reset_settings_cache()
    s = get_settings()
    assert s.mcp.tool_scope == "core"
    assert s.music.singing_engine == "mock"
    reset_settings_cache()


def test_svc_env_overrides(monkeypatch):
    """新增环境变量：默认引擎/引擎根/数据根/音色库目录。"""
    root = Path(__file__).resolve().parent.parent
    reset_settings_cache()
    monkeypatch.setenv("CXO_VWS_SVC_DEFAULT_ENGINE", "seedvc")
    monkeypatch.setenv("CXO_VWS_ENGINE_ROOT", "custom_engines")
    monkeypatch.setenv("CXO_VWS_DATA_ROOT", "custom_data")
    monkeypatch.setenv("CXO_VWS_VOICE_LIBRARY_DIR", "custom_voices")
    reset_settings_cache()
    s = get_settings()
    assert s.svc.default_engine == "seedvc"
    assert Path(s.svc.engine_root) == root / "custom_engines"
    assert Path(s.svc.data_root) == root / "custom_data"
    assert Path(s.voice_library.data_dir) == root / "custom_voices"
    reset_settings_cache()


def test_config_path_env_overrides_user_config_path(tmp_path, monkeypatch):
    """10#9：`CXO_VWS_CONFIG_PATH` 生效——配置内容来自指定文件，而非仓库根 config.json。"""
    from workstation.config import _user_config_path

    custom = tmp_path / "custom-config.json"
    custom.write_text(json.dumps({"music": {"undo_stack_limit": 7}}), encoding="utf-8")

    reset_settings_cache()
    monkeypatch.setenv("CXO_VWS_CONFIG_PATH", str(custom))
    monkeypatch.delenv("CXO_VWS_USER_CONFIG", raising=False)
    reset_settings_cache()

    assert _user_config_path() == custom
    assert get_settings().music.undo_stack_limit == 7
    reset_settings_cache()


def test_config_path_default_unchanged_without_env(tmp_path, monkeypatch):
    """10#9：两个环境变量都未设置时，默认路径仍是 `<项目根>/config.json`（默认行为不变）。"""
    from workstation.config import _user_config_path

    root = Path(__file__).resolve().parent.parent
    reset_settings_cache()
    monkeypatch.delenv("CXO_VWS_CONFIG_PATH", raising=False)
    monkeypatch.delenv("CXO_VWS_USER_CONFIG", raising=False)

    assert _user_config_path() == root / "config.json"
    reset_settings_cache()


def test_config_path_empty_string_skips_user_config(tmp_path, monkeypatch):
    """10#9：空串=跳过用户配置（conftest 的既有隔离口径），且优先于旧名。"""
    from workstation.config import _user_config_path

    legacy = tmp_path / "legacy-config.json"
    legacy.write_text(json.dumps({"music": {"undo_stack_limit": 11}}), encoding="utf-8")

    reset_settings_cache()
    monkeypatch.setenv("CXO_VWS_USER_CONFIG", str(legacy))
    monkeypatch.setenv("CXO_VWS_CONFIG_PATH", "")
    assert _user_config_path() is None

    # 旧名仍生效（向后兼容 desktop/lib/backend.js 与 tests/conftest.py）
    monkeypatch.delenv("CXO_VWS_CONFIG_PATH")
    assert _user_config_path() == legacy
    reset_settings_cache()
    s = get_settings()
    assert s.music.undo_stack_limit == 11
    reset_settings_cache()
