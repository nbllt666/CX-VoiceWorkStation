"""
协议状态端点测试（T2：/api/protocols/status、/api/settings/status、/api/audio-files/{category}）

覆盖：
- protocols/status：CXFC plugin_id/running/server_url + MCP enabled/endpoint/
  protocol_version/tools_count
- settings/status：监听参数（单 worker/CORS）、外部路径可达布尔、能力开关，且无密钥字段
- audio-files 列表：songs/svc-results/duet/projects 四类；name/size/mtime/url；
  未知类别 404；与既有 /api/audio-files/{category}/{filename} 文件路由不冲突
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.config import get_settings  # noqa: E402
from workstation.main import create_app  # noqa: E402
import workstation.api.protocol_status as protocol_status  # noqa: E402


@pytest_asyncio.fixture
async def client(tmp_path, monkeypatch):
    """隔离客户端：四类受控目录全部落 tmp_path。"""
    settings = get_settings()
    songs_dir = tmp_path / "songs"
    svc_dir = tmp_path / "svc-results"
    projects_dir = tmp_path / "projects"
    monkeypatch.setattr(settings.music, "songs_dir", str(songs_dir))
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(svc_dir))
    monkeypatch.setattr(settings.projects, "data_dir", str(projects_dir))
    monkeypatch.setattr(protocol_status, "DUET_DIR", tmp_path / "duet")
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c, {
            "songs": songs_dir,
            "svc-results": svc_dir,
            "duet": tmp_path / "duet",
            "projects": projects_dir,
        }


@pytest.mark.asyncio
async def test_protocols_status(client):
    """CXFC 注册态 + MCP 配置（未注册时 plugin_id=None、running=False）。"""
    c, _ = client
    resp = await c.get("/api/protocols/status")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "success"
    cxfc = body["cxfc"]
    assert cxfc["plugin_id"] is None
    assert cxfc["running"] is False
    assert cxfc["server_url"] == get_settings().cxfc.server_url
    assert cxfc["enabled"] is True
    mcp = body["mcp"]
    assert mcp["enabled"] is True
    assert mcp["endpoint"] == "/mcp"
    assert mcp["protocol_version"] == get_settings().mcp.protocol_version
    assert mcp["tools_count"] == 18  # mcp.tool_scope 默认 full


@pytest.mark.asyncio
async def test_settings_status(client):
    """监听参数 + 外部路径可达布尔 + 能力开关；响应中不含密钥字段。"""
    c, _ = client
    resp = await c.get("/api/settings/status")
    assert resp.status_code == 200
    body = resp.json()
    settings = get_settings()

    server = body["server"]
    assert server["host"] == settings.server.host
    assert server["port"] == settings.server.port
    assert server["workers"] == 1
    assert isinstance(server["cors_origins"], list)
    assert server["cors_origins"] == list(settings.server.cors_origins)

    paths = body["external_paths"]
    for name in (
        "models_dir",
        "so_vits_svc_dir",
        "diffsinger_dir",
        "training_data_dir",
        "ffmpeg_path",
        "demucs_engine_dir",
        "audiosep_engine_dir",
    ):
        entry = paths[name]
        assert isinstance(entry["path"], str) and entry["path"]
        assert isinstance(entry["exists"], bool)

    features = body["features"]
    assert features["singing_engine"] == settings.music.singing_engine
    assert features["separation_enabled"] is bool(settings.separation.enabled)
    assert features["cxfc_enabled"] is bool(settings.cxfc.enabled)
    assert features["mcp_enabled"] is bool(settings.mcp.enabled)
    assert "projects_enabled" in features and "audio_edit_enabled" in features

    serialized = json.dumps(body, ensure_ascii=False).lower()
    for secret_key in ("api_key", "apikey", "password", "secret", "token"):
        assert secret_key not in serialized


@pytest.mark.asyncio
async def test_audio_files_list_all_categories(client):
    """四类目录均被列举：name/size/mtime/url 由服务端生成。"""
    c, dirs = client
    for category, relative in (
        ("songs", "song-1/final.wav"),
        ("svc-results", "converted_voice.wav"),
        ("duet", "task-1/final.wav"),
        ("projects", "proj-1/mixdown.wav"),
    ):
        path = dirs[category] / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"RIFF" + category.encode("ascii"))

    for category, relative in (
        ("songs", "song-1/final.wav"),
        ("svc-results", "converted_voice.wav"),
        ("duet", "task-1/final.wav"),
        ("projects", "proj-1/mixdown.wav"),
    ):
        resp = await c.get(f"/api/audio-files/{category}")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "success"
        assert body["category"] == category
        files = body["files"]
        assert [f["name"] for f in files] == [relative]
        entry = files[0]
        assert entry["size"] > 0
        assert isinstance(entry["mtime"], str) and entry["mtime"]
        assert entry["url"] == f"/api/audio-files/{category}/{relative}"


@pytest.mark.asyncio
async def test_audio_files_unknown_category_404(client):
    """未知类别 → 404 可读错误。"""
    c, _ = client
    resp = await c.get("/api/audio-files/unknown")
    assert resp.status_code == 404
    assert "未知音频类别" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_audio_files_empty_directory(client):
    """目录不存在 → 空列表（不报错）。"""
    c, _ = client
    resp = await c.get("/api/audio-files/projects")
    assert resp.status_code == 200
    assert resp.json()["files"] == []


@pytest.mark.asyncio
async def test_audio_file_serving_route_still_works(client):
    """既有 /api/audio-files/{category}/{filename} 文件路由不被新列表路由遮蔽。"""
    c, dirs = client
    wav_path = dirs["songs"] / "song-2" / "final.wav"
    wav_path.parent.mkdir(parents=True, exist_ok=True)
    wav_path.write_bytes(b"RIFF-fake-wav")

    resp = await c.get("/api/audio-files/songs/song-2/final.wav")
    assert resp.status_code == 200
    assert resp.content[:4] == b"RIFF"
