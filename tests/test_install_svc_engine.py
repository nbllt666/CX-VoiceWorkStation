"""安装器 CLI 测试：dry-run 计划、json-events、未知引擎、在线安装执行器（全 mock）、离线签名策略。"""
from __future__ import annotations

import hashlib
import io
import json
import os
import subprocess
import sys
from pathlib import Path

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from tools import install_svc_engine  # noqa: E402
from tools.svc_engines import base as svc_base  # noqa: E402
from workstation.services.svc import manifest  # noqa: E402

main = install_svc_engine.main

# 真实 pin（2026-11-07 解析），dry-run 与安装结果都必须使用它们，禁止全零占位。
SEEDVC_PIN = "51383efd921027683c89e5348211d93ff12ac2a8"
SEEDVC_HF_PIN = "257283f9f41585055e8f858fba4fd044e5caed6e"
YINGMUSIC_PIN = "4974a80c6044c4557059548409379f6365129f88"
YINGMUSIC_HF_PIN = "da6b73938afeb7ede4c8d93ef007af2abb04ef49"


def test_dry_run_prints_plan(capsys):
    code = main(["--engine", "seedvc", "--dry-run"])
    output = capsys.readouterr().out
    assert code == 0
    assert "安装计划 seedvc" in output
    assert "engines\\seed-vc" in output or "engines/seed-vc" in output
    assert "exit_code=0" in output


def test_json_events_emit_plan_and_exit_code(capsys):
    code = main(["--engine", "yingmusic", "--dry-run", "--json-events"])
    output = capsys.readouterr().out
    assert code == 0

    events = [json.loads(line) for line in output.splitlines() if line.strip()]
    assert events[0]["event"] == "plan"
    assert events[0]["plan"]["engine"] == "yingmusic"
    assert events[0]["plan"]["pending"] is False, "YingMusic 插件已落地，计划不再是 pending"
    assert events[-1] == {"event": "exit_code", "code": 0}


def test_json_events_error_is_single_line_json(capsys):
    code = main(["--engine", "nope", "--json-events"])
    output = capsys.readouterr().out
    assert code == 2
    events = [json.loads(line) for line in output.splitlines() if line.strip()]
    assert events[0]["event"] == "error"
    assert "未知引擎" in events[0]["message"]
    assert events[-1] == {"event": "exit_code", "code": 2}


def test_unknown_engine_exits_2(capsys):
    code = main(["--engine", "nope", "--dry-run"])
    output = capsys.readouterr().out
    assert code == 2
    assert "未知引擎" in output
    assert "seedvc" in output and "yingmusic" in output


def test_builtin_engine_is_not_installable(capsys):
    code = main(["--engine", "sovits_svc", "--dry-run"])
    output = capsys.readouterr().out
    assert code == 2
    assert "内置引擎" in output


def test_invalid_device_exits_2(capsys):
    code = main(["--engine", "seedvc", "--device", "tpu", "--dry-run"])
    output = capsys.readouterr().out
    assert code == 2
    assert "--device" in output


def test_offline_requires_pack(capsys):
    code = main(["--engine", "seedvc", "--offline"])
    output = capsys.readouterr().out
    assert code == 2
    assert "--pack" in output


def test_offline_pack_missing_exits_2(capsys, tmp_path):
    pack = tmp_path / "missing.enginepack"
    code = main(["--engine", "seedvc", "--offline", "--pack", str(pack)])
    output = capsys.readouterr().out
    assert code == 2
    assert "引擎包不存在" in output
    assert "exit_code=2" in output


def test_offline_invalid_pack_fails(capsys, tmp_path):
    """T11 起离线安装已实现：损坏包必须校验失败（退出码 1），不得写 manifest。"""
    pack = tmp_path / "seedvc-0.1.0-win-x64-cpu.enginepack"
    pack.write_bytes(b"fake")
    code = main(["--engine", "seedvc", "--offline", "--pack", str(pack)])
    output = capsys.readouterr().out
    assert code == 1
    assert "校验失败" in output
    assert "exit_code=1" in output


# ---------------------------------------------------------------------------
# 在线安装执行器（全部 mock，不联网）
# ---------------------------------------------------------------------------


def test_dry_run_uses_real_pins_without_placeholder(capsys):
    """dry-run 必须打印真实 40 位 commit/revision，禁止全零占位。"""
    code = main(["--engine", "seedvc", "--dry-run"])
    output = capsys.readouterr().out
    assert code == 0
    assert SEEDVC_PIN in output
    assert SEEDVC_HF_PIN in output
    assert "0" * 40 not in output

    code = main(["--engine", "yingmusic", "--dry-run"])
    output = capsys.readouterr().out
    assert code == 0
    assert YINGMUSIC_PIN in output
    assert YINGMUSIC_HF_PIN in output
    assert "GiantAILab/YingMusic-SVC" in output
    assert "ASLP-lab" not in output


