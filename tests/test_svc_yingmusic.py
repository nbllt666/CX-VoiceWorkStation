"""YingMusic-SVC 适配器与安装插件测试（mock 子进程，不加载 torch/权重）。"""
from __future__ import annotations

import asyncio
import json
import logging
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
from workstation.services.svc import install_manager  # noqa: E402
from workstation.services.svc import manifest as svc_manifest  # noqa: E402
from workstation.services.svc import registry  # noqa: E402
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

    async def fake(args, *, cwd, timeout, env=None):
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

    async def fake(args, *, cwd, timeout, env=None):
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


def test_claim_new_audio_ignores_baseline_files(tmp_path):
    """基线快照内的既有产物不认领；只认领快照后新增的文件。"""
    outputs = tmp_path / "outputs"
    outputs.mkdir()
    stale = outputs / "old.wav"
    stale.write_bytes(b"old")
    baseline = yingmusic._snapshot_collect_dir(outputs)

    assert yingmusic._claim_new_audio(outputs, baseline) is None
    assert yingmusic._claim_new_audio(tmp_path / "missing", baseline) is None

    fresh = outputs / "new.wav"
    fresh.write_bytes(b"new")
    (outputs / "ignore.txt").write_text("x", encoding="utf-8")

    assert yingmusic._claim_new_audio(outputs, baseline) == fresh


def test_claim_new_audio_prefers_newest_and_warns_on_ignored(tmp_path, caplog):
    """多候选取 mtime_ns 最大者，并对被忽略的候选写 warning（不静默）。"""
    outputs = tmp_path / "outputs"
    outputs.mkdir()
    baseline = yingmusic._snapshot_collect_dir(outputs)
    older = outputs / "take_001.wav"
    older.write_bytes(b"1")
    newest = outputs / "take_002.wav"
    newest.write_bytes(b"2")
    os.utime(older, ns=(1_000_000_000, 1_000_000_000))
    os.utime(newest, ns=(2_000_000_000, 2_000_000_000))

    with caplog.at_level(logging.WARNING, logger=yingmusic.__name__):
        claimed = yingmusic._claim_new_audio(outputs, baseline)

    assert claimed == newest
    assert "take_001.wav" in caplog.text, "被忽略的候选必须在 warning 中记录"


def test_validate_audio_relative_path_anchors_project_root(tmp_path, monkeypatch):
    """相对 audio_path 锚定项目根（非 CWD）；改 CWD 到别处仍解析到项目根下。"""
    settings, _ = _write_engine(tmp_path)
    settings.svc.data_root = "data"
    settings.svc.reference_root = "data/voice_refs"
    monkeypatch.setattr(svc_manifest, "PROJECT_ROOT", tmp_path)
    audio = tmp_path / "data" / "input" / "song.wav"
    audio.write_bytes(b"audio")
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    monkeypatch.chdir(elsewhere)

    engine = yingmusic.YingMusicEngine(settings)

    assert engine._validate_audio("data/input/song.wav") == audio.resolve()

    with pytest.raises(SvcError) as excinfo:
        engine._validate_audio("data/input/ghost.wav")
    assert "不存在" in excinfo.value.message
    assert str(audio.parent / "ghost.wav") in excinfo.value.message


def test_resolve_reference_relative_path_anchors_project_root(tmp_path, monkeypatch):
    """相对 reference_audio_path 同样锚定项目根，不锚定 CWD。"""
    settings, _ = _write_engine(tmp_path)
    settings.svc.data_root = "data"
    settings.svc.reference_root = "data/voice_refs"
    monkeypatch.setattr(svc_manifest, "PROJECT_ROOT", tmp_path)
    reference = tmp_path / "data" / "voice_refs" / "vr1" / "ref.wav"
    reference.parent.mkdir(parents=True, exist_ok=True)
    reference.write_bytes(b"ref")
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    monkeypatch.chdir(elsewhere)

    engine = yingmusic.YingMusicEngine(settings)
    request = SvcRequest(
        engine="yingmusic", audio_path="x.wav", reference_audio_path="data/voice_refs/vr1/ref.wav"
    )

    assert engine._resolve_reference(request) == reference.resolve()


