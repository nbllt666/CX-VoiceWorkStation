"""Task 5「SVC 流水线与工具面接入」测试。

覆盖：
- song_pipeline：svg_engine/voice_ref_id/reference_audio_path 透传到 registry.infer，
  任务 params 与 svc 步骤记录引擎；未指定引擎取配置默认值；旧 svc_model 路径保留
- duet_pipeline：svc_engine + 分路 voice_ref_id_a/b、reference_audio_path_a/b
  （缺省回退单值），两路分别推理并记录引擎；旧 model_a/model_b 不变
- tool_registry：svc 工具 list_engines/infer 同构；模块级 list_svc_engines /
  svc_infer / list_voice_refs / create_voice_ref 薄委托；工具总数保持 18
"""
from __future__ import annotations

import asyncio
import os
import struct
import sys
import time
import wave
from pathlib import Path

import pytest

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

import workstation.services.duet_pipeline as duet_mod  # noqa: E402
import workstation.services.song_pipeline as song_mod  # noqa: E402
from workstation.config import WorkstationSettings, get_settings  # noqa: E402
from workstation.protocols import tool_registry  # noqa: E402
from workstation.services.song_pipeline import SongPipelineService  # noqa: E402
from workstation.services.svc import registry  # noqa: E402
from workstation.services.svc.base import SvcReadiness, SvcResult  # noqa: E402
from workstation.services.vocal_analysis import VoiceProfile  # noqa: E402


# ---------------------------------------------------------------------------
# 测试辅助
# ---------------------------------------------------------------------------


def _make_wav(path: Path, frames: int = 400, freq: float = 261.0) -> Path:
    """写确定性正弦 WAV（16bit 单声道）。"""
    import math

    path.parent.mkdir(parents=True, exist_ok=True)
    n = max(1, int(frames))
    step = 2.0 * math.pi * freq / 44100
    pcm = struct.pack("<%dh" % n, *(int(0.2 * 32767.0 * math.sin(step * i)) for i in range(n)))
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(44100)
        wf.writeframesraw(pcm)
    return path


def _score() -> dict:
    return {
        "title": "SVC接入测试",
        "bpm": 120,
        "melody": [
            {"pitch": "C4", "beats": 1.0, "lyric": "你"},
            {"pitch": "E4", "beats": 1.0, "lyric": "好"},
        ],
        "chords": [],
    }


def _song_settings(tmp_path: Path) -> WorkstationSettings:
    settings = WorkstationSettings()
    settings.music.songs_dir = str(tmp_path / "songs")
    settings.music.singing_engine = "mock"
    settings.music.soundfont_path = ""
    settings.sovits_svc.infer_output_dir = str(tmp_path / "svc_results")
    return settings


def _patch_song_infer(monkeypatch, requests: list):
    async def fake_infer(request, *, settings=None):
        requests.append(request)
        output_dir = Path((settings or get_settings()).sovits_svc.infer_output_dir)
        out = output_dir / f"converted_{Path(request.audio_path).stem}.wav"
        _make_wav(out)
        return SvcResult(
            status="success",
            output_filename=out.name,
            audio_url=f"/api/audio-files/svc-results/{out.name}",
            engine=request.engine,
        )

    monkeypatch.setattr(song_mod.registry, "infer", fake_infer)


async def _wait_song(service: SongPipelineService, song_id: str, timeout: float = 10.0) -> dict:
    deadline = time.monotonic() + timeout
    while True:
        info = service.get_task(song_id)
        assert info is not None
        if info["status"] in ("completed", "failed"):
            return info
        if time.monotonic() > deadline:
            raise TimeoutError(f"任务未收敛: {info}")
        await asyncio.sleep(0.02)


def _song_step(info: dict, name: str) -> dict:
    return next(step for step in info["steps"] if step["name"] == name)


