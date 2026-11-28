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
