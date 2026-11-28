"""Seed-VC 适配器测试：就绪原因、参考音色校验、命令构建、超时/失败映射（mock 子进程）。"""
from __future__ import annotations

import asyncio
import os
import re
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from tools.svc_engines.seedvc import (  # noqa: E402
    CHECKPOINT_RELATIVE_PATH,
    HF_REPO_ID,
    SeedVCPlugin,
)
from workstation.services.svc import manifest  # noqa: E402
from workstation.services.svc.base import SvcError, SvcRequest  # noqa: E402
from workstation.services.svc.seedvc import SeedVCEngine  # noqa: E402


class _FakeProcess:
    """最小子进程替身：按需写出 ``--output`` 产物并返回退出码。"""

    def __init__(
        self,
        args: list[str],
        *,
        returncode: int = 0,
        stdout: bytes = b"",
        stderr: bytes = b"",
        timeout: bool = False,
        write_output: bool = True,
    ):
        self.args = list(args)
        self._returncode = returncode
        self._stdout = stdout
        self._stderr = stderr
        self._timeout = timeout
        self._write_output = write_output
        self.returncode: int | None = None
        self.pid = 4242
        self.terminated = False
        self.killed = False

    async def communicate(self) -> tuple[bytes, bytes]:
        if self._timeout:
            raise asyncio.TimeoutError
        if self._write_output:
            output = Path(self.args[self.args.index("--output") + 1])
            if output.is_dir():
                (output / "vc_fake_source_fake_target_1.0_4_0.7.wav").write_bytes(b"RIFFfake")
            else:
                output.write_bytes(b"RIFFfake")
        self.returncode = self._returncode
        return self._stdout, self._stderr

    def terminate(self) -> None:
        self.terminated = True

    def kill(self) -> None:
        self.killed = True

    async def wait(self) -> int:
        self.returncode = -15
        return self.returncode


def _make_settings(tmp_path: Path, *, engine_root: Path | None = None) -> SimpleNamespace:
    """构造最小配置对象与可用的 Seed-VC 安装树。"""
    root = engine_root if engine_root is not None else tmp_path / "engines"
    engine_dir = root / "seed-vc"
    venv_dir = engine_dir / ".venv"
    python_path = (
        venv_dir / "Scripts" / "python.exe"
        if os.name == "nt"
        else venv_dir / "bin" / "python"
    )
    python_path.parent.mkdir(parents=True, exist_ok=True)
    python_path.write_bytes(b"fake-python")
    os.chmod(python_path, 0o755)

    entry = engine_dir / "inference.py"
    entry.write_text("# fake entry\n", encoding="utf-8")
    checkpoint = engine_dir / "checkpoints" / "ckpt.pth"
    checkpoint.parent.mkdir(parents=True, exist_ok=True)
    checkpoint.write_bytes(b"weights")

    data_root = tmp_path / "data"
    for sub in ("input", "music/songs", "voice_refs", "voice_refs/vr1"):
        (data_root / sub).mkdir(parents=True, exist_ok=True)

    data = {
        "schema_version": "1.0",
        "sdk_version": "1.0",
        "engine_id": "seedvc",
        "kind": "zero_shot",
        "repo": {"url": "https://github.com/Plachtaa/seed-vc", "commit": "abc1234"},
        "runtime": {"venv": str(venv_dir), "entry": str(entry)},
        "weights": [
            {"id": "checkpoint", "revision": "main", "sha256": "", "path": str(checkpoint)}
        ],
        "cli": {"args_template": ["--source", "{source}"]},
        "health": {"probe": ["--help"], "timeout_s": 60},
        "installed_at": "2026-11-07T00:00:00+00:00",
    }
    manifest.write_manifest("seedvc", data, root)

    svc = SimpleNamespace(
        default_engine="sovits_svc",
        engine_root=str(root),
        data_root=str(data_root),
        reference_root=str(data_root / "voice_refs"),
        engines={
            "seedvc": {
                "dir": str(engine_dir),
                "venv_python": "",
                "entry": str(entry),
                "checkpoints": str(checkpoint.parent),
                "device": "cpu",
                "timeout_seconds": 60.0,
            }
        },
    )
    legacy = SimpleNamespace(infer_output_dir=str(tmp_path / "out"))
    music = SimpleNamespace(songs_dir=str(data_root / "music" / "songs"))
    return SimpleNamespace(
        svc=svc,
        sovits_svc=legacy,
        music=music,
        engine_dir=engine_dir,
        python_path=python_path,
        entry=entry,
        checkpoint=checkpoint,
        data_root=data_root,
    )


def _audio(settings: SimpleNamespace, name: str = "src.wav") -> Path:
    path = settings.data_root / "input" / name
    path.write_bytes(b"RIFF")
    return path


def _ref(settings: SimpleNamespace) -> Path:
    path = settings.data_root / "voice_refs" / "vr1" / "ref.wav"
    path.write_bytes(b"RIFF")
    return path