@pytest.mark.asyncio
async def test_song_pipeline_passes_zero_shot_params(tmp_path, monkeypatch):
    """svc_engine=seedvc + voice_ref_id：请求透传、params 记录、svc 步骤含引擎"""
    requests: list = []
    _patch_song_infer(monkeypatch, requests)
    service = SongPipelineService(_song_settings(tmp_path))

    song_id = await service.submit(
        _score(),
        svc_engine="seedvc",
        voice_ref_id="vr_demo",
        transpose=-2,
    )
    info = await _wait_song(service, song_id)
    assert info["status"] == "completed", f"任务失败: {info['error']}"

    svc_step = _song_step(info, "svc")
    assert svc_step["status"] == "completed"
    assert svc_step["engine"] == "seedvc"
    assert info["params"]["svc_engine"] == "seedvc"
    assert info["params"]["voice_ref_id"] == "vr_demo"
    assert info["params"]["reference_audio_path"] == ""
    assert info["files"]["vocal_svc"] == "vocal_svc.wav"

    request = requests[-1]
    assert request.engine == "seedvc"
    assert request.model_path is None
    assert request.voice_ref_id == "vr_demo"
    assert request.reference_audio_path is None
    assert request.transpose == -2
    assert request.allowed_audio_root == str(Path(tmp_path / "songs").resolve())


@pytest.mark.asyncio
async def test_song_pipeline_reference_audio_and_default_engine(tmp_path, monkeypatch):
    """未指定引擎 → 配置默认引擎；reference_audio_path 透传"""
    requests: list = []
    _patch_song_infer(monkeypatch, requests)
    settings = _song_settings(tmp_path)
    service = SongPipelineService(settings)

    song_id = await service.submit(
        _score(), reference_audio_path="data/voice_refs/vr_demo/ref.wav"
    )
    info = await _wait_song(service, song_id)
    assert info["status"] == "completed", f"任务失败: {info['error']}"

    request = requests[-1]
    assert request.engine == settings.svc.default_engine
    assert request.reference_audio_path == "data/voice_refs/vr_demo/ref.wav"
    assert info["params"]["svc_engine"] == settings.svc.default_engine
    assert _song_step(info, "svc")["engine"] == settings.svc.default_engine


@pytest.mark.asyncio
async def test_song_pipeline_skips_without_model_or_reference(tmp_path, monkeypatch):
    """无模型/无参考音色：svc skipped，零推理请求（旧行为保留）"""
    requests: list = []
    _patch_song_infer(monkeypatch, requests)
    service = SongPipelineService(_song_settings(tmp_path))

    song_id = await service.submit(_score(), svc_engine="seedvc")
    info = await _wait_song(service, song_id)
    assert info["status"] == "completed"
    assert _song_step(info, "svc")["status"] == "skipped"
    assert requests == []


# ---------------------------------------------------------------------------
# duet_pipeline
# ---------------------------------------------------------------------------


def _fake_profile(median_midi: float) -> VoiceProfile:
    return VoiceProfile(
        f0_median_hz=440.0 * (2.0 ** ((median_midi - 69.0) / 12.0)),
        f0_median_midi=median_midi,
        range_low_midi=median_midi - 4.0,
        range_high_midi=median_midi + 4.0,
        range_span_semitones=8.0,
        voiced_ratio=0.9,
    )


def _stub_separator(tmp_path: Path):
    class _Stub:
        def __init__(self, config=None):
            pass

        async def separate_vocal_accompaniment(self, audio_path):
            return (
                _make_wav(tmp_path / "stub_vocals.wav", 400, 440.0),
                _make_wav(tmp_path / "stub_acc.wav", 600, 110.0),
            )

        async def split_duet_vocals(self, vocals_path, query_a, query_b):
            return (
                _make_wav(tmp_path / "stub_part_a.wav", 400, 330.0),
                _make_wav(tmp_path / "stub_part_b.wav", 500, 220.0),
            )

    return _Stub


