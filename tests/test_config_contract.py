"""配置契约测试：路径字段归一化边界 + 三层合并 + 新增配置段默认值。"""
from __future__ import annotations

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


def test_env_override_applies(monkeypatch):
    reset_settings_cache()
    monkeypatch.setenv("CXO_VWS_MCP_TOOL_SCOPE", "core")
    monkeypatch.setenv("CXO_VWS_SINGING_ENGINE", "mock")
    reset_settings_cache()
    s = get_settings()
    assert s.mcp.tool_scope == "core"
    assert s.music.singing_engine == "mock"
    reset_settings_cache()