def test_infer_claims_only_new_artifact_and_keeps_existing(tmp_path, monkeypatch):
    """并发防护：既有产物不被 move 走，只认领本次新增的产物。"""
    settings, engine_dir = _write_engine(
        tmp_path,
        args_template=["--source", "{audio}", "--target", "{reference}"],
    )
    outputs = engine_dir / "outputs"
    outputs.mkdir(parents=True, exist_ok=True)
    existing = outputs / "previous_run.wav"
    existing.write_bytes(b"previous")
    other_existing = outputs / "another_run.wav"
    other_existing.write_bytes(b"other")

    claimed: list[str] = []
    real_move = yingmusic._move_or_convert

    def spy_move(source: Path, target: Path) -> None:
        claimed.append(source.name)
        real_move(source, target)

    def on_infer(args: list[str]) -> None:
        (outputs / "singer_002.wav").write_bytes(b"new")

    monkeypatch.setattr(yingmusic, "_move_or_convert", spy_move)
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
    assert claimed == ["singer_002.wav"], "只能认领本次新增产物"
    assert existing.is_file() and other_existing.is_file(), "既有产物不得被 move 走"


def test_infer_serializes_fixed_output_dir_runs(tmp_path, monkeypatch):
    """无 {output} 的收集路径串行化：两次并发推理的子进程不得重叠。"""
    settings, engine_dir = _write_engine(
        tmp_path,
        args_template=["--source", "{audio}", "--target", "{reference}"],
    )
    audio = tmp_path / "data" / "input" / "song.wav"
    audio.write_bytes(b"audio")
    reference = tmp_path / "data" / "voice_refs" / "vr1" / "ref.wav"
    reference.parent.mkdir(parents=True, exist_ok=True)
    reference.write_bytes(b"ref")

    active = 0
    max_active = 0
    counter = [0]

    async def fake(args, *, cwd, timeout, env=None):
        nonlocal active, max_active
        if "--help" in args:
            return b"help", b""
        active += 1
        max_active = max(max_active, active)
        try:
            await asyncio.sleep(0.02)
            counter[0] += 1
            outputs = engine_dir / "outputs"
            outputs.mkdir(parents=True, exist_ok=True)
            (outputs / f"singer_{counter[0]:03d}.wav").write_bytes(b"wav")
        finally:
            active -= 1
        return b"", b""

    monkeypatch.setattr(yingmusic, "_run_subprocess", fake)
    request = SvcRequest(engine="yingmusic", audio_path=str(audio), voice_ref_id="vr1")

    async def run_twice():
        engine = yingmusic.YingMusicEngine(settings)
        return await asyncio.gather(engine.infer(request), engine.infer(request))

    results = asyncio.run(run_twice())

    assert [result.status for result in results] == ["success", "success"]
    assert max_active == 1, "固定输出目录的收集路径必须串行，不得并发启动子进程"


def test_install_finalize_clears_yingmusic_precheck_cache(monkeypatch):
    """安装成功收尾必须同时失效 yingmusic 的 60s 预检缓存（P1 #20）。"""
    yingmusic._precheck_cache[("yingmusic", "py", "entry", ("--help",), 60.0)] = (
        123.0,
        True,
        "",
    )
    task = install_manager.InstallTask(engine_id="yingmusic")

    install_manager.SvcInstallManager()._finalize(task, 0)

    assert task.status == install_manager.STATUS_SUCCEEDED
    assert yingmusic._precheck_cache == {}, "安装成功后不得残留 60s 预检缓存"


def test_invalidate_readiness_none_clears_all_precheck_caches():
    """engine_id=None 时注册表与引擎预检缓存全清。"""
    yingmusic._precheck_cache[("yingmusic", "py", "entry", ("--help",), 60.0)] = (
        1.0,
        False,
        "boom",
    )
    registry._readiness_cache["yingmusic"] = (0.0, object())

    registry.invalidate_readiness()

    assert yingmusic._precheck_cache == {}
    assert registry._readiness_cache == {}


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


# 真实 my_inference.py 的 argparse：--checkpoint/--config/--expname/--cuda/--fp16
# 均无默认值，缺任一项启动即崩，故模板必须显式携带引擎级占位符。
_REAL_CLI_TEMPLATE = [
    "--source",
    "{audio}",
    "--target",
    "{reference}",
    "--checkpoint",
    "{checkpoint}",
    "--config",
    "{config}",
    "--expname",
    ".",
    "--cuda",
    "{cuda}",
    "--fp16",
    "{fp16}",
]