@pytest.fixture
def duet_env(tmp_path, monkeypatch):
    monkeypatch.setattr(duet_mod, "DUET_DIR", tmp_path / "duet")
    monkeypatch.setattr(duet_mod, "_duet_tasks", {})
    monkeypatch.setattr(duet_mod, "_duet_bg_tasks", {})
    monkeypatch.setattr(duet_mod, "VocalSeparator", _stub_separator(tmp_path))
    monkeypatch.setattr(
        duet_mod, "analyze_pitch", lambda path, f0_confidence=0.6: _fake_profile(60.0)
    )
    monkeypatch.setattr(duet_mod, "get_profile", lambda speaker: None)
    monkeypatch.setattr(
        get_settings().sovits_svc, "infer_output_dir", str(tmp_path / "svc_results")
    )
    return tmp_path / "duet"


def _patch_duet_infer(monkeypatch, requests: list):
    async def fake_infer(request, *, settings=None):
        requests.append(request)
        output_dir = Path(get_settings().sovits_svc.infer_output_dir)
        out = output_dir / f"converted_{Path(request.audio_path).stem}_{len(requests)}.wav"
        _make_wav(out)
        return SvcResult(
            status="success",
            output_filename=out.name,
            audio_url=f"/api/audio-files/svc-results/{out.name}",
            engine=request.engine,
        )

    monkeypatch.setattr(duet_mod.registry, "infer", fake_infer)


async def _wait_duet(task_id: str, timeout: float = 10.0) -> dict:
    deadline = time.monotonic() + timeout
    while True:
        info = duet_mod.get_duet_task(task_id)
        assert info is not None
        if info["status"] in ("completed", "failed"):
            return info
        if time.monotonic() > deadline:
            raise TimeoutError(f"任务未收敛: {info}")
        await asyncio.sleep(0.02)


@pytest.mark.asyncio
async def test_duet_pipeline_per_part_voice_refs(duet_env, tmp_path, monkeypatch):
    """两路分别使用 voice_ref_id_a/b 与 reference_audio_path_a/b"""
    requests: list = []
    _patch_duet_infer(monkeypatch, requests)
    audio = tmp_path / "input.wav"
    audio.write_bytes(b"RIFFfake")

    task_id = await duet_mod.create_duet_task(
        {
            "audio_path": str(audio),
            "svc_engine": "seedvc",
            "voice_ref_id_a": "vr_a",
            "voice_ref_id_b": "vr_b",
            "reference_audio_path_a": "data/voice_refs/vr_a/ref.wav",
            "reference_audio_path_b": "data/voice_refs/vr_b/ref.wav",
        }
    )
    info = await _wait_duet(task_id)
    assert info["status"] == "completed", f"任务失败: {info['error']}"

    assert [r.engine for r in requests] == ["seedvc", "seedvc"]
    assert [r.voice_ref_id for r in requests] == ["vr_a", "vr_b"]
    assert [r.reference_audio_path for r in requests] == [
        "data/voice_refs/vr_a/ref.wav",
        "data/voice_refs/vr_b/ref.wav",
    ]
    assert info["params"]["svc_engine"] == "seedvc"
    assert info["params"]["voice_ref_id_a"] == "vr_a"
    assert info["params"]["voice_ref_id_b"] == "vr_b"
    assert info["engines"] == {"a": "seedvc", "b": "seedvc"}
    assert info["stages"]["svc_a"] == "completed"
    assert info["stages"]["svc_b"] == "completed"
    assert (duet_env / task_id / "part_a_converted.wav").is_file()
    assert (duet_env / task_id / "part_b_converted.wav").is_file()


@pytest.mark.asyncio
async def test_duet_pipeline_single_voice_ref_falls_back_to_both(duet_env, tmp_path, monkeypatch):
    """仅传单值 voice_ref_id → 两路共用；model_a/model_b 字段保持为空"""
    requests: list = []
    _patch_duet_infer(monkeypatch, requests)
    audio = tmp_path / "input.wav"
    audio.write_bytes(b"RIFFfake")

    task_id = await duet_mod.create_duet_task(
        {"audio_path": str(audio), "voice_ref_id": "vr_shared"}
    )
    info = await _wait_duet(task_id)
    assert info["status"] == "completed", f"任务失败: {info['error']}"
    assert [r.voice_ref_id for r in requests] == ["vr_shared", "vr_shared"]
    assert info["params"]["model_a"] is None and info["params"]["model_b"] is None
    assert info["params"]["voice_ref_id_a"] == "vr_shared"
    assert info["params"]["voice_ref_id_b"] == "vr_shared"


