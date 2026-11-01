"""波形峰值端点测试（Task 12.2 / spec R22 波形 ≤2s miss、≤100ms hit）。

覆盖：
- GET /api/audio-files/{category}/{filename}/peaks：sample_rate/frames/duration/points/peaks
- 缓存命中：同文件同点数第二次请求不再读取音频（mtime+size 键）
- 未知类别 404、文件不存在 404、点数越界 422、防穿越 403
- peaks 路由不被通配 `{filename:path}` 文件路由遮蔽（既有文件下载仍可用）
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np
import pytest
import pytest_asyncio
import soundfile as sf
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.api import audio_files  # noqa: E402
from workstation.config import get_settings  # noqa: E402
from workstation.main import create_app  # noqa: E402

_SAMPLE_RATE = 44100


@pytest.fixture(autouse=True)
def _clear_peaks_cache():
    audio_files._PEAKS_CACHE.clear()  # noqa: SLF001 - 测试隔离缓存
    yield
    audio_files._PEAKS_CACHE.clear()  # noqa: SLF001


@pytest_asyncio.fixture
async def client(tmp_path, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings.music, "songs_dir", str(tmp_path / "songs"))
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(tmp_path / "svc"))
    monkeypatch.setattr(settings.projects, "data_dir", str(tmp_path / "projects"))
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


def _write_wav(path: Path, seconds: float = 1.0, amplitude: float = 0.8) -> Path:
    """写入正弦波 WAV（峰值可预期）。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    frames = int(_SAMPLE_RATE * seconds)
    t = np.linspace(0, seconds, frames, endpoint=False)
    samples = (amplitude * np.sin(2 * np.pi * 440 * t)).astype("float32")
    sf.write(str(path), samples, _SAMPLE_RATE)
    return path


@pytest.mark.asyncio
async def test_peaks_basic(client):

    songs_dir = Path(get_settings().music.songs_dir)
    _write_wav(songs_dir / "song-1" / "final.wav")

    resp = await client.get("/api/audio-files/songs/song-1/final.wav/peaks", params={"points": 100})
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "success"
    assert body["category"] == "songs"
    assert body["name"] == "song-1/final.wav"
    assert body["sample_rate"] == _SAMPLE_RATE
    assert body["frames"] == _SAMPLE_RATE
    assert body["duration"] == pytest.approx(1.0, abs=0.01)
    assert body["points"] <= 100
    assert max(body["peaks"]) == pytest.approx(0.8, abs=0.02)
    assert all(0.0 <= value <= 1.0 for value in body["peaks"])


@pytest.mark.asyncio
async def test_peaks_cache_hit(client, monkeypatch):
    """第二次请求命中缓存（不再调用 soundfile 读取）。"""

    songs_dir = Path(get_settings().music.songs_dir)
    _write_wav(songs_dir / "song-1" / "final.wav")

    first = await client.get("/api/audio-files/songs/song-1/final.wav/peaks", params={"points": 256})
    assert first.status_code == 200

    def _bomb(*_args, **_kwargs):
        raise AssertionError("缓存未命中：重复读取了音频文件")

    monkeypatch.setattr(audio_files, "compute_peaks", _bomb)
    second = await client.get("/api/audio-files/songs/song-1/final.wav/peaks", params={"points": 256})
    assert second.status_code == 200
    assert second.json()["peaks"] == first.json()["peaks"]


@pytest.mark.asyncio
async def test_peaks_projects_category(client):
    """projects 类别（T10 目录）同样支持峰值。"""
    projects_dir = Path(get_settings().projects.data_dir)
    _write_wav(projects_dir / "proj-1" / "mixdown.wav")
    resp = await client.get(
        "/api/audio-files/projects/proj-1/mixdown.wav/peaks", params={"points": 64}
    )
    assert resp.status_code == 200
    assert resp.json()["category"] == "projects"


@pytest.mark.asyncio
async def test_peaks_errors(client):

    assert (await client.get("/api/audio-files/unknown/x.wav/peaks")).status_code == 404
    assert (await client.get("/api/audio-files/songs/missing.wav/peaks")).status_code == 404
    assert (
        await client.get("/api/audio-files/songs/a.wav/peaks", params={"points": 8})
    ).status_code == 422
    assert (
        await client.get("/api/audio-files/songs/a.wav/peaks", params={"points": 99999})
    ).status_code == 422


@pytest.mark.asyncio
async def test_existing_file_route_not_shadowed(client):
    """peaks 路由注册在通配文件路由之前，既有文件下载行为不变。"""
    songs_dir = Path(get_settings().music.songs_dir)
    wav_path = _write_wav(songs_dir / "song-2" / "final.wav")
    resp = await client.get("/api/audio-files/songs/song-2/final.wav")
    assert resp.status_code == 200
    assert resp.content[:4] == b"RIFF"
    assert wav_path.is_file()


def test_peaks_path_traversal_blocked(tmp_path):
    """相对路径越出受控目录 → 403（防穿越）。"""
    base_dir = tmp_path / "songs"
    base_dir.mkdir()
    with pytest.raises(HTTPException) as exc:
        audio_files._resolve_audio_path("songs", "../secret.wav", base_dir)  # noqa: SLF001
    assert exc.value.status_code == 403


def test_compute_peaks_rejects_empty_audio(tmp_path):
    """空音频 → 422（不返回伪造波形）。"""
    empty = tmp_path / "empty.wav"
    sf.write(str(empty), np.zeros(0, dtype="float32"), _SAMPLE_RATE)
    with pytest.raises(HTTPException) as exc:
        audio_files.compute_peaks(empty, 100)
    assert exc.value.status_code == 422
