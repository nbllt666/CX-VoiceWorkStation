"""音色库后端测试（Task 4）。

覆盖：
- 建卡：上传 → 归一化 ref.wav/preview.wav/meta.json + index.json；音高误差 < 1 半音
- 质量分：纯函数扣分项与区间
- 越界：时长过短/过长 400；符号链接 400；非法 id 400
- 导入导出：.cxvoice 往返（id 冲突 → 新 id + derived_from；无冲突 → 保留 id）
- A/B：未就绪引擎可读 503；同引擎/未知引擎 400
- 列表性能：100 卡 fixture < 50ms
"""
from __future__ import annotations

import asyncio
import io
import json
import time
import zipfile
from pathlib import Path

from types import SimpleNamespace

import numpy as np
import pytest
import pytest_asyncio
import soundfile as sf
from httpx import ASGITransport, AsyncClient

from workstation.config import get_settings
from workstation.main import create_app
from workstation.services.svc import registry
from workstation.services.svc.base import SvcResult
from workstation.services.voice_refs import abtest, analyze, quality, recommend, store


def _write_sine(
    path: Path,
    freq_hz: float = 440.0,
    seconds: float = 9.0,
    sample_rate: int = 44100,
    amplitude: float = 0.5,
) -> Path:
    """写 16-bit PCM 正弦波（纯音，pyin 可稳定提取 F0）。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    t = np.arange(int(seconds * sample_rate)) / float(sample_rate)
    y = (amplitude * np.sin(2.0 * np.pi * freq_hz * t)).astype(np.float32)
    sf.write(str(path), y, sample_rate, subtype="PCM_16")
    return path


@pytest.fixture
def voice_env(tmp_path, monkeypatch):
    """隔离音色库/输入目录，避免污染真实 data/voice_refs。"""
    settings = get_settings()
    root = tmp_path / "data" / "voice_refs"
    input_dir = tmp_path / "data" / "input"
    songs_dir = tmp_path / "data" / "songs"
    monkeypatch.setattr(settings.voice_library, "data_dir", str(root))
    monkeypatch.setattr(settings.audio_upload, "input_dir", str(input_dir))
    monkeypatch.setattr(settings.music, "songs_dir", str(songs_dir))
    input_dir.mkdir(parents=True, exist_ok=True)
    registry.invalidate_readiness()
    yield root
    registry.invalidate_readiness()


@pytest_asyncio.fixture
async def client(voice_env):
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as http:
        yield http


def _wav_bytes(path: Path) -> bytes:
    return path.read_bytes()


# ---------------------------------------------------------------------------
# 建卡 + 分析
# ---------------------------------------------------------------------------


def test_create_card_normalizes_and_indexes(voice_env):
    source = _write_sine(voice_env.parent / "input" / "a4.wav", freq_hz=440.0, seconds=9.0)
    meta = store.create_card("A4 测试", source, tags=["男声", "测试"], rating=4)

    card_dir = voice_env / meta["id"]
    assert (card_dir / "ref.wav").is_file()
    assert (card_dir / "preview.wav").is_file()
    assert (card_dir / "meta.json").is_file()
    assert meta["schema_version"] == "1.0.0"
    assert meta["audio"]["path"] == "ref.wav"
    assert meta["audio"]["preview_path"] == "preview.wav"
    assert meta["audio"]["sample_rate"] == 44100
    assert meta["audio"]["channels"] == 1
    assert meta["audio"]["bit_depth"] == 16
    assert 8.0 <= meta["audio"]["duration_seconds"] <= 60.0
    assert meta["tags"] == ["男声", "测试"]
    assert meta["rating"] == 4
    assert set(meta["compatible_engines"]) == {"sovits_svc", "seedvc", "yingmusic"}

    index_payload = json.loads((voice_env / "index.json").read_text(encoding="utf-8"))
    assert index_payload["version"] == "1.0.0"
    assert [item["id"] for item in index_payload["cards"]] == [meta["id"]]
    summary = index_payload["cards"][0]
    assert set(summary) >= {"id", "name", "tags", "quality", "pitch", "engines", "created_at"}

    # 归一化文件规格
    info = sf.info(str(card_dir / "ref.wav"))
    assert (info.samplerate, info.channels, info.subtype) == (44100, 1, "PCM_16")
    preview_info = sf.info(str(card_dir / "preview.wav"))
    assert 3.0 <= preview_info.duration <= 5.0


def test_pitch_analysis_error_below_one_semitone(voice_env):
    source = _write_sine(voice_env.parent / "input" / "a4.wav", freq_hz=440.0, seconds=9.0)
    meta = store.create_card("音高准确度", source)
    median_hz = meta["pitch"]["median_hz"]
    median_midi = analyze.hz_to_midi(median_hz)
    assert abs(median_midi - 69.0) < 1.0, f"440Hz 分析误差过大: {median_midi}"

    # 归一化后的 ref.wav 可直接被 vocal_analysis 复用
    profile = analyze.analyze_reference(store.resolve_path(meta["id"]))
    assert abs(analyze.hz_to_midi(profile.pitch["median_hz"]) - 69.0) < 1.0
    assert 0.0 < profile.pitch["voiced_ratio"] <= 1.0


def test_quality_range_and_issues(voice_env):
    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    meta = store.create_card("质量分", source)
    assert 0 <= meta["quality"]["score"] <= 100
    assert isinstance(meta["quality"]["issues"], list)


# ---------------------------------------------------------------------------
# 纯函数：质量分 / 推荐
# ---------------------------------------------------------------------------


def test_quality_all_penalties():
    result = quality.evaluate(
        {
            "duration_seconds": 9.0,
            "clip_ratio": 0.01,
            "silence_ratio": 0.5,
            "pitch": {
                "median_hz": 440.0,
                "p10_hz": 440.0,
                "p90_hz": 466.16,
                "voiced_ratio": 0.2,
            },
            "f0_segment_std": 4.0,
        },
        min_duration_seconds=8.0,
    )
    assert 0 <= result["score"] <= 100
    assert result["score"] < 40
    joined = " | ".join(result["issues"])
    assert "过短" in joined
    assert "削波" in joined
    assert "静音过多" in joined
    assert "音域过窄" in joined
    assert "F0 不稳" in joined


def test_quality_good_audio_scores_100():
    result = quality.evaluate(
        {
            "duration_seconds": 20.0,
            "clip_ratio": 0.0,
            "silence_ratio": 0.05,
            "pitch": {
                "median_hz": 261.63,
                "p10_hz": 130.81,
                "p90_hz": 523.25,
                "voiced_ratio": 0.8,
            },
            "f0_segment_std": 0.5,
        }
    )
    assert result == {"score": 100.0, "issues": []}


def test_recommend_transpose_and_engine_order():
    pitch = {"median_hz": 261.63, "p10_hz": 130.81, "p90_hz": 523.25}
    result = recommend.recommend(pitch, 55.0, 79.0)
    assert result["best"]["transpose"] == 7
    assert [item["engine"] for item in result["suggestions"]] == [
        "sovits_svc",
        "seedvc",
        "yingmusic",
    ]
    assert result["suggestions"][0]["range_distance_semitones"] == 0.0


def test_recommend_clamps_transpose():
    pitch = {"median_hz": 261.63, "p10_hz": 130.81, "p90_hz": 523.25}
    result = recommend.recommend(pitch, 80.0, 90.0, max_transpose=12)
    assert result["best"]["transpose"] == 12
    assert result["best"]["range_distance_semitones"] == pytest.approx(8.0, abs=0.2)


# ---------------------------------------------------------------------------
# 越界 / 安全
# ---------------------------------------------------------------------------


def test_reject_too_short_audio_400(voice_env):
    source = _write_sine(voice_env.parent / "input" / "short.wav", seconds=5.0)
    with pytest.raises(store.VoiceRefError) as caught:
        store.create_card("过短", source)
    assert caught.value.status_code == 400
    assert "过短" in caught.value.message
    index_file = voice_env / "index.json"
    if index_file.is_file():
        cards = json.loads(index_file.read_text(encoding="utf-8"))["cards"]
        assert cards == []


def test_reject_too_long_audio_400(voice_env):
    source = _write_sine(
        voice_env.parent / "input" / "long.wav", seconds=61.0, sample_rate=8000
    )
    with pytest.raises(store.VoiceRefError) as caught:
        store.create_card("过长", source)
    assert caught.value.status_code == 400
    assert "过长" in caught.value.message


def test_reject_invalid_id(voice_env):
    with pytest.raises(store.VoiceRefError) as caught:
        store.get_card("../escape")
    assert caught.value.status_code == 400


@pytest.mark.asyncio
async def test_reject_symlink_card_dir(voice_env, client, monkeypatch):
    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    meta = store.create_card("符号链接", source)
    link = voice_env / "vr_symlink"
    try:
        link.symlink_to(voice_env / meta["id"], target_is_directory=True)
    except (OSError, NotImplementedError):
        # Windows 非开发者模式默认禁止创建符号链接：改用确定性注入覆盖拒绝分支
        monkeypatch.setattr(Path, "is_symlink", lambda self: self.name == "vr_symlink")

    with pytest.raises(store.VoiceRefError) as caught:
        store.get_card("vr_symlink")
    assert caught.value.status_code == 400

    response = await client.get("/api/voice-refs/vr_symlink")
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_api_create_and_reject_short(client, voice_env):
    good = _write_sine(voice_env.parent / "input" / "good.wav")
    response = await client.post(
        "/api/voice-refs",
        files={"file": ("good.wav", _wav_bytes(good), "audio/wav")},
        data={"name": "上传音色", "tags": "男声,朗读", "rating": "3"},
    )
    assert response.status_code == 201, response.text
    card = response.json()["card"]
    assert card["name"] == "上传音色"
    assert card["tags"] == ["男声", "朗读"]
    assert card["rating"] == 3

    short = _write_sine(voice_env.parent / "input" / "short.wav", seconds=5.0)
    rejected = await client.post(
        "/api/voice-refs",
        files={"file": ("short.wav", _wav_bytes(short), "audio/wav")},
        data={"name": "过短"},
    )
    assert rejected.status_code == 400
    assert "过短" in rejected.json()["detail"]


@pytest.mark.asyncio
async def test_api_list_get_delete(client, voice_env):
    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    card = store.create_card("CRUD", source)

    listed = await client.get("/api/voice-refs")
    assert listed.status_code == 200
    assert [item["id"] for item in listed.json()["items"]] == [card["id"]]

    fetched = await client.get(f"/api/voice-refs/{card['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["card"]["id"] == card["id"]

    deleted = await client.delete(f"/api/voice-refs/{card['id']}")
    assert deleted.status_code == 200
    assert not (voice_env / card["id"]).exists()
    assert json.loads((voice_env / "index.json").read_text(encoding="utf-8"))["cards"] == []

    missing = await client.get(f"/api/voice-refs/{card['id']}")
    assert missing.status_code == 404


@pytest.mark.asyncio
async def test_api_preview_returns_audio_and_unknown_404(client, voice_env):
    source = _write_sine(voice_env.parent / "input" / "preview.wav")
    card = store.create_card("试听", source)

    preview = await client.get(f"/api/voice-refs/{card['id']}/preview")
    assert preview.status_code == 200, preview.text
    assert preview.headers["content-type"].startswith("audio/wav")

    missing = await client.get("/api/voice-refs/vr_missing_preview/preview")
    assert missing.status_code == 404


# ---------------------------------------------------------------------------
# 导入导出
# ---------------------------------------------------------------------------


def test_export_import_roundtrip_creates_derived_id(voice_env):
    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    original = store.create_card("往返", source, tags=["测试"], rating=5)
    payload = store.export_card(original["id"])

    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        assert set(archive.namelist()) == {"meta.json", "ref.wav", "preview.wav"}

    imported = store.import_archive(payload, "roundtrip.cxvoice")
    assert len(imported) == 1
    derived = imported[0]
    assert derived["id"] != original["id"]
    assert derived["source"] == {"kind": "derived", "origin_id": original["id"]}
    for key in ("pitch", "quality", "tags", "rating", "name"):
        assert derived[key] == original[key], key

    summary = next(
        item for item in store.list_summaries() if item["id"] == derived["id"]
    )
    assert summary["derived_from"] == original["id"]


def test_import_without_conflict_keeps_id(voice_env):
    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    original = store.create_card("保留 id", source)
    payload = store.export_card(original["id"])
    store.delete_card(original["id"])

    imported = store.import_archive(payload, "again.cxvoice")
    assert imported[0]["id"] == original["id"]
    assert imported[0]["source"] == {"kind": "import", "origin_id": original["id"]}


def test_import_rejects_path_traversal(voice_env):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("../evil.txt", "x")
    with pytest.raises(store.VoiceRefError) as caught:
        store.import_archive(buffer.getvalue(), "evil.cxvoice")
    assert caught.value.status_code == 400


@pytest.mark.asyncio
async def test_export_api_download(client, voice_env):
    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    card = store.create_card("导出", source)
    response = await client.get(f"/api/voice-refs/{card['id']}/export")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/zip")
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert "meta.json" in archive.namelist()


@pytest.mark.asyncio
async def test_import_api(client, voice_env):
    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    card = store.create_card("API 导入源", source)
    payload = store.export_card(card["id"])
    response = await client.post(
        "/api/voice-refs/import",
        files={"file": ("card.cxvoice", payload, "application/zip")},
    )
    assert response.status_code == 201, response.text
    imported = response.json()["imported"]
    assert len(imported) == 1
    assert imported[0]["id"] != card["id"]


@pytest.mark.asyncio
async def test_import_api_does_not_block_event_loop(client, voice_env, monkeypatch):
    """N-5：/import 的解包/复制/分析走 asyncio.to_thread，导入期间事件循环仍可调度心跳。

    注入慢实现（线程内 sleep）并在导入期间跑 5ms 心跳：若端点仍同步调用
    `store.import_archive`，事件循环被独占 → 心跳计数在慢实现执行期间不会推进。
    """
    ticks = 0
    stop = False
    observed = {}

    async def heartbeat():
        nonlocal ticks
        while not stop:
            await asyncio.sleep(0.005)
            ticks += 1

    def slow_import(source, filename):
        before = ticks
        time.sleep(0.25)
        observed["during"] = ticks - before
        return []

    monkeypatch.setattr(store, "import_archive", slow_import)

    loop = asyncio.get_running_loop()
    started = loop.time()
    task = asyncio.create_task(heartbeat())
    await asyncio.sleep(0.02)  # 让心跳先进入稳态
    try:
        response = await client.post(
            "/api/voice-refs/import",
            files={"file": ("slow.cxvoice", b"fake-archive", "application/zip")},
        )
    finally:
        stop = True
        await task
    elapsed = loop.time() - started

    assert response.status_code == 201, response.text
    assert response.json() == {"status": "success", "imported": []}
    assert observed["during"] > 0, "导入期间事件循环被阻塞（心跳计数器未推进）"
    assert elapsed >= 0.25  # 慢实现确实被完整执行（未提前返回）


# ---------------------------------------------------------------------------
# A/B
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_ab_not_ready_engines_returns_readable_503(client, voice_env):
    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    card = store.create_card("A/B", source)
    input_audio = voice_env.parent / "input" / "source.wav"
    _write_sine(input_audio, freq_hz=330.0, seconds=8.0)

    response = await client.post(
        f"/api/voice-refs/{card['id']}/ab",
        json={
            "audio_path": str(input_audio),
            "engine_a": "seedvc",
            "engine_b": "yingmusic",
        },
    )
    assert response.status_code == 503
    detail = response.json()["detail"]
    assert "未就绪" in detail
    # seedvc 为内置引擎（注入 settings 后应判为就绪），故未就绪清单只应列出 yingmusic；
    # 本条只断言「报错文案可读且点名了实际未就绪的引擎」，不绑定内置引擎的就绪态。
    assert "yingmusic" in detail


@pytest.mark.asyncio
async def test_ab_same_or_unknown_engine_400(client, voice_env):
    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    card = store.create_card("A/B 参数", source)
    input_audio = voice_env.parent / "input" / "source.wav"
    _write_sine(input_audio, seconds=8.0)

    same = await client.post(
        f"/api/voice-refs/{card['id']}/ab",
        json={
            "audio_path": str(input_audio),
            "engine_a": "seedvc",
            "engine_b": "seedvc",
        },
    )
    assert same.status_code == 400
    assert "两个不同" in same.json()["detail"]

    unknown = await client.post(
        f"/api/voice-refs/{card['id']}/ab",
        json={
            "audio_path": str(input_audio),
            "engine_a": "nope",
            "engine_b": "seedvc",
        },
    )
    assert unknown.status_code == 400
    assert "未知 SVC 引擎" in unknown.json()["detail"]


@pytest.mark.asyncio
async def test_ab_rejects_audio_outside_controlled_roots(client, voice_env, tmp_path):
    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    card = store.create_card("A/B 越界", source)
    outside = _write_sine(tmp_path / "outside.wav", seconds=8.0)

    response = await client.post(
        f"/api/voice-refs/{card['id']}/ab",
        json={
            "audio_path": str(outside),
            "engine_a": "seedvc",
            "engine_b": "yingmusic",
        },
    )
    assert response.status_code == 400
    assert "受控" in response.json()["detail"]


@pytest.mark.asyncio
async def test_ab_success_writes_files_job_and_ratings(voice_env, tmp_path, monkeypatch):
    """已就绪双引擎：产物落盘到 ab/<job>/{A,B}.wav，job.json 与评分回写。"""
    settings = get_settings()
    out_dir = tmp_path / "svc-out"
    out_dir.mkdir()
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(out_dir))

    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    card = store.create_card("A/B 成功", source)
    input_audio = _write_sine(
        voice_env.parent / "input" / "source.wav", freq_hz=330.0, seconds=8.0
    )

    async def fake_readiness(engine_id, settings=None):
        return SimpleNamespace(id=engine_id, name=engine_id, ready=True, reasons=[])

    class FakeEngine:
        def __init__(self, engine_id: str):
            self.id = engine_id

        async def infer(self, request):
            name = f"{self.id}_ab.wav"
            (out_dir / name).write_bytes(b"wav")
            return SvcResult(
                status="success",
                output_filename=name,
                audio_url=f"/api/audio-files/svc-results/{name}",
                engine=self.id,
            )

    monkeypatch.setattr(abtest.registry, "get_readiness", fake_readiness)
    monkeypatch.setattr(
        abtest.registry, "resolve_engine", lambda engine_id: FakeEngine(engine_id)
    )

    job = await abtest.run_ab(
        input_audio, card["id"], "seedvc", "yingmusic", ratings={"A": 5, "B": 3}
    )

    assert job["status"] == "completed"
    assert job["engines"] == {"A": "seedvc", "B": "yingmusic"}
    assert set(job["files"]) == {"A", "B"}
    for path in job["files"].values():
        assert Path(path).is_file()
        assert Path(path).parent.parent.name == "ab"
    assert (Path(job["files"]["A"]).parent / "job.json").is_file()
    assert job["ratings"] == {"A": 5, "B": 3}
    assert store.get_card(card["id"])["rating"] == 4


@pytest.mark.asyncio
@pytest.mark.parametrize("root_kind", ["input", "voice_refs", "songs"])
async def test_ab_injects_allowed_audio_root_matching_input_root(
    voice_env, tmp_path, monkeypatch, root_kind
):
    """A/B 请求必须注入覆盖输入音频的 allowed_audio_root（sovits 白名单，P1 #17）。"""
    settings = get_settings()
    out_dir = tmp_path / "svc-out"
    out_dir.mkdir()
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(out_dir))

    source = _write_sine(voice_env.parent / "input" / "a4.wav")
    card = store.create_card("A/B 白名单", source)

    roots = {
        "input": Path(settings.audio_upload.input_dir),
        "voice_refs": Path(settings.voice_library.data_dir),
        "songs": Path(settings.music.songs_dir),
    }
    expected_root = roots[root_kind].resolve()
    input_audio = _write_sine(expected_root / "ab_case.wav", freq_hz=330.0, seconds=8.0)

    async def fake_readiness(engine_id, settings=None):
        return SimpleNamespace(id=engine_id, name=engine_id, ready=True, reasons=[])

    requests = []

    class FakeEngine:
        def __init__(self, engine_id: str):
            self.id = engine_id

        async def infer(self, request):
            requests.append(request)
            name = f"{self.id}_ab.wav"
            (out_dir / name).write_bytes(b"wav")
            return SvcResult(
                status="success",
                output_filename=name,
                audio_url=f"/api/audio-files/svc-results/{name}",
                engine=self.id,
            )

    monkeypatch.setattr(abtest.registry, "get_readiness", fake_readiness)
    monkeypatch.setattr(
        abtest.registry, "resolve_engine", lambda engine_id: FakeEngine(engine_id)
    )

    job = await abtest.run_ab(input_audio, card["id"], "sovits_svc", "seedvc")

    assert job["status"] == "completed"
    assert len(requests) == 2
    assert {request.allowed_audio_root for request in requests} == {str(expected_root)}