def _runner(captured: dict, **process_kwargs):
    """构造注入用的子进程工厂。"""

    async def runner(*args, **kwargs):
        captured["args"] = list(args)
        captured["kwargs"] = kwargs
        return _FakeProcess(list(args), **process_kwargs)

    return runner


def test_probe_ready_with_manifest_venv_and_checkpoint(tmp_path):
    settings = _make_settings(tmp_path)
    readiness = asyncio.run(SeedVCEngine(settings).probe())
    assert readiness.ready is True
    assert readiness.reasons == []
    assert readiness.models_count == 1
    assert readiness.install_hint == ""
    assert readiness.sdk_version == "1.0"
    assert readiness.kind == "zero_shot"


def test_probe_not_ready_reasons_include_install_command(tmp_path):
    settings = _make_settings(tmp_path, engine_root=tmp_path / "empty-engines")
    (tmp_path / "empty-engines" / "seed-vc" / "engine.json").unlink()
    readiness = asyncio.run(SeedVCEngine(settings).probe())
    assert readiness.ready is False
    assert any("未找到引擎清单" in reason for reason in readiness.reasons)
    assert any("install_svc_engine.py --engine seedvc" in reason for reason in readiness.reasons)
    assert readiness.install_hint == "python tools/install_svc_engine.py --engine seedvc"


def test_probe_not_ready_when_checkpoint_missing(tmp_path):
    settings = _make_settings(tmp_path)
    settings.checkpoint.unlink()
    readiness = asyncio.run(SeedVCEngine(settings).probe())
    assert readiness.ready is False
    assert any("权重缺失" in reason for reason in readiness.reasons)
    assert any("install_svc_engine.py --engine seedvc" in reason for reason in readiness.reasons)


def test_probe_not_ready_when_venv_python_missing(tmp_path):
    settings = _make_settings(tmp_path)
    settings.python_path.unlink()
    readiness = asyncio.run(SeedVCEngine(settings).probe())
    assert readiness.ready is False
    assert any("venv python 不可执行" in reason for reason in readiness.reasons)


def test_infer_requires_voice_reference(tmp_path):
    settings = _make_settings(tmp_path)
    engine = SeedVCEngine(settings)
    request = SvcRequest(engine="seedvc", audio_path=str(_audio(settings)))
    with pytest.raises(SvcError) as excinfo:
        asyncio.run(engine.infer(request))
    error = excinfo.value
    assert error.code == "VOICE_REF_INVALID"
    assert error.status_code == 400


def test_infer_rejects_audio_path_outside_whitelist(tmp_path):
    settings = _make_settings(tmp_path)
    _ref(settings)
    outside = tmp_path / "outside.wav"
    outside.write_bytes(b"RIFF")

    engine = SeedVCEngine(settings)
    request = SvcRequest(
        engine="seedvc",
        audio_path=str(outside),
        voice_ref_id="vr1",
    )
    with pytest.raises(SvcError) as excinfo:
        asyncio.run(engine.infer(request))
    error = excinfo.value
    assert error.status_code == 400
    assert len(error.details["allowed_roots"]) == 3


def test_infer_rejects_unknown_voice_ref(tmp_path):
    settings = _make_settings(tmp_path)
    engine = SeedVCEngine(settings)
    request = SvcRequest(
        engine="seedvc",
        audio_path=str(_audio(settings)),
        voice_ref_id="missing",
    )
    with pytest.raises(SvcError) as excinfo:
        asyncio.run(engine.infer(request))
    assert excinfo.value.code == "VOICE_REF_INVALID"
    assert excinfo.value.status_code == 400


def test_infer_builds_command_and_names_output(tmp_path):
    settings = _make_settings(tmp_path)
    source = _audio(settings)
    _ref(settings)
    captured: dict = {}
    engine = SeedVCEngine(settings, runner=_runner(captured))

    result = asyncio.run(
        engine.infer(
            SvcRequest(
                engine="seedvc",
                audio_path=str(source),
                voice_ref_id="vr1",
                transpose=-2,
                engine_params={
                    "diffusion_steps": 10,
                    "f0_condition": False,
                    "fp16": False,
                    "timeout_seconds": 30,
                },
            )
        )
    )

    assert result.status == "success"
    assert result.engine == "seedvc"
    assert re.fullmatch(r"seedvc_[0-9a-f]{8}\.wav", result.output_filename)
    assert result.audio_url.endswith(result.output_filename)
    assert (tmp_path / "out" / result.output_filename).is_file()

    args = captured["args"]
    assert args[0] == str(settings.python_path)
    assert args[1] == str(settings.entry)
    assert args[args.index("--source") + 1] == str(source)
    assert args[args.index("--target") + 1] == str(settings.data_root / "voice_refs" / "vr1" / "ref.wav")
    assert args[args.index("--diffusion-steps") + 1] == "10"
    assert args[args.index("--f0-condition") + 1] == "False"
    assert args[args.index("--semi-tone-shift") + 1] == "-2"
    assert args[args.index("--checkpoint") + 1] == str(settings.checkpoint)
    assert "--fp16" not in args
    assert captured["kwargs"]["cwd"] == str(settings.entry.parent)


