"""时间线混音器资源上限测试（2026-11-28 审查 P1 #6）。

覆盖：
- ``plan_timeline`` 对超长 ``clip.start`` 抛 ``MixdownError``（在分配内存前拒绝）
- 上限可由 ``settings.audio_edit.max_mixdown_seconds`` 覆盖，非法值回落常量
- ``mix_project`` 的 numpy 回退前同样预检（不会真的分配大数组）
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.audio import timeline_mixer  # noqa: E402
from workstation.config import get_settings  # noqa: E402


def _write_wav(path: Path, seconds: float = 0.2) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    frames = int(44100 * seconds)
    sf.write(str(path), np.zeros(frames, dtype="float32"), 44100)
    return path


def _project(project_dir: Path, start: float, duration: float = 0.2) -> dict:
    """构造最小合法工程（单个音频片段，start 可控）。"""
    asset = _write_wav(project_dir / "assets" / "a.wav", seconds=duration)
    assert asset.is_file()
    return {
        "id": "proj-limit",
        "title": "上限测试",
        "sample_rate": 44100,
        "assets": [
            {
                "id": "asset-1",
                "filename": "a.wav",
                "path": "assets/a.wav",
                "duration": duration,
                "sample_rate": 44100,
                "channels": 1,
            }
        ],
        "tracks": [
            {
                "id": "trk-1",
                "name": "v",
                "type": "audio",
                "muted": False,
                "solo": False,
                "gain": 1.0,
                "clips": [
                    {
                        "id": "clip-1",
                        "asset_id": "asset-1",
                        "start": start,
                        "trim_in": 0.0,
                        "trim_out": duration,
                        "gain": 1.0,
                        "fade_in": 0.0,
                        "fade_out": 0.0,
                    }
                ],
            }
        ],
    }


def test_plan_rejects_huge_clip_start(tmp_path):
    """clip.start=1e6 → MixdownError（不分配数十 GB 内存）。"""
    project = _project(tmp_path / "proj", start=1_000_000.0)
    with pytest.raises(timeline_mixer.MixdownError) as exc:
        timeline_mixer.plan_timeline(project, tmp_path / "proj")
    assert "超过上限" in str(exc.value)


def test_plan_accepts_duration_below_limit(tmp_path, monkeypatch):
    """上限内时长正常出计划（默认常量 3600s）。"""
    monkeypatch.setattr(timeline_mixer, "MAX_MIXDOWN_SECONDS", 3600.0)
    project = _project(tmp_path / "proj", start=1.0)
    plan = timeline_mixer.plan_timeline(project, tmp_path / "proj")
    assert plan["duration"] == pytest.approx(1.2, abs=0.01)


def test_limit_can_be_overridden_by_settings(tmp_path, monkeypatch):
    """settings.audio_edit.max_mixdown_seconds 可覆盖上限（可选属性）。"""
    settings = get_settings()
    monkeypatch.setattr(settings.audio_edit, "max_mixdown_seconds", 0.5, raising=False)
    project = _project(tmp_path / "proj", start=1.0)
    with pytest.raises(timeline_mixer.MixdownError):
        timeline_mixer.plan_timeline(project, tmp_path / "proj")


def test_limit_falls_back_on_invalid_setting(tmp_path, monkeypatch):
    """配置值非法（0 / 非数值）时回落常量上限。"""
    settings = get_settings()
    for bad in (0, -5, "abc", float("nan")):
        monkeypatch.setattr(settings.audio_edit, "max_mixdown_seconds", bad, raising=False)
        assert timeline_mixer.max_mixdown_seconds() == timeline_mixer.MAX_MIXDOWN_SECONDS


def test_mix_project_prechecks_before_numpy_render(tmp_path, monkeypatch):
    """mix_project 在 numpy 渲染前预检时长：超限直接 MixdownError，不调用渲染。"""
    project = _project(tmp_path / "proj", start=5000.0)
    called: list = []
    monkeypatch.setattr(
        timeline_mixer, "_render_with_numpy", lambda *a, **k: called.append(1)
    )
    with pytest.raises(timeline_mixer.MixdownError):
        timeline_mixer.mix_project(
            project,
            tmp_path / "out" / "mix.wav",
            project_dir=tmp_path / "proj",
            ffmpeg_path=None,
        )
    assert called == []