def test_git_clone_builds_shallow_fetch_sequence(monkeypatch, tmp_path):
    """断言 git 命令序列：init → remote add → fetch --depth 1 → checkout FETCH_HEAD。"""
    calls: list[list[str]] = []

    def fake_run(command, *, cwd=None, timeout=600):
        calls.append(list(command))
        stdout = SEEDVC_PIN if command[-2:] == ["rev-parse", "HEAD"] else ""
        return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")

    monkeypatch.setattr(svc_base, "_run", fake_run)
    resolved = svc_base.git_clone(
        "https://github.com/Plachtaa/seed-vc",
        tmp_path / "repo",
        commit=SEEDVC_PIN,
    )
    assert resolved == SEEDVC_PIN
    assert [call[:3] for call in calls[:1]] == [["git", "init", "-q"]]
    assert calls[1][3:6] == ["remote", "add", "origin"]
    assert calls[2][3:7] == ["fetch", "--depth", "1", "origin"]
    assert calls[2][7] == SEEDVC_PIN
    assert calls[3][3:6] == ["checkout", "--detach", "FETCH_HEAD"]
    assert calls[4][3:] == ["rev-parse", "HEAD"]


def test_git_clone_rejects_placeholder_and_missing_ref(tmp_path):
    for commit, ref in (("0" * 40, None), ("main", None), ("", " ")):
        try:
            svc_base.git_clone("https://example.invalid/repo", tmp_path / "r", commit=commit, ref=ref)
        except svc_base.InstallError:
            pass
        else:  # pragma: no cover - 防御性断言
            raise AssertionError(f"必须拒绝非法 pin: commit={commit!r} ref={ref!r}")
    assert not (tmp_path / "r").exists()


def test_download_weights_hf_url_atomic_and_modelscope(monkeypatch, tmp_path):
    """HF/ModelScope 直链、.part 原子落位、sha256 校验与无残留。"""
    payload = b"weight-payload"
    digest = hashlib.sha256(payload).hexdigest()
    requested: list[str] = []

    class FakeResponse(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *exc_info):
            self.close()
            return False

    def fake_urlopen(request, timeout=60):
        requested.append(request.full_url)
        return FakeResponse(payload)

    monkeypatch.setattr(svc_base.urllib.request, "urlopen", fake_urlopen)
    weight = svc_base.WeightSpec(
        id="checkpoint",
        revision=SEEDVC_HF_PIN,
        path="engines/seed-vc/checkpoints/demo.pth",
        sha256=digest,
        repo_id="Plachta/Seed-VC",
    )

    results = svc_base.download_weights([weight], tmp_path / "dest", retries=1)
    assert results[0]["sha256"] == digest
    assert results[0]["revision"] == SEEDVC_HF_PIN
    assert requested[0] == (
        "https://huggingface.co/Plachta/Seed-VC/resolve/"
        f"{SEEDVC_HF_PIN}/demo.pth"
    )
    assert (tmp_path / "dest" / "demo.pth").read_bytes() == payload
    assert not list((tmp_path / "dest").glob("*.part"))

    requested.clear()
    svc_base.download_weights(
        [weight], tmp_path / "dest-ms", modelscope=True, retries=1
    )
    assert requested[0] == (
        "https://modelscope.cn/models/Plachta/Seed-VC/resolve/"
        f"{SEEDVC_HF_PIN}/demo.pth"
    )


def test_download_weights_sha_mismatch_retries_then_fails(monkeypatch, tmp_path):
    payload = b"tampered"
    requested: list[str] = []

    class FakeResponse(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *exc_info):
            self.close()
            return False

    def fake_urlopen(request, timeout=60):
        requested.append(request.full_url)
        return FakeResponse(payload)

    monkeypatch.setattr(svc_base.urllib.request, "urlopen", fake_urlopen)
    weight = svc_base.WeightSpec(
        id="checkpoint",
        revision=SEEDVC_HF_PIN,
        path="engines/seed-vc/checkpoints/demo.pth",
        sha256="f" * 64,
        repo_id="Plachta/Seed-VC",
    )

    try:
        svc_base.download_weights([weight], tmp_path / "dest", retries=2)
    except svc_base.InstallError as exc:
        assert "权重下载失败" in str(exc)
    else:  # pragma: no cover - 防御性断言
        raise AssertionError("sha256 不符必须失败")
    assert len(requested) == 2, "失败应按 retries 重试"
    assert not (tmp_path / "dest" / "demo.pth").exists()
    assert not list((tmp_path / "dest").glob("*.part"))


