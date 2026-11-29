"""T10 音频工程后端测试：项目 CRUD / schema 拒绝 / 资产上传 / mixdown / 防穿越。

覆盖：
- 工程 CRUD（创建/列表/读取/更新/删除；project.json 原子落盘、重启可恢复）
- 契约拒绝：未知字段、必填缺失、id 重复、素材引用缺失、trim_out < trim_in、非法 asset.path
- 素材上传：wav 元数据探测、扩展名白名单、大小上限、webm → wav 转换、song_id 登记
- mixdown：后台任务状态机、输出时长与 start 对齐、mute/solo、谱面轨、ffmpeg 失败回退
- 防穿越：非法 project_id / asset.path / 文件名，audio-files projects 类别越界 403
- 未知项目与未知任务统一 404
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pytest
import pytest_asyncio
import soundfile as sf
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

import workstation.api.projects as projects_api  # noqa: E402
from workstation.config import get_settings  # noqa: E402
from workstation.main import create_app  # noqa: E402
from workstation.projects import store as project_store  # noqa: E402

FFMPEG = str(Path(_PROJECT_DIR) / "tools" / "ffmpeg" / "bin" / "ffmpeg.exe")


# ---------------------------------------------------------------------------
# 工具
# ---------------------------------------------------------------------------


def _make_wav(path: Path, seconds: float = 1.0, amplitude: float = 0.5, freq: float = 440.0) -> Path:
    """生成 16bit 单声道正弦 WAV。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    sample_rate = 44100
    samples = np.arange(int(round(seconds * sample_rate))) / sample_rate
    data = (amplitude * np.sin(2 * np.pi * freq * samples)).astype(np.float32)
    sf.write(str(path), data, sample_rate, subtype="PCM_16")
    return path


def _read_audio(path: Path) -> tuple[np.ndarray, int]:
    data, sample_rate = sf.read(str(path), dtype="float64", always_2d=True)
    return data, int(sample_rate)


def _valid_track(track_id: str = "trk-1", clip_id: str = "clip-1", asset_id: str = "asset-1") -> dict:
    return {
        "id": track_id,
        "name": "人声",
        "type": "audio",
        "muted": False,
        "solo": False,
        "gain": 1.0,
        "clips": [
            {
                "id": clip_id,
                "asset_id": asset_id,
                "start": 0.0,
                "trim_in": 0.0,
                "trim_out": 1.0,
                "gain": 1.0,
                "fade_in": 0.0,
                "fade_out": 0.0,
            }
        ],
    }


async def _create_project(client: AsyncClient, **overrides) -> dict:
    payload = {"title": "测试工程", "sample_rate": 44100, "tracks": [], "assets": []}
    payload.update(overrides)
    resp = await client.post("/api/projects", json=payload)
    assert resp.status_code == 201, resp.text
    return resp.json()["project"]


async def _upload_wav(client: AsyncClient, project_id: str, source: Path, filename: str = "voice.wav"):
    content = source.read_bytes()
    return await client.post(
        f"/api/projects/{project_id}/assets",
        files={"file": (filename, content, "audio/wav")},
    )


async def _wait_task(client: AsyncClient, project_id: str, task_id: str, timeout: float = 20.0) -> dict:
    deadline = time.monotonic() + timeout
    while True:
        resp = await client.get(f"/api/projects/{project_id}/mixdown/{task_id}")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        if body["status"] in ("completed", "failed"):
            return body
        if time.monotonic() > deadline:
            raise TimeoutError(f"混音任务未收敛: {body}")
        await asyncio.sleep(0.05)


