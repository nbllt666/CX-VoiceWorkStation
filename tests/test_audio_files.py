"""受控音频文件服务测试（2026-11-28 审查 P2：`.m4a` 等扩展名死链 + 类别映射单一真相）。

覆盖：
- `_MEDIA_TYPES` 覆盖列表端点上报的全部可播放扩展名（m4a/aac/opus/oga）
- `.m4a` 实际可服务（此前的 404 死链）
- 未知扩展名 404、未知类别 404、越界 403
- `_category_dirs()` 与 `protocol_status.audio_category_dirs()` 同源（不再是两份实现）
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np
import pytest
import pytest_asyncio
import soundfile as sf
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.api import audio_files, protocol_status  # noqa: E402
from workstation.config import get_settings  # noqa: E402
from workstation.main import create_app  # noqa: E402
from workstation.services.uploads import (  # noqa: E402
    AUDIO_MEDIA_TYPES,
    DECODABLE_AUDIO_SUFFIXES,
)


@pytest_asyncio.fixture
async def client(tmp_path, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings.music, "songs_dir", str(tmp_path / "songs"))
    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac, tmp_path / "songs"


@pytest_asyncio.fixture
async def voice_refs_client(tmp_path, monkeypatch):
    """音色库类别环境：`voice_library.data_dir` → tmp_path/voice_refs（含 ab 产物）。"""
    settings = get_settings()
    data_dir = tmp_path / "voice_refs"
    monkeypatch.setattr(settings.voice_library, "data_dir", str(data_dir))
    monkeypatch.setattr(settings.music, "songs_dir", str(tmp_path / "songs"))
    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac, data_dir


def test_media_types_cover_listed_extensions():
    """列表端点上报的可播放扩展名必须全部有 media_type（否则前端拿到死链）。"""
    assert DECODABLE_AUDIO_SUFFIXES <= set(AUDIO_MEDIA_TYPES)
    assert protocol_status._AUDIO_EXTENSIONS <= set(audio_files._MEDIA_TYPES)


def test_category_dirs_single_source():
    """`_category_dirs()` 是 protocol_status 的别名（类别 → 目录唯一真相源）。"""
    assert audio_files._category_dirs() == protocol_status.audio_category_dirs()


@pytest.mark.asyncio
async def test_m4a_is_served(client):
    """.m4a 扩展名可服务（此前不在 _MEDIA_TYPES 中 → 404 死链）。"""
    ac, songs_dir = client
    target = songs_dir / "song-m4a" / "final.m4a"
    target.parent.mkdir(parents=True, exist_ok=True)
    # 内容不必是真 m4a：本用例只验证受控文件服务的扩展名/媒体类型判定
    target.write_bytes(b"\x00\x00\x00\x18ftypM4A ")

    resp = await ac.get("/api/audio-files/songs/song-m4a/final.m4a")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("audio/mp4")


@pytest.mark.asyncio
async def test_unknown_extension_and_category_rejected(client):
    """未知扩展名 / 未知类别 → 404（中文文案）。"""
    ac, songs_dir = client
    (songs_dir / "song-1").mkdir(parents=True, exist_ok=True)
    (songs_dir / "song-1" / "note.txt").write_text("hi", encoding="utf-8")

    resp = await ac.get("/api/audio-files/songs/song-1/note.txt")
    assert resp.status_code == 404
    assert "不支持" in resp.json()["detail"]

    resp = await ac.get("/api/audio-files/unknown-category/x.wav")
    assert resp.status_code == 404
    assert "未知音频类别" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_traversal_blocked(client):
    """越出受控目录 → 403（中文文案）。"""
    ac, songs_dir = client
    secret = songs_dir.parent / "secret.wav"
    secret.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(secret), np.zeros(16, dtype="float32"), 44100)

    resp = await ac.get("/api/audio-files/songs/%2E%2E%2Fsecret.wav")
    assert resp.status_code == 403
    assert "受控目录" in resp.json()["detail"]


# ---------------------------------------------------------------------------
# 14#C-1 残余：A/B 产物 data/voice_refs/ab/<job>/{A,B}.wav 必须可播放
# ---------------------------------------------------------------------------


def test_voice_refs_category_maps_to_voice_library_root(monkeypatch, tmp_path):
    """`voice_refs` 属文件服务白名单（media_category_dirs），根 = voice_library.data_dir。

    同时钉住 13#5 口径：`audio_category_dirs()`（协议层/工具面共享）**不得**多出该类，
    否则 tests/test_tool_registry.py 的 parity 用例会失败。
    """
    settings = get_settings()
    monkeypatch.setattr(settings.voice_library, "data_dir", str(tmp_path / "voice_refs"))
    assert "voice_refs" in protocol_status._AUDIO_CATEGORIES
    assert protocol_status.media_category_dirs()["voice_refs"] == tmp_path / "voice_refs"
    assert "voice_refs" not in protocol_status.audio_category_dirs()


def test_default_audio_listing_excludes_voice_refs(monkeypatch, tmp_path):
    """默认聚合（category=None）不得包含播放侧类别 `voice_refs`（GN-004 B2）。

    否则协议层 `_list_audio_files()` 与 REST 聚合口径分叉，parity 用例会在
    用户真实存在 `data/voice_refs/ab/*.wav` 时失败。
    """
    settings = get_settings()
    voice_root = tmp_path / "voice_refs"
    (voice_root / "ab" / "job1").mkdir(parents=True, exist_ok=True)
    (voice_root / "ab" / "job1" / "A.wav").write_bytes(b"RIFF0000WAVE")
    monkeypatch.setattr(settings.voice_library, "data_dir", str(voice_root))

    files = protocol_status.list_audio_files(None)
    assert all(item["category"] != "voice_refs" for item in files)

    # 显式按类别请求仍然可用（播放侧读取路径不受影响）
    explicit = protocol_status.list_audio_files("voice_refs")
    assert {item["name"] for item in explicit} == {"ab/job1/A.wav"}


@pytest.mark.asyncio
async def test_voice_refs_ab_audio_served(voice_refs_client):
    """白名单内 voice_refs/ab/<job>/A.wav 可读（旧行为：未知类别 404 → A/B 无法在线播放）。"""
    ac, data_dir = voice_refs_client
    target = data_dir / "ab" / "job1" / "A.wav"
    target.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(target), np.zeros(16, dtype="float32"), 44100)

    resp = await ac.get("/api/audio-files/voice_refs/ab/job1/A.wav")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("audio/")

    # 列表端点同源可见（前端「列表有 URL、请求必 200」不出现死链）
    listing = await ac.get("/api/audio-files/voice_refs")
    assert listing.status_code == 200
    names = {item["name"] for item in listing.json()["files"]}
    assert "ab/job1/A.wav" in names


@pytest.mark.asyncio
async def test_voice_refs_traversal_blocked(voice_refs_client):
    """即使 voice_refs 进入白名单，`../` 越界仍被 is_relative_to 拒绝（403）。"""
    ac, data_dir = voice_refs_client
    data_dir.mkdir(parents=True, exist_ok=True)
    secret = data_dir.parent / "secret-voice.wav"
    sf.write(str(secret), np.zeros(16, dtype="float32"), 44100)

    resp = await ac.get("/api/audio-files/voice_refs/%2E%2E%2Fsecret-voice.wav")
    assert resp.status_code == 403
    assert "受控目录" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_voice_refs_category_does_not_shadow_preview(voice_refs_client):
    """/api/audio-files/voice_refs/* 与既有 /api/voice-refs/{id}/preview 互不吞并。"""
    ac, data_dir = voice_refs_client
    target = data_dir / "ab" / "job2" / "B.wav"
    target.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(target), np.zeros(16, dtype="float32"), 44100)

    assert (await ac.get("/api/audio-files/voice_refs/ab/job2/B.wav")).status_code == 200
    # preview 路由仍由 voice_refs 路由承接（不存在的卡片 → 404，且不是类别 404 文案）
    preview = await ac.get("/api/voice-refs/vr_not_exist/preview")
    assert preview.status_code == 404
    assert "未知音频类别" not in preview.text