# ---------------------------------------------------------------------------
# 工具面（svc 工具 + 模块级薄委托）
# ---------------------------------------------------------------------------


def _fake_readiness() -> list[SvcReadiness]:
    return [
        SvcReadiness(id="sovits_svc", name="So-VITS-SVC", kind="trained", ready=True),
        SvcReadiness(
            id="seedvc", name="Seed-VC", kind="zero_shot", ready=False, reasons=["未安装"]
        ),
        SvcReadiness(id="yingmusic", name="YingMusic-SVC", kind="zero_shot", ready=False),
    ]


@pytest.mark.asyncio
async def test_svc_tool_list_engines(monkeypatch):
    async def fake_list(*, settings=None):
        return _fake_readiness()

    monkeypatch.setattr(registry, "list_engines", fake_list)
    body = await tool_registry.call_tool("svc", {"action": "list_engines"})
    assert body["success"] is True
    assert [item["id"] for item in body["result"]["engines"]] == [
        "sovits_svc",
        "seedvc",
        "yingmusic",
    ]
    assert body["result"]["default_engine"]
    assert body["result"]["engines"][1]["reasons"] == ["未安装"]


@pytest.mark.asyncio
async def test_svc_tool_infer_forwards_new_params(tmp_path, monkeypatch):
    captured: list = []

    async def fake_infer(request, *, settings=None):
        captured.append(request)
        return SvcResult(
            status="success",
            output_filename="out.wav",
            audio_url="/api/audio-files/svc-results/out.wav",
            engine=request.engine,
        )

    monkeypatch.setattr(registry, "infer", fake_infer)
    # N-2 收口后工具面在入口校验白名单与存在性：白名单根 = input_dir 的父目录
    input_dir = tmp_path / "input"
    input_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(get_settings().audio_upload, "input_dir", str(input_dir))
    audio = _make_wav(tmp_path / "input" / "a.wav")
    reference = _make_wav(tmp_path / "voice_refs" / "vr_1" / "ref.wav")

    body = await tool_registry.call_tool(
        "svc",
        {
            "action": "infer",
            "engine": "seedvc",
            "audio_path": str(audio),
            "voice_ref_id": "vr_1",
            "reference_audio_path": str(reference),
            "engine_params": {"diffusion_steps": 12},
            "transpose": 3,
        },
    )
    assert body["success"] is True
    assert body["result"]["engine"] == "seedvc"
    assert set(body["result"]) == {"status", "output_filename", "audio_url", "engine"}

    request = captured[-1]
    assert request.engine == "seedvc"
    assert request.voice_ref_id == "vr_1"
    # 入口回写 resolve 后的绝对路径（校验点与消费点同源）
    assert request.audio_path == str(audio.resolve())
    assert request.reference_audio_path == str(reference.resolve())
    assert request.engine_params == {"diffusion_steps": 12}
    assert request.transpose == 3
    # N-2：必须携带白名单根（否则 sovits 适配器退回 data/input 单根）
    assert request.allowed_audio_root == str(tmp_path)


@pytest.mark.asyncio
async def test_svc_tool_infer_rejects_audio_outside_whitelist(tmp_path, monkeypatch):
    """N-2：工具面 audio_path 越界 → success=false + SVC_AUDIO_PATH_INVALID。"""
    calls: list = []

    async def fake_infer(request, *, settings=None):  # pragma: no cover - 不应被调用
        calls.append(request)
        raise AssertionError("越界请求不得进入 registry.infer")

    monkeypatch.setattr(registry, "infer", fake_infer)
    input_dir = tmp_path / "input"
    input_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(get_settings().audio_upload, "input_dir", str(input_dir))
    outside = Path(os.__file__).resolve()

    body = await tool_registry.call_tool(
        "svc", {"action": "infer", "engine": "seedvc", "audio_path": str(outside)}
    )
    assert body["success"] is False
    assert body["error"]["code"] == "SVC_AUDIO_PATH_INVALID"
    assert "白名单" in body["error"]["message"]
    assert calls == []


