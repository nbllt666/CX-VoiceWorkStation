"""YingMusic-SVC 适配器与安装插件测试（mock 子进程，不加载 torch/权重）。"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from tools.install_svc_engine import main as install_main  # noqa: E402
from workstation.services.svc import manifest as svc_manifest  # noqa: E402
from workstation.services.svc import yingmusic  # noqa: E402
from workstation.services.svc.base import SvcError, SvcRequest  # noqa: E402

_DEFAULT_TEMPLATE = [
    "--audio",
    "{audio}",
    "--reference",
    "{reference}",
    "--output",
    "{output}",
    "--transpose",
    "{transpose}",
]


def _venv_python(engine_dir: Path) -> Path:
    if os.name == "nt":
        return engine_dir / ".venv" / "Scripts" / "python.exe"
    return engine_dir / ".venv" / "bin" / "python"


def _fake_settings(tmp_path: Path) -> SimpleNamespace:
    """最小配置对象（不触碰真实 config.json）。"""
    engine_dir = tmp_path / "engines" / "yingmusic-svc"
    engines = {
        "yingmusic": {
            "dir": str(engine_dir),
            "venv_python": "",
            "entry": "",
            "checkpoints": str(engine_dir / "checkpoints"),
            "device": "auto",
            "timeout_seconds": 900.0,
        }
    }
    svc = SimpleNamespace(
        default_engine="sovits_svc",
        engine_root=str(tmp_path / "engines"),
        data_root=str(tmp_path / "data"),
        reference_root=str(tmp_path / "data" / "voice_refs"),
        engines=engines,
    )
    legacy = SimpleNamespace(infer_output_dir=str(tmp_path / "out"))
    return SimpleNamespace(svc=svc, sovits_svc=legacy)


def _write_engine(
    tmp_path: Path,
    *,
    args_template: list[str] | None = None,
    probe: list[str] | None = None,
) -> tuple[SimpleNamespace, Path]:
    """构造合法 engine.json + venv/入口/权重文件 + 数据目录。"""
    settings = _fake_settings(tmp_path)
    engine_dir = Path(settings.svc.engines["yingmusic"]["dir"])
    venv = engine_dir / ".venv"
    python_path = _venv_python(engine_dir)
    python_path.parent.mkdir(parents=True, exist_ok=True)
    python_path.write_bytes(b"")
    if os.name != "nt":
        os.chmod(python_path, 0o755)

    entry = engine_dir / "infer.py"
    entry.write_text("# entry\n", encoding="utf-8")
    weight = engine_dir / "checkpoints" / "yingmusic_svc.pth"
    weight.parent.mkdir(parents=True, exist_ok=True)
    weight.write_bytes(b"w")

    data = {
        "schema_version": "1.0",
        "sdk_version": "1.0",
        "engine_id": "yingmusic",
        "kind": "zero_shot",
        "repo": {
            "url": "https://github.com/GiantAILab/YingMusic-SVC",
            "commit": "4974a80c6044c4557059548409379f6365129f88",
        },
        "runtime": {"venv": str(venv), "entry": str(entry)},
        "weights": [
            {
                "id": "yingmusic-svc",
                "revision": "da6b73938afeb7ede4c8d93ef007af2abb04ef49",
                "sha256": "",
                "path": str(weight),
            }
        ],
        "cli": {"args_template": list(args_template or _DEFAULT_TEMPLATE)},
        "health": {"probe": list(probe or ["--help"]), "timeout_s": 60},
        "installed_at": "2026-11-07T00:00:00+00:00",
    }
    svc_manifest.write_manifest("yingmusic", data, Path(settings.svc.engine_root))

    (tmp_path / "data" / "input").mkdir(parents=True, exist_ok=True)
    (tmp_path / "data" / "music" / "songs").mkdir(parents=True, exist_ok=True)
    (tmp_path / "data" / "voice_refs").mkdir(parents=True, exist_ok=True)
    return settings, engine_dir


def _install_fake_subprocess(monkeypatch, *, on_infer=None) -> list[dict]:
    """替换子进程执行；``--help`` 预检直接成功，推理交给回调。"""
    calls: list[dict] = []

    async def fake(args, *, cwd, timeout):
        calls.append({"args": list(args), "cwd": cwd, "timeout": timeout})
        if "--help" in args:
            return b"help", b""
        if on_infer is not None:
            on_infer(args)
        return b"", b""

    monkeypatch.setattr(yingmusic, "_run_subprocess", fake)
    return calls


@pytest.fixture(autouse=True)
def _clean_precheck_cache():
    yingmusic.invalidate_precheck()
    yield
    yingmusic.invalidate_precheck()


def test_probe_ready_with_manifest_and_help_precheck(tmp_path, monkeypatch):
    settings, engine_dir = _write_engine(tmp_path)
    calls = _install_fake_subprocess(monkeypatch)

    readiness = asyncio.run(yingmusic.YingMusicEngine(settings).probe())

    assert readiness.ready is True
    assert readiness.reasons == []
    assert readiness.models_count == 1
    assert readiness.sdk_version == "1.0"
    assert readiness.install_hint == ""
    assert calls == [
        {
            "args": [str(_venv_python(engine_dir)), str(engine_dir / "infer.py"), "--help"],
            "cwd": engine_dir,
            "timeout": 60.0,
        }
    ]


def test_missing_required_placeholder_is_not_ready(tmp_path, monkeypatch):
    settings, _ = _write_engine(
        tmp_path,
        args_template=["--audio", "{audio}", "--output", "{output}"],
    )
    calls = _install_fake_subprocess(monkeypatch)

    readiness = asyncio.run(yingmusic.YingMusicEngine(settings).probe())

    assert readiness.ready is False
    assert any("缺少必需占位符" in reason and "{reference}" in reason for reason in readiness.reasons)
    assert calls == [], "占位符不完整时不得执行 --help 预检"


def test_unknown_placeholder_is_not_ready(tmp_path, monkeypatch):
    settings, _ = _write_engine(
        tmp_path,
        args_template=_DEFAULT_TEMPLATE + ["--bogus", "{bogus}"],
    )
    _install_fake_subprocess(monkeypatch)

    readiness = asyncio.run(yingmusic.YingMusicEngine(settings).probe())

    assert readiness.ready is False
    assert any("未知占位符" in reason and "{bogus}" in reason for reason in readiness.reasons)


def test_help_precheck_cached_for_60_seconds(tmp_path, monkeypatch):
    settings, _ = _write_engine(tmp_path)
    calls = _install_fake_subprocess(monkeypatch)
    clock = [1000.0]
    monkeypatch.setattr(yingmusic, "_now", lambda: clock[0])
    engine = yingmusic.YingMusicEngine(settings)

    asyncio.run(engine.probe())
    asyncio.run(engine.probe())
    assert len(calls) == 1, "TTL 内必须复用预检结果"

    clock[0] += 61.0
    asyncio.run(engine.probe())
    assert len(calls) == 2, "超过 60s 必须重新预检"


def test_help_precheck_failure_is_readable(tmp_path, monkeypatch):
    settings, _ = _write_engine(tmp_path)

    async def failing(args, *, cwd, timeout):
        raise RuntimeError("return code 2: no module named torch")

    monkeypatch.setattr(yingmusic, "_run_subprocess", failing)

    readiness = asyncio.run(yingmusic.YingMusicEngine(settings).probe())

    assert readiness.ready is False
    assert any("预检失败" in reason and "torch" in reason for reason in readiness.reasons)


def test_infer_without_reference_returns_400(tmp_path, monkeypatch):
    settings, _ = _write_engine(tmp_path)
    _install_fake_subprocess(monkeypatch)
    audio = tmp_path / "data" / "input" / "song.wav"
    audio.write_bytes(b"audio")

    with pytest.raises(SvcError) as excinfo:
        asyncio.run(
            yingmusic.YingMusicEngine(settings).infer(
                SvcRequest(engine="yingmusic", audio_path=str(audio))
            )
        )

    error = excinfo.value
    assert error.code == "VOICE_REF_INVALID"
    assert error.status_code == 400
    assert "参考音色" in error.message


def test_infer_rejects_audio_outside_whitelist(tmp_path, monkeypatch):
    settings, _ = _write_engine(tmp_path)
    _install_fake_subprocess(monkeypatch)
    outside = tmp_path / "outside.wav"
    outside.write_bytes(b"audio")
    reference = tmp_path / "data" / "voice_refs" / "vr1" / "ref.wav"
    reference.parent.mkdir(parents=True, exist_ok=True)
    reference.write_bytes(b"ref")

    with pytest.raises(SvcError) as excinfo:
        asyncio.run(
            yingmusic.YingMusicEngine(settings).infer(
                SvcRequest(
                    engine="yingmusic",
                    audio_path=str(outside),
                    voice_ref_id="vr1",
                )
            )
        )

    assert excinfo.value.code == "SVC_INFER_FAILED"
    assert "白名单" in excinfo.value.message


def test_infer_timeout_maps_to_504(tmp_path, monkeypatch):
    settings, _ = _write_engine(tmp_path)

    async def fake(args, *, cwd, timeout):
        if "--help" in args:
            return b"help", b""
        raise asyncio.TimeoutError()

    monkeypatch.setattr(yingmusic, "_run_subprocess", fake)
    audio = tmp_path / "data" / "input" / "song.wav"
    audio.write_bytes(b"audio")
    reference = tmp_path / "data" / "voice_refs" / "vr1" / "ref.wav"
    reference.parent.mkdir(parents=True, exist_ok=True)
    reference.write_bytes(b"ref")

    with pytest.raises(SvcError) as excinfo:
        asyncio.run(
            yingmusic.YingMusicEngine(settings).infer(
                SvcRequest(
                    engine="yingmusic",
                    audio_path=str(audio),
                    voice_ref_id="vr1",
                )
            )
        )

    assert excinfo.value.code == "SVC_INFER_TIMEOUT"
    assert excinfo.value.status_code == 504


def test_infer_renders_template_and_names_output(tmp_path, monkeypatch):
    settings, engine_dir = _write_engine(
        tmp_path,
        args_template=_DEFAULT_TEMPLATE + ["--pitch", "{engine_params.pitch}"],
    )
    calls: list[list[str]] = []

    def on_infer(args: list[str]) -> None:
        calls.append(list(args))
        output = Path(args[args.index("--output") + 1])
        output.write_bytes(b"wav")

    _install_fake_subprocess(monkeypatch, on_infer=on_infer)
    audio = tmp_path / "data" / "input" / "song.wav"
    audio.write_bytes(b"audio")
    reference = tmp_path / "data" / "voice_refs" / "vr1" / "ref.wav"
    reference.parent.mkdir(parents=True, exist_ok=True)
    reference.write_bytes(b"ref")

    result = asyncio.run(
        yingmusic.YingMusicEngine(settings).infer(
            SvcRequest(
                engine="yingmusic",
                audio_path=str(audio),
                voice_ref_id="vr1",
                transpose=-3,
                engine_params={"pitch": 0.5},
            )
        )
    )

    assert result.status == "success"
    assert result.engine == "yingmusic"
    assert re.fullmatch(r"yingmusic_[0-9a-f]{8}\.wav", result.output_filename)
    assert result.audio_url == f"/api/audio-files/svc-results/{result.output_filename}"
    assert (tmp_path / "out" / result.output_filename).is_file()

    infer_args = calls[-1]
    assert infer_args[0] == str(_venv_python(engine_dir))
    assert infer_args[1] == str(engine_dir / "infer.py")
    assert str(audio.resolve()) in infer_args
    assert str(reference.resolve()) in infer_args
    assert "-3" in infer_args
    assert "0.5" in infer_args


def test_infer_collects_fixed_output_dir_without_output_placeholder(tmp_path, monkeypatch):
    """真实 CLI 无 --output：从 <entry 同级>/outputs 收集最新产物并归一为 wav。"""
    settings, engine_dir = _write_engine(
        tmp_path,
        args_template=["--source", "{audio}", "--target", "{reference}"],
    )
    calls: list[list[str]] = []

    def on_infer(args: list[str]) -> None:
        calls.append(list(args))
        outputs = engine_dir / "outputs"
        outputs.mkdir(parents=True, exist_ok=True)
        (outputs / "singer_001.wav").write_bytes(b"wav")

    _install_fake_subprocess(monkeypatch, on_infer=on_infer)
    audio = tmp_path / "data" / "input" / "song.wav"
    audio.write_bytes(b"audio")
    reference = tmp_path / "data" / "voice_refs" / "vr1" / "ref.wav"
    reference.parent.mkdir(parents=True, exist_ok=True)
    reference.write_bytes(b"ref")

    result = asyncio.run(
        yingmusic.YingMusicEngine(settings).infer(
            SvcRequest(engine="yingmusic", audio_path=str(audio), voice_ref_id="vr1")
        )
    )

    assert result.status == "success"
    assert re.fullmatch(r"yingmusic_[0-9a-f]{8}\.wav", result.output_filename)
    assert (tmp_path / "out" / result.output_filename).is_file()
    assert not (engine_dir / "outputs" / "singer_001.wav").exists(), "产物应被移动/归一"
    assert "--output" not in calls[-1]


def test_infer_fails_when_fixed_output_dir_has_no_new_audio(tmp_path, monkeypatch):
    settings, _ = _write_engine(
        tmp_path,
        args_template=["--source", "{audio}", "--target", "{reference}"],
    )
    _install_fake_subprocess(monkeypatch)  # 推理不写任何文件
    audio = tmp_path / "data" / "input" / "song.wav"
    audio.write_bytes(b"audio")
    reference = tmp_path / "data" / "voice_refs" / "vr1" / "ref.wav"
    reference.parent.mkdir(parents=True, exist_ok=True)
    reference.write_bytes(b"ref")

    with pytest.raises(SvcError) as excinfo:
        asyncio.run(
            yingmusic.YingMusicEngine(settings).infer(
                SvcRequest(engine="yingmusic", audio_path=str(audio), voice_ref_id="vr1")
            )
        )

    assert excinfo.value.code == "SVC_INFER_FAILED"
    assert "outputs" in excinfo.value.message
    assert excinfo.value.details["collect_dir"].endswith("outputs")


def test_collect_latest_audio_skips_stale_files(tmp_path):
    outputs = tmp_path / "outputs"
    outputs.mkdir()
    stale = outputs / "old.wav"
    stale.write_bytes(b"old")
    os.utime(stale, (1000.0, 1000.0))

    assert yingmusic._collect_latest_audio(outputs, 2000.0) is None
    assert yingmusic._collect_latest_audio(tmp_path / "missing", 2000.0) is None

    fresh = outputs / "new.wav"
    fresh.write_bytes(b"new")
    os.utime(fresh, (2001.0, 2001.0))
    (outputs / "ignore.txt").write_text("x", encoding="utf-8")
    os.utime(outputs / "ignore.txt", (2002.0, 2002.0))

    assert yingmusic._collect_latest_audio(outputs, 2000.0) == fresh


def test_move_or_convert_transcodes_non_wav_to_wav(tmp_path):
    """非 wav 产物归一：soundfile 转写为 wav 并移除原始文件。"""
    import numpy as np
    import soundfile as sf

    source = tmp_path / "out.flac"
    sf.write(str(source), np.zeros(4410, dtype=np.float32), 44100, subtype="PCM_16")
    target = tmp_path / "out.wav"

    yingmusic._move_or_convert(source, target)

    assert target.is_file()
    data, samplerate = sf.read(str(target))
    assert samplerate == 44100
    assert data.size > 0
    assert not source.exists()


def test_install_dry_run_reports_fixed_output_dir(capsys):
    code = install_main(["--engine", "yingmusic", "--dry-run", "--json-events"])
    output = capsys.readouterr().out
    plan = json.loads(output.splitlines()[0])["plan"]

    assert code == 0
    assert plan["output_dir"].endswith("outputs")
    assert "{output}" not in plan["args_template"]


def test_install_dry_run_prints_plan_without_network(capsys):
    code = install_main(["--engine", "yingmusic", "--dry-run"])
    output = capsys.readouterr().out

    assert code == 0
    assert "安装计划 yingmusic" in output
    assert "engines\\yingmusic-svc" in output or "engines/yingmusic-svc" in output
    assert "GiantAILab/YingMusic-SVC" in output
    assert "exit_code=0" in output


def test_install_json_events_emits_step_events(capsys):
    code = install_main(["--engine", "yingmusic", "--dry-run", "--json-events"])
    output = capsys.readouterr().out
    events = [json.loads(line) for line in output.splitlines() if line.strip()]

    assert code == 0
    assert events[0]["event"] == "plan"
    assert events[0]["plan"]["engine"] == "yingmusic"
    assert events[0]["plan"]["pending"] is False
    assert (
        events[0]["plan"]["repo"]["commit"]
        == "4974a80c6044c4557059548409379f6365129f88"
    )
    assert events[0]["plan"]["weights"]

    steps = [event for event in events if event["event"] == "step"]
    assert steps, "--json-events 必须输出 step 事件"
    assert all(step["status"] == "planned" for step in steps)
    assert events[-1] == {"event": "exit_code", "code": 0}