def _write_config(engine_dir: Path) -> Path:
    """写出上游真实配置路径 ``configs/YingMusic-SVC.yml``（probe 会校验它存在）。"""
    config = engine_dir / "configs" / "YingMusic-SVC.yml"
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text("model_params: {}\n", encoding="utf-8")
    return config


def test_infer_renders_engine_level_placeholders(tmp_path, monkeypatch):
    """{checkpoint}/{config}/{cuda}/{fp16} 由清单与配置渲染，不再依赖 {output}。"""
    settings, engine_dir = _write_engine(tmp_path, args_template=_REAL_CLI_TEMPLATE)
    config = _write_config(engine_dir)
    calls: list[list[str]] = []

    def on_infer(args: list[str]) -> None:
        calls.append(list(args))
        outputs = engine_dir / "outputs"
        outputs.mkdir(parents=True, exist_ok=True)
        (outputs / "ref_song_2.1.wav").write_bytes(b"wav")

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
    infer_args = calls[-1]
    assert infer_args[infer_args.index("--checkpoint") + 1] == str(
        engine_dir / "checkpoints" / "yingmusic_svc.pth"
    )
    assert infer_args[infer_args.index("--config") + 1] == str(config)
    assert infer_args[infer_args.index("--expname") + 1] == "."
    assert infer_args[infer_args.index("--cuda") + 1] == "0"
    assert infer_args[infer_args.index("--fp16") + 1] == "true"
    assert "{" not in "".join(infer_args), "渲染后不得残留占位符"


def test_cuda_index_and_fp16_follow_device_setting(tmp_path):
    settings, _ = _write_engine(tmp_path)
    engine = yingmusic.YingMusicEngine(settings)

    settings.svc.engines["yingmusic"]["device"] = "cuda:1"
    assert engine._cuda_index() == "1"
    assert engine._fp16_flag() == "true"

    settings.svc.engines["yingmusic"]["device"] = "cpu"
    assert engine._cuda_index() == "0"
    assert engine._fp16_flag() == "false"


def test_probe_reports_missing_config_when_template_references_it(tmp_path, monkeypatch):
    settings, engine_dir = _write_engine(tmp_path, args_template=_REAL_CLI_TEMPLATE)
    calls = _install_fake_subprocess(monkeypatch)

    readiness = asyncio.run(yingmusic.YingMusicEngine(settings).probe())

    assert readiness.ready is False
    assert any("模型配置缺失" in reason for reason in readiness.reasons)
    assert calls == [], "配置缺失时不得执行 --help 预检"

    _write_config(engine_dir)
    yingmusic.invalidate_precheck()
    assert asyncio.run(yingmusic.YingMusicEngine(settings).probe()).ready is True


def test_subprocess_env_forces_hf_offline_when_aux_cache_present(tmp_path, monkeypatch):
    """辅助模型齐备时必须离线，否则 HF HEAD 校验在无网环境挂起（实测 7 分钟无产物）。"""
    monkeypatch.delenv("HF_HUB_OFFLINE", raising=False)
    monkeypatch.delenv("TRANSFORMERS_OFFLINE", raising=False)
    monkeypatch.delenv("HF_HUB_DISABLE_XET", raising=False)
    settings, engine_dir = _write_engine(tmp_path)
    engine = yingmusic.YingMusicEngine(settings)
    checkpoints = engine_dir / "checkpoints"

    assert "HF_HUB_OFFLINE" not in engine._subprocess_env(), "缓存未就绪时不得强制离线"

    # 只备 rmvpe：其余三类辅助模型缺失时仍不得强制离线（否则把缺模型伪装成离线错误）
    (checkpoints / "models--lj1995--VoiceConversionWebUI").mkdir(parents=True)
    assert "HF_HUB_OFFLINE" not in engine._subprocess_env()

    for relative in (
        "models--funasr--campplus",
        "hf_cache/models--nvidia--bigvgan_v2_44khz_128band_512x",
        "hf_cache/models--openai--whisper-small",
    ):
        (checkpoints / relative).mkdir(parents=True, exist_ok=True)
    env = engine._subprocess_env()

    assert env["HF_HUB_OFFLINE"] == "1"
    assert env["TRANSFORMERS_OFFLINE"] == "1"
    assert env["HF_HUB_DISABLE_XET"] == "1"


