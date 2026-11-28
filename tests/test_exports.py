"""导出端点测试（Task 12.1 / spec R17）。

覆盖：
- 草稿导出 MIDI / MusicXML：music21 生成 → 回读音符数与音高序列一致
- 草稿导出响应为二进制附件流（非 JSON）、无 song_id 的 wav/mp3 → 400 中文指引
- 歌曲导出 WAV（`FileResponse` 文件流）/ MIDI（metadata 歌谱快照）
- MP3 条件支持：ffmpeg 可用 → 200；不可用 → 503 可读指引；超时 → 504
- 非法格式 400、歌曲不存在 404、未完成 409、草稿无 song_id 400
"""
from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest
import pytest_asyncio
import soundfile as sf
from fastapi import HTTPException
from fastapi.responses import FileResponse
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.api import exports  # noqa: E402
from workstation.config import get_settings  # noqa: E402
from workstation.main import create_app  # noqa: E402
from workstation.music import draft_registry  # noqa: E402
from workstation.services.song_pipeline import get_song_pipeline  # noqa: E402

_SEED_SCORE = {
    "title": "导出测试歌",
    "bpm": 120,
    "melody": [
        {"pitch": "C4", "beats": 1.0, "lyric": "你"},
        {"pitch": "E4", "beats": 1.0, "lyric": "好"},
        {"pitch": "G4", "beats": 2.0, "lyric": "呀"},
    ],
    "chords": [{"chord": "C", "beats": 4}],
}
_SONG_ID = "song-export-1"


@pytest.fixture(autouse=True)
def _isolate(tmp_path, monkeypatch):
    draft_registry._REGISTRY.clear()
    monkeypatch.setattr(draft_registry, "_drafts_dir_abs", lambda: str(tmp_path / "drafts"))
    yield
    draft_registry._REGISTRY.clear()


@pytest_asyncio.fixture
async def client(tmp_path, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings.music, "songs_dir", str(tmp_path / "songs"))
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(tmp_path / "svc"))
    monkeypatch.setattr(settings.projects, "data_dir", str(tmp_path / "projects"))
    monkeypatch.setattr(settings.audio_edit, "ffmpeg_path", "")
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


def _write_song(songs_dir: Path, status: str = "completed", seconds: float = 1.0) -> None:
    """构造一个已完成的歌曲目录（final.wav + metadata.json）。"""
    song_dir = songs_dir / _SONG_ID
    song_dir.mkdir(parents=True, exist_ok=True)
    sf.write(str(song_dir / "final.wav"), [0.0] * int(44100 * seconds), 44100)
    metadata = {
        "version": 1,
        "song_id": _SONG_ID,
        "title": "导出测试歌",
        "status": status,
        "stage": "done" if status == "completed" else "vocal",
        "progress": 1.0 if status == "completed" else 0.4,
        "error": None,
        "created_at": "2026-11-01T10:00:00+08:00",
        "finished_at": "2026-11-01T10:00:10+08:00" if status == "completed" else None,
        "score": _SEED_SCORE,
        "params": {},
        "steps": [],
        "files": {"final": "final.wav"},
        "audio_url": f"/api/audio-files/songs/{_SONG_ID}/final.wav",
    }
    (song_dir / "metadata.json").write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")


def _parse_music21(payload: bytes, suffix: str):
    """把导出的字节写入临时文件并交给 music21 解析（回读一致性验证）。"""
    from music21 import converter

    with tempfile.TemporaryDirectory() as temp_dir:
        target = Path(temp_dir) / f"readback{suffix}"
        target.write_bytes(payload)
        return converter.parse(str(target))


def _melody_pitches(parsed) -> list[str]:
    """回读谱面的旋律音高序列（仅 note.Note，跳过 ChordSymbol 和弦声部）。"""
    from music21 import note as m21note

    return [
        str(item.pitch)
        for part in parsed.parts
        for item in part.recurse().getElementsByClass(m21note.Note)
    ]