# ---------------------------------------------------------------------------
# 列表性能
# ---------------------------------------------------------------------------


def test_list_summaries_100_cards_under_10ms(voice_env):
    """spec R4：100 卡列表摘要 10ms 级（只读 index.json）。"""
    voice_env.mkdir(parents=True, exist_ok=True)
    cards = [
        {
            "id": f"vr_{index:012d}",
            "name": f"卡 {index}",
            "tags": ["测试"],
            "quality": {"score": 80.0, "issues": []},
            "pitch": {
                "median_hz": 220.0,
                "p10_hz": 130.8,
                "p90_hz": 440.0,
                "voiced_ratio": 0.8,
            },
            "engines": ["sovits_svc", "seedvc", "yingmusic"],
            "created_at": f"2026-11-07T10:{index % 60:02d}:00+08:00",
        }
        for index in range(100)
    ]
    (voice_env / "index.json").write_text(
        json.dumps({"version": "1.0.0", "cards": cards}, ensure_ascii=False),
        encoding="utf-8",
    )

    started = time.perf_counter()
    listed = store.list_summaries()
    elapsed = time.perf_counter() - started

    assert len(listed) == 100
    assert elapsed < 0.01, f"100 卡列表耗时 {elapsed * 1000:.1f}ms"


def test_abtest_module_import_contract():
    """A/B 仅经注册表：模块不直接 import 适配器实现。"""
    source = Path(abtest.__file__).read_text(encoding="utf-8")
    assert "svc.sovits" not in source
    assert "svc.seedvc" not in source
    assert "svc.yingmusic" not in source