@pytest_asyncio.fixture
async def client(tmp_path, monkeypatch):
    """隔离工程根/歌曲根与混音任务注册表；在 create_app 上手动挂载 T10 router。"""
    settings = get_settings()
    projects_dir = tmp_path / "projects"
    songs_dir = tmp_path / "songs"
    monkeypatch.setattr(settings.projects, "data_dir", str(projects_dir))
    monkeypatch.setattr(settings.music, "songs_dir", str(songs_dir))
    monkeypatch.setattr(settings.audio_edit, "mixdown_timeout_seconds", 120.0)
    monkeypatch.setattr(projects_api, "_mixdown_tasks", {})
    monkeypatch.setattr(projects_api, "_mixdown_bg_tasks", {})

    app = create_app()
    app.include_router(projects_api.router, prefix="/api/projects", tags=["音频工程"])
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac


# ---------------------------------------------------------------------------
# CRUD
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_project_crud_roundtrip(client, tmp_path):
    """创建 → 列表/详情 → 更新 → 删除；project.json 原子落盘且无临时文件残留。"""
    project = await _create_project(client, title="工程A")
    project_id = project["id"]
    assert project["tracks"] == [] and project["assets"] == []
    assert project["created_at"] == project["updated_at"]

    resp = await client.get("/api/projects")
    assert resp.status_code == 200
    summaries = resp.json()["projects"]
    assert [item["id"] for item in summaries] == [project_id]
    assert summaries[0]["track_count"] == 0

    resp = await client.get(f"/api/projects/{project_id}")
    assert resp.status_code == 200
    assert resp.json()["project"]["title"] == "工程A"

    resp = await client.put(
        f"/api/projects/{project_id}",
        json={"title": "工程B", "tracks": [_valid_track()], "assets": [
            {
                "id": "asset-1",
                "filename": "voice.wav",
                "path": "assets/voice.wav",
                "duration": 1.0,
                "sample_rate": 44100,
                "channels": 1,
            }
        ]},
    )
    assert resp.status_code == 200, resp.text
    updated = resp.json()["project"]
    assert updated["title"] == "工程B"
    assert len(updated["tracks"]) == 1
    assert updated["updated_at"] >= project["updated_at"]

    project_file = tmp_path / "projects" / project_id / "project.json"
    assert project_file.is_file()
    assert not list(project_file.parent.glob("*.tmp"))

    resp = await client.delete(f"/api/projects/{project_id}")
    assert resp.status_code == 200
    assert resp.json()["id"] == project_id
    assert not (tmp_path / "projects" / project_id).exists()

    assert (await client.get(f"/api/projects/{project_id}")).status_code == 404
    assert (await client.get("/api/projects")).json()["projects"] == []


@pytest.mark.asyncio
async def test_project_create_rejects_schema_violations(client, tmp_path):
    """非法工程一律 400，且不落盘。"""
    invalid_payloads = [
        # 未知字段（additionalProperties=false）
        {"tracks": [{**_valid_track(), "unknown": "x"}], "assets": [_asset_entry()]},
        # clip 必填字段缺失
        {
            "tracks": [
                {
                    **_valid_track(),
                    "clips": [{k: v for k, v in _valid_track()["clips"][0].items() if k != "fade_out"}],
                }
            ],
            "assets": [_asset_entry()],
        },
        # sample_rate 低于契约下限
        {"sample_rate": 4000},
        # 轨道 id 重复
        {"tracks": [_valid_track(), _valid_track(track_id="trk-1", clip_id="clip-2")], "assets": [_asset_entry()]},
        # 片段引用不存在的素材
        {"tracks": [_valid_track(asset_id="missing")], "assets": []},
        # asset.path 路径穿越
        {"assets": [{**_asset_entry(), "path": "../escape.wav"}]},
    ]
    for payload in invalid_payloads:
        resp = await client.post("/api/projects", json=payload)
        # 请求体层校验（Pydantic）为 422，契约层校验（jsonschema）为 400，均为可读拒绝
        assert resp.status_code in (400, 422), (payload, resp.text)
        assert resp.json().get("detail")

    assert (tmp_path / "projects").exists() is False or list((tmp_path / "projects").iterdir()) == []