# ---------------------------------------------------------------------------
# 草稿导出（MIDI / MusicXML 往返）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_export_draft_midi_roundtrip(client):
    created = await client.post("/api/music/drafts", json={"score": _SEED_SCORE})
    assert created.status_code == 200
    draft_id = created.json()["draft_id"]

    resp = await client.post(f"/api/music/drafts/{draft_id}/export", json={"format": "midi"})
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("audio/midi")
    assert "attachment" in resp.headers["content-disposition"]
    assert resp.content[:4] == b"MThd"

    parsed = _parse_music21(resp.content, ".mid")
    pitches = _melody_pitches(parsed)
    assert pitches == ["C4", "E4", "G4"]


@pytest.mark.asyncio
async def test_export_draft_musicxml_roundtrip(client):
    created = await client.post("/api/music/drafts", json={"score": _SEED_SCORE})
    draft_id = created.json()["draft_id"]

    resp = await client.post(
        f"/api/music/drafts/{draft_id}/export", json={"format": "musicxml"}
    )
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("application/vnd.recordare.musicxml")
    assert resp.content[:5] == b"<?xml"

    parsed = _parse_music21(resp.content, ".musicxml")
    pitches = _melody_pitches(parsed)
    assert pitches == ["C4", "E4", "G4"]


@pytest.mark.asyncio
async def test_export_draft_unknown_or_missing_song(client):
    assert (
        await client.post("/api/music/drafts/nope/export", json={"format": "midi"})
    ).status_code == 404

    created = await client.post("/api/music/drafts", json={"score": _SEED_SCORE})
    draft_id = created.json()["draft_id"]
    missing_song = await client.post(
        f"/api/music/drafts/{draft_id}/export", json={"format": "wav"}
    )
    assert missing_song.status_code == 400
    assert "song_id" in missing_song.json()["detail"]


@pytest.mark.asyncio
async def test_export_draft_midi_is_binary_not_json(client):
    """回归 P0-2：草稿导出是二进制附件流，content-type 为 audio/midi 且 body 非 JSON。"""
    created = await client.post("/api/music/drafts", json={"score": _SEED_SCORE})
    draft_id = created.json()["draft_id"]

    resp = await client.post(f"/api/music/drafts/{draft_id}/export", json={"format": "midi"})
    assert resp.status_code == 200
    assert resp.headers["content-type"].split(";")[0] == "audio/midi"
    assert resp.headers["content-disposition"].startswith("attachment;")
    assert resp.content[:4] == b"MThd"
    with pytest.raises(json.JSONDecodeError):
        json.loads(resp.text)


@pytest.mark.asyncio
async def test_export_draft_audio_without_song_id_chinese_hint(client):
    """回归 P0-2 附带：草稿 wav/mp3 无 song_id → 400 且文案为可读中文指引。"""
    created = await client.post("/api/music/drafts", json={"score": _SEED_SCORE})
    draft_id = created.json()["draft_id"]

    for fmt in ("wav", "mp3"):
        resp = await client.post(f"/api/music/drafts/{draft_id}/export", json={"format": fmt})
        assert resp.status_code == 400
        detail = resp.json()["detail"]
        assert "草稿不含音频" in detail
        assert "任务中心" in detail
        assert "song_id" in detail
        assert "music_sing" not in detail


@pytest.mark.asyncio
async def test_export_invalid_format(client):
    resp = await client.post("/api/music/drafts/whatever/export", json={"format": "pdf"})
    assert resp.status_code == 400
    assert "不支持的导出格式" in resp.json()["detail"]


# ---------------------------------------------------------------------------
# 歌曲导出（WAV / MIDI / MP3 条件）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_export_song_wav_stream(client, tmp_path):
    _write_song(Path(get_settings().music.songs_dir))
    resp = await client.get(f"/api/music/songs/{_SONG_ID}/export", params={"format": "wav"})
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "audio/wav"
    assert resp.content[:4] == b"RIFF"
    audio, sample_rate = sf.read(io.BytesIO(resp.content))
    assert sample_rate == 44100
    assert len(audio) == 44100


@pytest.mark.asyncio
async def test_export_song_wav_uses_file_response(client):
    """回归 P1 #1：歌曲 wav 走 `FileResponse`（响应对象不承载整文件字节）。"""
    _write_song(Path(get_settings().music.songs_dir))

    response = await exports.export_song(_SONG_ID, format="wav")
    assert isinstance(response, FileResponse)
    assert response.media_type == "audio/wav"
    # FileResponse 以路径流式下发，不再把整首成品塞进 response.body
    assert getattr(response, "body", b"") == b""
    assert Path(response.path).name == "final.wav"
    assert "attachment" in response.headers["content-disposition"]