def test_infer_passes_config_next_to_checkpoint(tmp_path):
    """显式 checkpoint 时必须同时传 --config，否则 inference.py 会 open(None)。"""
    settings = _make_settings(tmp_path)
    cfg = settings.checkpoint.parent / "config_dit_mel_seed_uvit_whisper_base_f0_44k.yml"
    cfg.parent.mkdir(parents=True, exist_ok=True)
    cfg.write_text("model_params: {}\n", encoding="utf-8")
    captured: dict = {}
    engine = SeedVCEngine(settings, runner=_runner(captured))

    asyncio.run(
        engine.infer(
            SvcRequest(
                engine="seedvc",
                audio_path=str(_audio(settings)),
                reference_audio_path=str(_ref(settings)),
                engine_params={"fp16": False},
            )
        )
    )

    args = captured["args"]
    assert args[args.index("--config") + 1] == str(cfg)
    assert captured["kwargs"]["env"]["HF_HUB_OFFLINE"] == "1"
    assert captured["kwargs"]["env"]["TRANSFORMERS_OFFLINE"] == "1"


def test_infer_adds_fp16_when_requested(tmp_path):
    settings = _make_settings(tmp_path)
    captured: dict = {}
    engine = SeedVCEngine(settings, runner=_runner(captured))

    asyncio.run(
        engine.infer(
            SvcRequest(
                engine="seedvc",
                audio_path=str(_audio(settings)),
                reference_audio_path=str(_ref(settings)),
                engine_params={"fp16": True},
            )
        )
    )
    assert "--fp16" in captured["args"]


def test_infer_timeout_maps_to_504(tmp_path):
    settings = _make_settings(tmp_path)
    _ref(settings)
    captured: dict = {}
    engine = SeedVCEngine(settings, runner=_runner(captured, timeout=True))

    with pytest.raises(SvcError) as excinfo:
        asyncio.run(
            engine.infer(
                SvcRequest(
                    engine="seedvc",
                    audio_path=str(_audio(settings)),
                    voice_ref_id="vr1",
                    engine_params={"timeout_seconds": 1},
                )
            )
        )
    error = excinfo.value
    assert error.code == "SVC_INFER_TIMEOUT"
    assert error.status_code == 504
    assert list((tmp_path / "out").glob("seedvc_*.wav")) == []


def test_infer_nonzero_exit_maps_to_502_with_stderr_tail(tmp_path):
    settings = _make_settings(tmp_path)
    _ref(settings)
    stderr = b"x" * 600 + b"TAIL"
    captured: dict = {}
    engine = SeedVCEngine(settings, runner=_runner(captured, returncode=1, stderr=stderr))

    with pytest.raises(SvcError) as excinfo:
        asyncio.run(
            engine.infer(
                SvcRequest(
                    engine="seedvc",
                    audio_path=str(_audio(settings)),
                    voice_ref_id="vr1",
                )
            )
        )
    error = excinfo.value
    assert error.code == "SVC_INFER_FAILED"
    assert error.status_code == 502
    assert "TAIL" in error.message
    assert "x" * 600 not in error.message
    assert list((tmp_path / "out").glob("seedvc_*.wav")) == []


def test_list_models_returns_checkpoint_and_voice_refs(tmp_path):
    settings = _make_settings(tmp_path)
    _ref(settings)
    models = asyncio.run(SeedVCEngine(settings).list_models())
    types = {item["type"] for item in models}
    assert types == {"checkpoint", "voice_ref"}
    assert any(item["id"] == "checkpoint" for item in models)
    assert any(item["id"] == "vr1" for item in models)


def test_plugin_plan_contains_pip_weights_and_manifest_steps(tmp_path):
    from tools.svc_engines.base import get_plugin

    plugin = get_plugin("seedvc")
    assert isinstance(plugin, SeedVCPlugin)

    plan = plugin.build_plan(
        engine_dir=tmp_path / "engines" / "seed-vc",
        device="auto",
        mirror="hf",
        cache_dir=tmp_path / "cache",
    )
    assert plan["engine"] == "seedvc"
    assert plan["pending"] is False
    assert plan["weights"][0]["path"] == CHECKPOINT_RELATIVE_PATH
    assert HF_REPO_ID in plan["notes"][0]
    steps = "\n".join(plan["steps"])
    assert "clone" in steps
    assert "pip install -r requirements.txt" in steps
    assert "engine.json" in steps
    assert ".venv" in plan["venv"]["python"]
    assert "{source}" in plan["args_template"]