@pytest.mark.asyncio
async def test_svc_tool_infer_missing_audio_is_readable():
    body = await tool_registry.call_tool("svc", {"action": "infer", "engine": "seedvc"})
    assert body["success"] is False
    assert body["error"]["code"] == "SVC_ARGS_INVALID"


def test_svc_tool_definition_and_total_tools(monkeypatch):
    tools = tool_registry.get_tool_definitions("full")
    assert len(tools) == 18
    svc = next(tool for tool in tools if tool["name"] == "svc")
    assert svc["parameters"]["properties"]["action"]["enum"] == [
        "list_engines",
        "list_models",
        "infer",
    ]
    assert {"engine", "voice_ref_id", "reference_audio_path", "engine_params"} <= set(
        svc["parameters"]["properties"]
    )


def test_module_level_svc_engines_and_infer(tmp_path, monkeypatch):
    async def fake_list(*, settings=None):
        return _fake_readiness()

    async def fake_infer(request, *, settings=None):
        return SvcResult(
            status="success",
            output_filename="out.wav",
            audio_url="/api/audio-files/svc-results/out.wav",
            engine=request.engine,
        )

    monkeypatch.setattr(registry, "list_engines", fake_list)
    monkeypatch.setattr(registry, "infer", fake_infer)
    input_dir = tmp_path / "input"
    input_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(get_settings().audio_upload, "input_dir", str(input_dir))
    audio = _make_wav(input_dir / "a.wav")

    engines = tool_registry.list_svc_engines()
    assert [item["id"] for item in engines] == ["sovits_svc", "seedvc", "yingmusic"]

    result = tool_registry.svc_infer(
        {"engine": "seedvc", "audio_path": str(audio), "voice_ref_id": "vr_1"}
    )
    assert result["engine"] == "seedvc"
    assert result["output_filename"] == "out.wav"


def test_module_level_voice_ref_delegation(monkeypatch):
    from workstation.services.voice_refs import store

    monkeypatch.setattr(store, "list_summaries", lambda: [{"id": "vr_1", "name": "音色"}])
    assert tool_registry.list_voice_refs() == [{"id": "vr_1", "name": "音色"}]

    calls: list = []

    def fake_create(name, source, *, tags=None, rating=0, original_filename=None):
        calls.append((name, source, tags, rating, original_filename))
        return {"id": "vr_new", "name": name}

    monkeypatch.setattr(store, "create_card", fake_create)
    created = tool_registry.create_voice_ref(
        {"name": "新音色", "audio_path": "data/input/a.wav", "tags": "男声", "rating": 3}
    )
    assert created == {"id": "vr_new", "name": "新音色"}
    assert calls == [("新音色", "data/input/a.wav", "男声", 3, None)]

    with pytest.raises(ValueError):
        tool_registry.create_voice_ref({"name": "缺音频"})


@pytest.mark.asyncio
async def test_duet_submit_tool_rejects_audio_outside_whitelist(tmp_path, monkeypatch):
    """N-4：工具面 duet_submit 必须与 REST 侧同源白名单（仅 data/input 上传产物）。

    越界 → success=false，error.code == DUET_ARGS_INVALID，且不注册任何任务。
    """
    from workstation.api import cover as cover_api

    monkeypatch.setattr(cover_api, "separation_ready", lambda: True)
    input_dir = tmp_path / "input"
    input_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(get_settings().audio_upload, "input_dir", str(input_dir))
    monkeypatch.setattr(duet_mod, "_duet_tasks", {})
    monkeypatch.setattr(duet_mod, "_duet_bg_tasks", {})
    outside = Path(os.__file__).resolve()
    assert outside.is_file()

    body = await tool_registry.call_tool(
        "cover", {"action": "duet_submit", "audio_path": str(outside)}
    )
    assert body["success"] is False
    assert body["error"]["code"] == "DUET_ARGS_INVALID"
    assert "白名单" in body["error"]["message"]
    # 越界路径不得进入流水线（不注册任务）
    assert duet_mod._duet_tasks == {}