def test_ffmpeg_timeout_reads_config(monkeypatch):
    """MP3 转码超时读配置 `audio_edit.mixdown_timeout_seconds`，非法值回退兜底。"""
    monkeypatch.setattr(get_settings().audio_edit, "mixdown_timeout_seconds", 42.0)
    assert exports.ffmpeg_timeout_seconds() == 42.0

    monkeypatch.setattr(get_settings().audio_edit, "mixdown_timeout_seconds", 0.0)
    assert exports.ffmpeg_timeout_seconds() == exports._DEFAULT_FFMPEG_TIMEOUT


def test_mp3_timeout_maps_504(monkeypatch, tmp_path):
    """回归 P1 #1：ffmpeg 超时映射 504（不再混同为 500）。"""
    monkeypatch.setattr(get_settings().audio_edit, "mixdown_timeout_seconds", 42.0)
    monkeypatch.setattr(exports, "ffmpeg_available", lambda: (True, "ffmpeg"))

    def _timeout(*args, **kwargs):
        assert kwargs.get("timeout") == 42.0
        raise subprocess.TimeoutExpired(cmd="ffmpeg", timeout=42.0)

    monkeypatch.setattr(exports.subprocess, "run", _timeout)
    wav_path = tmp_path / "final.wav"
    wav_path.write_bytes(b"RIFF")

    with pytest.raises(HTTPException) as excinfo:
        exports.convert_wav_to_mp3(wav_path, tmp_path / "export.mp3")
    assert excinfo.value.status_code == 504
    assert "超时" in str(excinfo.value.detail)


@pytest.mark.asyncio
async def test_export_song_midi_from_metadata(client):
    _write_song(Path(get_settings().music.songs_dir))
    resp = await client.get(f"/api/music/songs/{_SONG_ID}/export", params={"format": "midi"})
    assert resp.status_code == 200
    parsed = _parse_music21(resp.content, ".mid")
    assert _melody_pitches(parsed) == ["C4", "E4", "G4"]


@pytest.mark.asyncio
async def test_export_song_not_found_and_not_completed(client):
    missing = await client.get("/api/music/songs/no-such-song/export", params={"format": "wav"})
    assert missing.status_code == 404

    _write_song(Path(get_settings().music.songs_dir), status="running")
    resp = await client.get(f"/api/music/songs/{_SONG_ID}/export", params={"format": "wav"})
    assert resp.status_code == 409
    assert "尚未完成" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_export_mp3_requires_ffmpeg(client, monkeypatch):
    """ffmpeg 未配置 → 503 可读指引（MIDI/MusicXML/WAV 不受影响）。"""
    _write_song(Path(get_settings().music.songs_dir))
    resp = await client.get(f"/api/music/songs/{_SONG_ID}/export", params={"format": "mp3"})
    assert resp.status_code == 503
    detail = resp.json()["detail"]
    assert "MP3 导出不可用" in detail
    assert "MIDI/MusicXML/WAV" in detail


@pytest.mark.asyncio
async def test_export_mp3_with_real_ffmpeg(client, tmp_path, monkeypatch):
    """ffmpeg 可用时真实转码为 MP3（退出码 0 + 返回音频帧头）。"""
    # fixture 已把 ffmpeg_path 置空，这里显式指向仓库内 tools/ffmpeg 探测真实可用性
    monkeypatch.setattr(
        get_settings().audio_edit,
        "ffmpeg_path",
        str(Path(_PROJECT_DIR) / "tools" / "ffmpeg" / "bin" / "ffmpeg.exe"),
    )
    ready, _ = exports.ffmpeg_available()
    if not ready:
        pytest.skip("本机未安装 ffmpeg，跳过 MP3 真实转码用例")
    _write_song(Path(get_settings().music.songs_dir))
    resp = await client.get(f"/api/music/songs/{_SONG_ID}/export", params={"format": "mp3"})
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "audio/mpeg"
    assert resp.content[:3] in (b"ID3", b"\xff\xfb", b"\xff\xf3")


def test_get_song_pipeline_shared_singleton():
    """导出复用既有流水线单例（不重建注册表）。"""
    assert get_song_pipeline().__class__.__name__ == "SongPipelineService"