def test_plugin_template_pins_required_cli_args():
    """钉住本次修复：插件模板必须自带五个必填参数与四个引擎级占位符。"""
    from tools.svc_engines.yingmusic import YINGMUSIC_ARGS_TEMPLATE

    template = list(YINGMUSIC_ARGS_TEMPLATE)
    for flag in ("--checkpoint", "--config", "--expname", "--cuda", "--fp16"):
        assert flag in template, f"模板缺少上游必填参数 {flag}"
    rendered = " ".join(template)
    for placeholder in ("{checkpoint}", "{config}", "{cuda}", "{fp16}"):
        assert placeholder in rendered, f"模板缺少引擎级占位符 {placeholder}"
    assert "{output}" not in rendered, "上游 CLI 无 --output"
    assert yingmusic._unknown_placeholders(template) == []
    assert yingmusic._missing_required_placeholders(template) == []


def test_probe_rejects_cpu_device(tmp_path, monkeypatch):
    """上游固定 torch.device('cuda:N')，device=cpu 必须提前判不可用而非等到推理崩。"""
    settings, engine_dir = _write_engine(tmp_path, args_template=_REAL_CLI_TEMPLATE)
    _write_config(engine_dir)
    settings.svc.engines["yingmusic"]["device"] = "cpu"
    calls = _install_fake_subprocess(monkeypatch)

    readiness = asyncio.run(yingmusic.YingMusicEngine(settings).probe())

    assert readiness.ready is False
    assert any("仅支持 CUDA" in reason for reason in readiness.reasons)
    assert calls == []


def test_move_failure_maps_to_svc_error(tmp_path, monkeypatch):
    """产物归一失败（OSError）必须映射 SVC_INFER_FAILED/502，不得击穿成 500。"""
    settings, engine_dir = _write_engine(
        tmp_path,
        args_template=["--source", "{audio}", "--target", "{reference}"],
    )
    outputs = engine_dir / "outputs"

    def on_infer(args: list[str]) -> None:
        outputs.mkdir(parents=True, exist_ok=True)
        (outputs / "singer_009.wav").write_bytes(b"wav")

    def boom(source: Path, target: Path) -> None:
        raise OSError("device busy")

    monkeypatch.setattr(yingmusic, "_move_or_convert", boom)
    _install_fake_subprocess(monkeypatch, on_infer=on_infer)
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
    assert excinfo.value.status_code == 502
    assert "归一失败" in excinfo.value.message


def test_engine_dir_falls_back_to_engine_root_when_manifest_elsewhere(tmp_path, monkeypatch):
    """配置目录（项目相对默认值）无清单时回退 engine_root/<dir_name>，避免安装后读不到。"""
    settings, _ = _write_engine(tmp_path)
    fallback_dir = Path(settings.svc.engines["yingmusic"]["dir"])
    moved_dir = tmp_path / "engines-root" / "yingmusic-svc"
    moved_dir.parent.mkdir(parents=True, exist_ok=True)
    import shutil as _shutil

    _shutil.move(str(fallback_dir), str(moved_dir))
    settings.svc.engine_root = str(tmp_path / "engines-root")
    monkeypatch.setattr(yingmusic, "_dir_fallback_warned", set())
    # 迁移后清单里的绝对路径需同步指向新目录，否则就绪检测会报 venv/权重缺失
    manifest_path = moved_dir / "engine.json"
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    data["runtime"]["venv"] = str(moved_dir / ".venv")
    data["runtime"]["entry"] = str(moved_dir / "infer.py")
    data["weights"][0]["path"] = str(moved_dir / "checkpoints" / "yingmusic_svc.pth")
    manifest_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

    engine = yingmusic.YingMusicEngine(settings)
    calls = _install_fake_subprocess(monkeypatch)

    assert engine._engine_dir() == moved_dir
    readiness = asyncio.run(engine.probe())
    assert readiness.ready is True
    assert calls and calls[0]["cwd"] == moved_dir