def _asset_entry(asset_id: str = "asset-1") -> dict:
    return {
        "id": asset_id,
        "filename": "voice.wav",
        "path": "assets/voice.wav",
        "duration": 1.0,
        "sample_rate": 44100,
        "channels": 1,
    }


@pytest.mark.asyncio
async def test_project_update_rejects_unknown_and_invalid(client):
    """PUT 未知字段 / 跨字段非法 / id 篡改均 400；合法局部补丁生效。"""
    project = await _create_project(client)
    project_id = project["id"]

    resp = await client.put(f"/api/projects/{project_id}", json={"unknown": 1})
    assert resp.status_code == 400
    assert "未知字段" in resp.json()["detail"]

    invalid_clip = _valid_track()["clips"][0]
    invalid_clip["trim_in"] = 2.0
    invalid_clip["trim_out"] = 1.0
    resp = await client.put(
        f"/api/projects/{project_id}",
        json={"tracks": [{**_valid_track(), "clips": [invalid_clip]}], "assets": [_asset_entry()]},
    )
    assert resp.status_code == 400
    assert "trim_out" in resp.json()["detail"]

    resp = await client.put(f"/api/projects/{project_id}", json={"id": "other-id"})
    assert resp.status_code == 400
    assert "禁止修改工程 id" in resp.json()["detail"]

    resp = await client.put(f"/api/projects/{project_id}", json={"title": "局部标题"})
    assert resp.status_code == 200
    assert resp.json()["project"]["title"] == "局部标题"


# ---------------------------------------------------------------------------
# P1 #63 乐观并发（revision / ETag / If-Match 412）
# ---------------------------------------------------------------------------


def _read_disk_project(tmp_path: Path, project_id: str) -> dict:
    path = tmp_path / "projects" / project_id / "project.json"
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.mark.asyncio
async def test_project_get_returns_revision_and_etag(client):
    """GET 详情带 revision 与 ETag；列表摘要同样带 revision。"""
    project = await _create_project(client, title="并发工程")
    project_id = project["id"]
    assert project["revision"] == 1

    resp = await client.get(f"/api/projects/{project_id}")
    assert resp.status_code == 200
    assert resp.json()["project"]["revision"] == 1
    assert resp.headers["etag"] == '"1"'

    resp = await client.get("/api/projects")
    assert resp.json()["projects"][0]["revision"] == 1