def _mock_pipeline(monkeypatch, calls: list[str]):
    """替换 clone/venv/pip/download；返回权重字节哈希。"""
    weight_bytes = b"weight-bytes"
    weight_sha = hashlib.sha256(weight_bytes).hexdigest()

    def fake_clone(repo_url, dest, commit=None, ref=None, timeout=600):
        root = Path(dest)
        (root / "requirements.txt").write_text("numpy\n", encoding="utf-8")
        (root / "inference.py").write_text("# entry\n", encoding="utf-8")
        calls.append("clone")
        return SEEDVC_PIN

    def fake_venv(python_exe, venv_dir, **kwargs):
        root = Path(venv_dir)
        python = root / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        python.parent.mkdir(parents=True, exist_ok=True)
        python.write_bytes(b"")
        calls.append("venv")
        return python

    def fake_pip(*args, **kwargs):
        calls.append("pip")

    def fake_download(weights, dest_dir, **kwargs):
        target = Path(dest_dir)
        target.mkdir(parents=True, exist_ok=True)
        results = []
        for weight in weights:
            filename = Path(weight.path).name
            path = target / filename
            path.write_bytes(weight_bytes)
            results.append(
                {
                    "id": weight.id,
                    "revision": weight.revision,
                    "sha256": weight_sha,
                    "path": str(path),
                }
            )
        calls.append("weights")
        return results

    monkeypatch.setattr(svc_base, "git_clone", fake_clone)
    monkeypatch.setattr(svc_base, "create_venv", fake_venv)
    monkeypatch.setattr(svc_base, "pip_install", fake_pip)
    monkeypatch.setattr(svc_base, "download_weights", fake_download)
    return weight_sha


def test_online_install_mocked_writes_manifest_with_real_commit(monkeypatch, tmp_path, capsys):
    engine_root = tmp_path / "engines"
    monkeypatch.setattr(install_svc_engine, "_engine_root", lambda: engine_root)
    calls: list[str] = []
    weight_sha = _mock_pipeline(monkeypatch, calls)

    code = main(
        [
            "--engine",
            "seedvc",
            "--cache-dir",
            str(tmp_path / "cache"),
            "--torch-index",
            "https://download.pytorch.org/whl/cpu",
            "--json-events",
        ]
    )
    events = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.strip()]
    assert code == 0
    assert events[-1] == {"event": "exit_code", "code": 0}

    steps = [event for event in events if event.get("event") == "step"]
    names = [step["step"] for step in steps]
    assert calls == ["clone", "venv", "pip", "weights"]
    for name in ("clone", "venv", "pip", "weights", "manifest", "install"):
        assert name in names, f"缺少事件 {name}: {names}"
    assert names.index("clone") < names.index("venv") < names.index("pip") < names.index("weights")

    engine_dir = engine_root / "seed-vc"
    data = manifest.read_manifest("seedvc", engine_root)
    assert data is not None
    assert data["repo"]["commit"] == SEEDVC_PIN
    assert data["repo"]["url"] == "https://github.com/Plachtaa/seed-vc"
    assert data["weights"][0]["revision"] == SEEDVC_HF_PIN
    assert data["weights"][0]["sha256"] == weight_sha
    assert (engine_dir / ".venv").is_dir()
    assert (engine_dir / "inference.py").is_file()
    assert (engine_dir / "engine.json").is_file()
    assert manifest.manifest_reasons("seedvc", engine_root)[1] == []
    assert not list(engine_root.glob(".*.staging")), "安装成功后不得残留 staging"


def test_online_install_failure_cleans_staging_and_writes_no_manifest(
    monkeypatch, tmp_path, capsys
):
    engine_root = tmp_path / "engines"
    monkeypatch.setattr(install_svc_engine, "_engine_root", lambda: engine_root)

    def boom(*args, **kwargs):
        raise svc_base.InstallError("network down: fetch failed")

    monkeypatch.setattr(svc_base, "git_clone", boom)
    code = main(["--engine", "seedvc", "--cache-dir", str(tmp_path / "cache")])
    output = capsys.readouterr().out

    assert code == 1
    assert "network down" in output
    assert not (engine_root / "seed-vc" / "engine.json").exists()
    assert not list(engine_root.glob(".*.staging")), "失败后必须清理 staging"


def test_online_install_no_weights_is_partial_not_ready(monkeypatch, tmp_path, capsys):
    """--no-weights 仅验证 clone/venv/manifest 链路：退出 0 但 ready=false。"""
    engine_root = tmp_path / "engines"
    monkeypatch.setattr(install_svc_engine, "_engine_root", lambda: engine_root)
    calls: list[str] = []
    _mock_pipeline(monkeypatch, calls)

    code = main(
        [
            "--engine",
            "seedvc",
            "--cache-dir",
            str(tmp_path / "cache"),
            "--no-weights",
            "--no-deps",
        ]
    )
    output = capsys.readouterr().out
    assert code == 0
    assert "weights: skipped" in output
    assert "pip: skipped" in output
    assert not (engine_root / "seed-vc" / "checkpoints").exists()
    assert manifest.manifest_reasons("seedvc", engine_root)[1], "缺权重必须报告未就绪"