@pytest.mark.asyncio
async def test_project_put_with_matching_if_match_bumps_revision(client, tmp_path):
    """If-Match 匹配 → 保存成功，revision +1 并回新 ETag（落盘同步）。"""
    project = await _create_project(client)
    project_id = project["id"]

    resp = await client.put(
        f"/api/projects/{project_id}",
        json={"title": "窗口A"},
        headers={"If-Match": '"1"'},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["project"]["revision"] == 2
    assert resp.headers["etag"] == '"2"'

    # 不带引号的数字形式同样接受
    resp = await client.put(
        f"/api/projects/{project_id}",
        json={"title": "窗口A2"},
        headers={"If-Match": "2"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["project"]["revision"] == 3

    on_disk = _read_disk_project(tmp_path, project_id)
    assert on_disk["revision"] == 3
    assert on_disk["title"] == "窗口A2"


@pytest.mark.asyncio
async def test_project_put_stale_if_match_412_and_disk_unchanged(client, tmp_path):
    """If-Match 落后 → 412 PROJECT_CONFLICT，磁盘内容与 revision 均不变。"""
    project = await _create_project(client, title="原始")
    project_id = project["id"]
    resp = await client.put(
        f"/api/projects/{project_id}",
        json={"title": "窗口A"},
        headers={"If-Match": '"1"'},
    )
    assert resp.status_code == 200, resp.text

    resp = await client.put(
        f"/api/projects/{project_id}",
        json={"title": "窗口B"},
        headers={"If-Match": '"1"'},
    )
    assert resp.status_code == 412, resp.text
    detail = resp.json()["detail"]
    assert detail["code"] == "PROJECT_CONFLICT"
    assert detail["current_revision"] == 2
    assert detail["updated_at"]
    assert resp.headers.get("etag") is None

    on_disk = _read_disk_project(tmp_path, project_id)
    assert on_disk["title"] == "窗口A"
    assert on_disk["revision"] == 2


@pytest.mark.asyncio
async def test_project_put_without_if_match_keeps_overwrite_and_warns_once(client, caplog):
    """缺 If-Match：保持旧覆盖行为（revision 仍递增），同一工程只 warning 一次。"""
    project = await _create_project(client)
    project_id = project["id"]
    projects_api._IF_MATCH_MISSING_WARNED.clear()

    with caplog.at_level(logging.WARNING, logger="workstation.api.projects"):
        resp = await client.put(f"/api/projects/{project_id}", json={"title": "无头1"})
        assert resp.status_code == 200, resp.text
        resp = await client.put(f"/api/projects/{project_id}", json={"title": "无头2"})
        assert resp.status_code == 200, resp.text

    assert resp.json()["project"]["revision"] == 3
    warnings = [record for record in caplog.records if "If-Match" in record.getMessage()]
    assert len(warnings) == 1


@pytest.mark.asyncio
async def test_project_put_invalid_if_match_400(client, tmp_path):
    """If-Match 非数字 → 400 可读错误，不落盘。"""
    project = await _create_project(client, title="原始")
    project_id = project["id"]

    resp = await client.put(
        f"/api/projects/{project_id}",
        json={"title": "坏头"},
        headers={"If-Match": "abc"},
    )
    assert resp.status_code == 400, resp.text
    assert "If-Match" in resp.json()["detail"]

    on_disk = _read_disk_project(tmp_path, project_id)
    assert on_disk["title"] == "原始"
    assert on_disk["revision"] == 1


def test_legacy_project_file_without_revision_reads_as_one(tmp_path, monkeypatch):
    """1.0.0 旧文件缺 revision → 读盘按 1 补齐，但不写回磁盘。"""
    monkeypatch.setattr(get_settings().projects, "data_dir", str(tmp_path / "projects"))
    project_id = "legacy-1"
    directory = tmp_path / "projects" / project_id
    directory.mkdir(parents=True)
    legacy = {
        "id": project_id,
        "title": "旧工程",
        "sample_rate": 44100,
        "created_at": "2026-11-01T00:00:00+08:00",
        "updated_at": "2026-11-01T00:00:00+08:00",
        "tracks": [],
        "assets": [],
    }
    (directory / "project.json").write_text(
        json.dumps(legacy, ensure_ascii=False), encoding="utf-8"
    )

    project = project_store.get_project(project_id)
    assert project["revision"] == 1
    assert [item["revision"] for item in project_store.list_projects()] == [1]
    assert "revision" not in _read_disk_project(tmp_path, project_id)


# ---------------------------------------------------------------------------
# 素材上传
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_asset_upload_wav_and_play(client, tmp_path):
    """wav 上传：元数据入库、落盘 assets/、audio_url 可播放。"""
    project = await _create_project(client)
    project_id = project["id"]
    source = _make_wav(tmp_path / "src" / "voice.wav", seconds=1.0)

    resp = await _upload_wav(client, project_id, source)
    assert resp.status_code == 201, resp.text
    body = resp.json()
    asset = body["asset"]
    assert asset["path"].startswith("assets/")
    assert asset["duration"] == pytest.approx(1.0, abs=0.01)
    assert asset["sample_rate"] == 44100
    assert asset["channels"] == 1
    assert body["audio_url"] == f"/api/audio-files/projects/{project_id}/{asset['path']}"

    stored = tmp_path / "projects" / project_id / asset["path"]
    assert stored.is_file()

    resp = await client.get(body["audio_url"])
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "audio/wav"

    detail = await client.get(f"/api/projects/{project_id}")
    assert [item["id"] for item in detail.json()["project"]["assets"]] == [asset["id"]]


@pytest.mark.asyncio
async def test_asset_upload_rejects_bad_extension_and_size(client, tmp_path, monkeypatch):
    """扩展名白名单与大小上限：非法上传不登记素材。"""
    project = await _create_project(client)
    project_id = project["id"]

    resp = await client.post(
        f"/api/projects/{project_id}/assets",
        files={"file": ("note.txt", b"hello", "text/plain")},
    )
    assert resp.status_code == 400
    assert "不支持" in resp.json()["detail"]

    monkeypatch.setattr(get_settings().audio_edit, "max_upload_mb", 1)
    big = _make_wav(tmp_path / "src" / "big.wav", seconds=1.0)
    oversized = big.read_bytes() + b"\x00" * (1024 * 1024 + 1024)
    resp = await client.post(
        f"/api/projects/{project_id}/assets",
        files={"file": ("big.wav", oversized, "audio/wav")},
    )
    assert resp.status_code == 400
    assert "文件过大" in resp.json()["detail"]

    detail = await client.get(f"/api/projects/{project_id}")
    assert detail.json()["project"]["assets"] == []
    assert list((tmp_path / "projects" / project_id / "assets").glob("*")) == []


@pytest.mark.asyncio
async def test_asset_upload_converts_webm_to_wav(client, tmp_path):
    """webm/opus 录制格式经 ffmpeg 转 wav 后登记。"""
    project = await _create_project(client)
    project_id = project["id"]
    source = _make_wav(tmp_path / "src" / "rec.wav", seconds=1.0)
    webm = tmp_path / "src" / "rec.webm"
    result = subprocess.run(
        [FFMPEG, "-hide_banner", "-nostdin", "-y", "-loglevel", "error",
         "-i", str(source), "-c:a", "libopus", "-b:a", "96k", "-ar", "48000", str(webm)],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0 or not webm.is_file():
        pytest.skip(f"ffmpeg libopus 不可用: {result.stderr[-300:]}")

    resp = await client.post(
        f"/api/projects/{project_id}/assets",
        files={"file": ("rec.webm", webm.read_bytes(), "audio/webm")},
    )
    assert resp.status_code == 201, resp.text
    asset = resp.json()["asset"]
    assert asset["path"].endswith(".wav")
    assert asset["filename"] == "rec.webm"
    assert asset["duration"] == pytest.approx(1.0, abs=0.05)
    stored = tmp_path / "projects" / project_id / asset["path"]
    assert stored.is_file()


@pytest.mark.asyncio
async def test_asset_upload_song_id_registers_final_wav(client, tmp_path):
    """song_id 登记已合成歌曲 final.wav 为素材（谱面轨可直接引用）。"""
    project = await _create_project(client)
    project_id = project["id"]
    song_id = "song-1"
    final = _make_wav(tmp_path / "songs" / song_id / "final.wav", seconds=0.8)
    assert final.is_file()

    resp = await client.post(
        f"/api/projects/{project_id}/assets",
        data={"song_id": song_id},
    )
    assert resp.status_code == 201, resp.text
    asset = resp.json()["asset"]
    assert asset["path"] == f"assets/song_{song_id}.wav"
    assert asset["duration"] == pytest.approx(0.8, abs=0.01)
    assert (tmp_path / "projects" / project_id / asset["path"]).is_file()

    # 重复登记幂等（不新增素材）
    resp = await client.post(f"/api/projects/{project_id}/assets", data={"song_id": song_id})
    assert resp.status_code == 201
    detail = await client.get(f"/api/projects/{project_id}")
    assert len(detail.json()["project"]["assets"]) == 1


@pytest.mark.asyncio
async def test_asset_upload_requires_file_or_song(client):
    """既无 file 也无 song_id → 400。"""
    project = await _create_project(client)
    resp = await client.post(f"/api/projects/{project['id']}/assets")
    assert resp.status_code == 400


# ---------------------------------------------------------------------------
# mixdown
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_mixdown_duration_and_alignment(client, tmp_path):
    """mixdown 输出时长 = start + (trim_out - trim_in)，start 之前为静音。"""
    project = await _create_project(client)
    project_id = project["id"]
    source = _make_wav(tmp_path / "src" / "a.wav", seconds=1.0, amplitude=0.5)
    resp = await _upload_wav(client, project_id, source)
    assert resp.status_code == 201
    asset_id = resp.json()["asset"]["id"]

    clip = {
        "id": "clip-1",
        "asset_id": asset_id,
        "start": 0.4,
        "trim_in": 0.0,
        "trim_out": 0.3,
        "gain": 1.0,
        "fade_in": 0.0,
        "fade_out": 0.0,
    }
    resp = await client.put(
        f"/api/projects/{project_id}",
        json={"tracks": [{"id": "trk-1", "name": "v", "type": "audio", "muted": False,
                          "solo": False, "gain": 1.0, "clips": [clip]}]},
    )
    assert resp.status_code == 200

    resp = await client.post(f"/api/projects/{project_id}/mixdown", json={})
    assert resp.status_code == 202
    task_id = resp.json()["task_id"]

    task = await _wait_task(client, project_id, task_id)
    assert task["status"] == "completed"
    assert task["stage"] == "done"
    assert task["progress"] == 1.0
    assert task["error"] is None
    assert task["audio_url"] == f"/api/audio-files/projects/{project_id}/mixdowns/{task_id}.wav"

    resp = await client.get(task["audio_url"])
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "audio/wav"

    mixdown_path = tmp_path / "projects" / project_id / "mixdowns" / f"{task_id}.wav"
    data, sample_rate = _read_audio(mixdown_path)
    duration = data.shape[0] / sample_rate
    assert sample_rate == 44100
    assert duration == pytest.approx(0.7, abs=0.02)

    mono = data.mean(axis=1)
    before = mono[: int(0.35 * sample_rate)]
    after = mono[int(0.45 * sample_rate): int(0.65 * sample_rate)]
    assert np.max(np.abs(before)) < 0.001
    assert np.sqrt(np.mean(after ** 2)) > 0.05


@pytest.mark.asyncio
async def test_mixdown_fade_in_out(client, tmp_path):
    """淡入淡出作用于片段内部：首尾振幅低于中段。"""
    project = await _create_project(client)
    project_id = project["id"]
    source = _make_wav(tmp_path / "src" / "fade.wav", seconds=1.0, amplitude=0.5)
    resp = await _upload_wav(client, project_id, source)
    asset_id = resp.json()["asset"]["id"]

    clip = {
        "id": "clip-1",
        "asset_id": asset_id,
        "start": 0.0,
        "trim_in": 0.0,
        "trim_out": 0.5,
        "gain": 1.0,
        "fade_in": 0.1,
        "fade_out": 0.1,
    }
    await client.put(
        f"/api/projects/{project_id}",
        json={"tracks": [{"id": "trk-1", "name": "v", "type": "audio", "muted": False,
                          "solo": False, "gain": 1.0, "clips": [clip]}]},
    )
    resp = await client.post(f"/api/projects/{project_id}/mixdown", json={})
    task = await _wait_task(client, project_id, resp.json()["task_id"])
    assert task["status"] == "completed"

    data, sample_rate = _read_audio(
        tmp_path / "projects" / project_id / "mixdowns" / f"{task['task_id']}.wav"
    )
    mono = data.mean(axis=1)
    head = np.sqrt(np.mean(mono[: int(0.02 * sample_rate)] ** 2))
    middle = np.sqrt(np.mean(mono[int(0.2 * sample_rate): int(0.3 * sample_rate)] ** 2))
    tail = np.sqrt(np.mean(mono[-int(0.02 * sample_rate):] ** 2))
    assert head < middle * 0.5
    assert tail < middle * 0.5


@pytest.mark.asyncio
async def test_mixdown_mute_and_solo(client, tmp_path):
    """muted 轨不参与；存在 solo 轨时仅混 solo 轨。"""
    project = await _create_project(client)
    project_id = project["id"]
    first = await _upload_wav(client, project_id, _make_wav(tmp_path / "src" / "one.wav", 1.0))
    second = await _upload_wav(client, project_id, _make_wav(tmp_path / "src" / "two.wav", 0.5))
    first_asset = first.json()["asset"]["id"]
    second_asset = second.json()["asset"]["id"]

    def track(track_id: str, asset_id: str, duration: float, *, muted=False, solo=False):
        return {
            "id": track_id,
            "name": track_id,
            "type": "audio",
            "muted": muted,
            "solo": solo,
            "gain": 1.0,
            "clips": [{
                "id": f"clip-{track_id}",
                "asset_id": asset_id,
                "start": 0.0,
                "trim_in": 0.0,
                "trim_out": duration,
                "gain": 1.0,
                "fade_in": 0.0,
                "fade_out": 0.0,
            }],
        }

    # muted 短轨不参与 → 时长取长轨 1.0s
    await client.put(
        f"/api/projects/{project_id}",
        json={"tracks": [
            track("trk-1", first_asset, 1.0),
            track("trk-2", second_asset, 0.5, muted=True),
        ]},
    )
    resp = await client.post(f"/api/projects/{project_id}/mixdown", json={})
    task = await _wait_task(client, project_id, resp.json()["task_id"])
    assert task["status"] == "completed"
    assert task["duration"] == pytest.approx(1.0, abs=0.02)

    # solo 短轨独占 → 时长 0.5s
    await client.put(
        f"/api/projects/{project_id}",
        json={"tracks": [
            track("trk-1", first_asset, 1.0),
            track("trk-2", second_asset, 0.5, solo=True),
        ]},
    )
    resp = await client.post(f"/api/projects/{project_id}/mixdown", json={})
    task = await _wait_task(client, project_id, resp.json()["task_id"])
    assert task["status"] == "completed"
    assert task["duration"] == pytest.approx(0.5, abs=0.02)


@pytest.mark.asyncio
async def test_mixdown_score_track_uses_song_final(client, tmp_path):
    """谱面轨（type=score）以已合成 song 的 final.wav 作为素材参与混音。"""
    project = await _create_project(client)
    project_id = project["id"]
    song_id = "song-score"
    final = _make_wav(tmp_path / "songs" / song_id / "final.wav", seconds=0.8)
    assert final.is_file()

    resp = await client.post(f"/api/projects/{project_id}/assets", data={"song_id": song_id})
    asset_id = resp.json()["asset"]["id"]
    clip = {
        "id": "clip-score",
        "asset_id": asset_id,
        "start": 0.2,
        "trim_in": 0.0,
        "trim_out": 0.6,
        "gain": 1.0,
        "fade_in": 0.0,
        "fade_out": 0.0,
    }
    await client.put(
        f"/api/projects/{project_id}",
        json={"tracks": [{"id": "score-1", "name": "谱面", "type": "score", "muted": False,
                          "solo": False, "gain": 1.0, "clips": [clip]}]},
    )
    resp = await client.post(f"/api/projects/{project_id}/mixdown", json={})
    task = await _wait_task(client, project_id, resp.json()["task_id"])
    assert task["status"] == "completed"
    assert task["duration"] == pytest.approx(0.8, abs=0.02)
    assert task["engine"] in ("ffmpeg", "numpy")


@pytest.mark.asyncio
async def test_mixdown_falls_back_when_ffmpeg_missing(client, tmp_path, monkeypatch):
    """ffmpeg 不可用时回退 numpy/soundfile，仍产出正确时长。"""
    project = await _create_project(client)
    project_id = project["id"]
    source = _make_wav(tmp_path / "src" / "fallback.wav", seconds=1.0)
    resp = await _upload_wav(client, project_id, source)
    asset_id = resp.json()["asset"]["id"]

    clip = {
        "id": "clip-1",
        "asset_id": asset_id,
        "start": 0.0,
        "trim_in": 0.0,
        "trim_out": 0.6,
        "gain": 1.0,
        "fade_in": 0.0,
        "fade_out": 0.0,
    }
    await client.put(
        f"/api/projects/{project_id}",
        json={"tracks": [{"id": "trk-1", "name": "v", "type": "audio", "muted": False,
                          "solo": False, "gain": 1.0, "clips": [clip]}]},
    )
    monkeypatch.setattr(get_settings().audio_edit, "ffmpeg_path", str(tmp_path / "nope.exe"))

    resp = await client.post(f"/api/projects/{project_id}/mixdown", json={})
    task = await _wait_task(client, project_id, resp.json()["task_id"])
    assert task["status"] == "completed"
    assert task["engine"] == "numpy"
    assert task["duration"] == pytest.approx(0.6, abs=0.02)

    data, sample_rate = _read_audio(
        tmp_path / "projects" / project_id / "mixdowns" / f"{task['task_id']}.wav"
    )
    assert data.shape[0] / sample_rate == pytest.approx(0.6, abs=0.02)


@pytest.mark.asyncio
async def test_mixdown_empty_project_rejected(client):
    """无有效片段 → 400，不产生任务。"""
    project = await _create_project(client)
    resp = await client.post(f"/api/projects/{project['id']}/mixdown", json={})
    assert resp.status_code == 400
    assert "没有可混音" in resp.json()["detail"]
    assert projects_api._mixdown_tasks == {}


# ---------------------------------------------------------------------------
# 防穿越与 404
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_unknown_project_and_task_404(client):
    """未知工程（CRUD/资产/混音）与未知任务统一 404。"""
    assert (await client.get("/api/projects/missing")).status_code == 404
    assert (await client.put("/api/projects/missing", json={"title": "x"})).status_code == 404
    assert (await client.delete("/api/projects/missing")).status_code == 404
    assert (
        await client.post("/api/projects/missing/assets", files={"file": ("a.wav", b"RIFF", "audio/wav")})
    ).status_code == 404
    assert (await client.post("/api/projects/missing/mixdown", json={})).status_code == 404

    project = await _create_project(client)
    assert (
        await client.get(f"/api/projects/{project['id']}/mixdown/not-a-task")
    ).status_code == 404


@pytest.mark.asyncio
async def test_project_id_and_asset_path_traversal(client, tmp_path):
    """project_id / asset.path / 上传文件名均不能逃出受控目录。"""
    # 非法 project_id → 404（不泄露目录信息）
    resp = await client.get("/api/projects/%2E%2E%2Fsecret")
    assert resp.status_code == 404

    # 上传文件名带 ..：服务端重生成存储名，落盘仍在 assets/ 内
    project = await _create_project(client)
    project_id = project["id"]
    source = _make_wav(tmp_path / "src" / "trav.wav", seconds=0.2)
    resp = await _upload_wav(client, project_id, source, filename="../../evil.wav")
    assert resp.status_code == 201
    asset = resp.json()["asset"]
    assert asset["filename"] == "../../evil.wav"
    assert ".." not in asset["path"]
    stored = tmp_path / "projects" / project_id / asset["path"]
    assert stored.is_file() and stored.is_relative_to(tmp_path / "projects" / project_id / "assets")

    # asset.path 穿越 → PUT 400
    resp = await client.put(
        f"/api/projects/{project_id}",
        json={"assets": [{**_asset_entry(), "path": "../../outside.wav"}]},
    )
    assert resp.status_code == 400
    assert "path 非法" in resp.json()["detail"]

    # audio-files projects 类别：解析后路径必须位于工程根内
    secret = tmp_path / "secret.wav"
    secret.write_bytes(b"RIFF-secret")
    resp = await client.get("/api/audio-files/projects/%2E%2E%2Fsecret.wav")
    assert resp.status_code == 403
