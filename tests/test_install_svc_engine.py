"""安装器 CLI 测试：dry-run 计划、json-events、未知引擎、在线安装执行器（全 mock）、离线签名策略。"""
from __future__ import annotations

import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from tools import install_svc_engine  # noqa: E402
from tools.build_enginepack import (  # noqa: E402
    create_archive,
    extract_archive,
    main as build_main,
    read_lock_from_pack,
)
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


# ---------------------------------------------------------------------------
# 离线差分包：包内路径越界拒绝 + staging 原子替换（审查报告 P1 批次 2）
# ---------------------------------------------------------------------------

PLATFORM = "win-x64"
_PAYLOAD_PREFIX = "payload/"
_VENV_SENTINEL = "venv-sentinel.txt"


def _sha256(path: Path) -> str:
    """独立计算 sha256（不复用被测模块，避免被 monkeypatch 污染）。"""
    digest = hashlib.sha256()
    with open(path, "rb") as fp:
        for chunk in iter(lambda: fp.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _snapshot(root: Path) -> dict[str, str]:
    """目录内全部文件（含 .venv）的「相对路径 → sha256」。"""
    return {
        path.relative_to(root).as_posix(): _sha256(path)
        for path in sorted(root.rglob("*"))
        if path.is_file()
    }


def _payload_files(target: Path) -> set[str]:
    """.venv 之外的已安装文件相对路径集合。"""
    return {
        path.relative_to(target).as_posix()
        for path in target.rglob("*")
        if path.is_file() and ".venv" not in path.relative_to(target).parts
    }


def _residue(engine_root: Path) -> list[str]:
    """staging / extract / backup / diff-backup 残留目录名。"""
    if not engine_root.is_dir():
        return []
    return sorted(
        path.name
        for path in engine_root.iterdir()
        if path.name.startswith(".") or path.name.endswith(".backup")
    )


def _build_synthetic_pack(out: Path, version: str) -> Path:
    """构建 synthetic 整包（与 tests/test_enginepack.py 同一套路）。"""
    code = build_main(
        [
            "--engine",
            "seedvc",
            "--version",
            version,
            "--platform",
            PLATFORM,
            "--torch",
            "cpu",
            "--output",
            str(out),
            "--lock-only",
            "--synthetic",
        ]
    )
    assert code == 0
    return out / f"seedvc-{version}-{PLATFORM}-cpu.enginepack"


def _build_diff_pack(out: Path, base_pack: Path, version: str, base_version: str) -> Path:
    """基于基包构建 synthetic 差分包。"""
    code = build_main(
        [
            "--engine",
            "seedvc",
            "--version",
            version,
            "--platform",
            PLATFORM,
            "--torch",
            "cpu",
            "--output",
            str(out),
            "--lock-only",
            "--synthetic",
            "--diff-from",
            str(base_pack),
        ]
    )
    assert code == 0
    return out / (
        f"seedvc-{version}-{PLATFORM}-cpu-diff-from-seedvc-{base_version}-{PLATFORM}-cpu.enginepack"
    )


def _repack(
    workdir: Path,
    source: Path,
    name: str,
    *,
    deletions: list[str] | None = None,
    lock_mutator=None,
) -> Path:
    """解包 → 篡改 deletions.json / engine.lock.json → 重新打包（tar.gz）。

    ``deletions_sha256`` 同步重算，使篡改后的包仍能通过 ``verify_enginepack``
    （越界路径校验属于安装器职责，verify 不兜底 —— 见变更文档第一章）。
    """
    extract = workdir / "repack"
    if extract.exists():
        shutil.rmtree(extract)
    extract_archive(source, extract)
    if deletions is not None:
        deletions_path = extract / "deletions.json"
        deletions_path.write_text(
            json.dumps({"schema_version": 1, "paths": deletions}, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        meta_path = extract / "pack.meta.json"
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        meta["deletions_sha256"] = _sha256(deletions_path)
        meta_path.write_text(
            json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
        )
    if lock_mutator is not None:
        lock_path = extract / "engine.lock.json"
        lock = json.loads(lock_path.read_text(encoding="utf-8"))
        lock_mutator(lock)
        lock_path.write_text(
            json.dumps(lock, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
        )
    target = workdir / name
    if target.exists():
        target.unlink()
    create_archive(extract, target, prefer_zstd=False)
    return target


def _prepare_base(tmp_path: Path, monkeypatch) -> tuple[Path, Path]:
    """安装 0.1.0 synthetic 基包，返回 (包输出目录, 引擎根目录)。"""
    out = tmp_path / "packs"
    engine_root = tmp_path / "engines"
    monkeypatch.setattr(install_svc_engine, "_engine_root", lambda: engine_root)
    base_pack = _build_synthetic_pack(out, "0.1.0")
    assert (
        main(["--engine", "seedvc", "--offline", "--pack", str(base_pack), "--allow-unsigned"]) == 0
    )
    return out, engine_root


def test_diff_deletions_out_of_bounds_rejected(tmp_path, monkeypatch, capsys):
    """deletions.json 含越界路径 → 整包拒绝，engines/<id> 之外文件不得被删。"""
    out, engine_root = _prepare_base(tmp_path, monkeypatch)
    base_pack = out / f"seedvc-0.1.0-{PLATFORM}-cpu.enginepack"
    diff_pack = _build_diff_pack(out, base_pack, "0.2.0", "0.1.0")
    capsys.readouterr()

    target = engine_root / "seed-vc"
    outside = tmp_path / "evil.txt"
    inside_parent = engine_root / "evil.txt"
    outside.write_text("outer-sentinel\n", encoding="utf-8")
    inside_parent.write_text("parent-sentinel\n", encoding="utf-8")
    before = _snapshot(target)

    evil = _repack(
        tmp_path,
        diff_pack,
        "evil-deletions.enginepack",
        deletions=[
            "..\\..\\evil.txt",
            "/etc/passwd",
            "C:\\Windows\\x",
            "payload/../../evil.txt",
        ],
    )
    capsys.readouterr()
    code = main(
        [
            "--engine",
            "seedvc",
            "--offline",
            "--pack",
            str(evil),
            "--allow-unsigned",
            "--diff",
            "--json-events",
        ]
    )
    output = capsys.readouterr().out
    events = [json.loads(line) for line in output.splitlines() if line.strip()]
    errors = [event for event in events if event.get("event") == "error"]

    assert code == 1
    assert events[-1] == {"event": "exit_code", "code": 1}
    assert any(event.get("code") == "DIFF_APPLY_FAILED" for event in errors)
    assert any("越界路径" in event.get("message", "") for event in errors)
    assert outside.is_file(), "engines/<id> 之外的文件不得被删除"
    assert inside_parent.is_file(), "engines/ 下的兄弟文件不得被删除"
    assert _snapshot(target) == before, "越界包被拒绝后目标目录必须逐字节不变"
    assert _residue(engine_root) == [], "拒绝后不得残留 staging/extract/backup"


def test_diff_lock_path_out_of_bounds_rejected(tmp_path, monkeypatch, capsys):
    """lock.files[].path 含越界路径 → 整包拒绝，目标目录不变。"""
    out, engine_root = _prepare_base(tmp_path, monkeypatch)
    base_pack = out / f"seedvc-0.1.0-{PLATFORM}-cpu.enginepack"
    diff_pack = _build_diff_pack(out, base_pack, "0.2.0", "0.1.0")
    capsys.readouterr()

    target = engine_root / "seed-vc"
    outside = tmp_path / "evil.txt"
    outside.write_text("outer-sentinel\n", encoding="utf-8")
    before = _snapshot(target)

    def _add_escaping_entry(lock: dict) -> None:
        lock["files"].append(
            {"path": "payload/../../evil.txt", "sha256": "0" * 64, "size": 0}
        )

    evil = _repack(
        tmp_path,
        diff_pack,
        "evil-lock.enginepack",
        lock_mutator=_add_escaping_entry,
    )
    capsys.readouterr()
    code = main(
        [
            "--engine",
            "seedvc",
            "--offline",
            "--pack",
            str(evil),
            "--allow-unsigned",
            "--diff",
            "--json-events",
        ]
    )
    events = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.strip()]
    errors = [event for event in events if event.get("event") == "error"]
    joined = " ".join(json.dumps(event, ensure_ascii=False) for event in errors)

    assert code == 1
    # 契约 1.1.0 收紧后，越界 lock 路径会在 schema 校验层就被拒（PACK_INVALID），
    # 不再一定走到安装器的 DIFF_APPLY_FAILED——只要求「被拒 + 原因含该路径」。
    assert errors, joined
    assert "evil.txt" in joined, joined
    assert outside.is_file()
    assert _snapshot(target) == before
    assert _residue(engine_root) == []


def test_diff_lock_unknown_root_entry_rejected(tmp_path, monkeypatch, capsys):
    """lock.files 含未知根级路径（非 payload/ 且非 pack.meta.json）→ 整包拒绝。"""
    out, engine_root = _prepare_base(tmp_path, monkeypatch)
    base_pack = out / f"seedvc-0.1.0-{PLATFORM}-cpu.enginepack"
    diff_pack = _build_diff_pack(out, base_pack, "0.2.0", "0.1.0")
    capsys.readouterr()

    target = engine_root / "seed-vc"
    before = _snapshot(target)

    def _add_root_entry(lock: dict) -> None:
        lock["files"].append({"path": "evil.py", "sha256": "0" * 64, "size": 0})

    evil = _repack(
        tmp_path,
        diff_pack,
        "evil-root-lock.enginepack",
        lock_mutator=_add_root_entry,
    )
    capsys.readouterr()
    code = main(
        [
            "--engine",
            "seedvc",
            "--offline",
            "--pack",
            str(evil),
            "--allow-unsigned",
            "--diff",
            "--json-events",
        ]
    )
    events = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.strip()]
    errors = [event for event in events if event.get("event") == "error"]
    joined = " ".join(json.dumps(event, ensure_ascii=False) for event in errors)

    assert code == 1
    assert errors, joined
    assert "evil.py" in joined, joined
    assert _snapshot(target) == before, "整包拒绝后目标目录必须逐字节不变"
    assert _residue(engine_root) == []


def test_diff_pack_success_keeps_venv_and_complete_file_set(tmp_path, monkeypatch, capsys):
    """成功应用差分包：文件集合 = 旧文件 + 新增/变更 - 删除；.venv 保留；清单已更新。"""
    out, engine_root = _prepare_base(tmp_path, monkeypatch)
    base_pack = out / f"seedvc-0.1.0-{PLATFORM}-cpu.enginepack"
    target = engine_root / "seed-vc"

    # .venv 哨兵：证明是整体搬迁而非重建；legacy 文件：证明 deletions 生效
    venv_sentinel = target / ".venv" / _VENV_SENTINEL
    venv_sentinel.write_text("keep-venv\n", encoding="utf-8")
    legacy = target / "legacy.py"
    legacy.write_text("# 旧版本废弃文件\n", encoding="utf-8")
    legacy_sub = target / "sub" / "old.txt"
    legacy_sub.parent.mkdir(parents=True, exist_ok=True)
    legacy_sub.write_text("旧版本废弃子目录文件\n", encoding="utf-8")

    old_manifest = manifest.read_manifest("seedvc", engine_root)
    assert old_manifest is not None

    diff_pack = _build_diff_pack(out, base_pack, "0.2.0", "0.1.0")
    target_lock = read_lock_from_pack(diff_pack, tmp_path / "extract-diff-lock")
    capsys.readouterr()

    applied = _repack(
        tmp_path,
        diff_pack,
        "clean.enginepack",
        deletions=["payload/legacy.py", "payload/sub/old.txt"],
    )
    capsys.readouterr()
    code = main(
        ["--engine", "seedvc", "--offline", "--pack", str(applied), "--allow-unsigned", "--diff"]
    )
    assert code == 0, capsys.readouterr().out

    # 1) 文件集合 = 目标 lock 的 payload 全量 + engine.json（legacy 已删除）
    expected = {
        item["path"][len(_PAYLOAD_PREFIX) :]
        for item in target_lock["files"]
        if item["path"].startswith(_PAYLOAD_PREFIX)
    }
    expected.add(manifest.MANIFEST_FILENAME)
    assert _payload_files(target) == expected
    assert not legacy.exists() and not legacy_sub.exists()
    assert not (target / "sub").exists()

    # 2) 逐文件哈希 = 目标整包 lock
    for item in target_lock["files"]:
        rel = item["path"]
        if not rel.startswith(_PAYLOAD_PREFIX):
            continue
        installed = target / rel[len(_PAYLOAD_PREFIX) :]
        assert installed.is_file(), rel
        assert _sha256(installed) == item["sha256"], rel

    # 3) .venv 保留（哨兵仍在）且清单已更新
    assert venv_sentinel.is_file(), ".venv 必须整体保留"
    new_manifest = manifest.read_manifest("seedvc", engine_root)
    assert new_manifest is not None
    new_sha = next(
        item["sha256"]
        for item in target_lock["files"]
        if item["path"].startswith(f"{_PAYLOAD_PREFIX}checkpoints/")
    )
    assert new_manifest["weights"][0]["sha256"] == new_sha
    assert new_manifest["weights"][0]["sha256"] != old_manifest["weights"][0]["sha256"]
    assert manifest.manifest_reasons("seedvc", engine_root)[1] == []
    assert _residue(engine_root) == []


def test_diff_pack_hash_mismatch_leaves_target_untouched(tmp_path, monkeypatch, capsys):
    """失败注入（合并哈希不符）：target 逐字节不变，无 backup/staging 残留。"""
    out, engine_root = _prepare_base(tmp_path, monkeypatch)
    base_pack = out / f"seedvc-0.1.0-{PLATFORM}-cpu.enginepack"
    target = engine_root / "seed-vc"
    venv_sentinel = target / ".venv" / _VENV_SENTINEL
    venv_sentinel.write_text("keep-venv\n", encoding="utf-8")

    diff_pack = _build_diff_pack(out, base_pack, "0.2.0", "0.1.0")
    before = _snapshot(target)
    capsys.readouterr()

    real_sha = install_svc_engine._sha256_file

    def fake_sha(path):
        return "0" * 64 if Path(path).name == "requirements.txt" else real_sha(path)

    monkeypatch.setattr(install_svc_engine, "_sha256_file", fake_sha)
    code = main(
        ["--engine", "seedvc", "--offline", "--pack", str(diff_pack), "--allow-unsigned", "--diff"]
    )
    output = capsys.readouterr().out

    assert code == 1
    assert "合并结果哈希不符" in output
    assert _snapshot(target) == before, "失败后目标目录必须逐字节不变"
    assert venv_sentinel.is_file()
    assert _residue(engine_root) == []


def test_diff_pack_commit_failure_restores_venv(tmp_path, monkeypatch, capsys):
    """commit 抛异常：.venv 必须回迁，target 恢复为完整旧版本，无 backup 残留。"""
    out, engine_root = _prepare_base(tmp_path, monkeypatch)
    base_pack = out / f"seedvc-0.1.0-{PLATFORM}-cpu.enginepack"
    target = engine_root / "seed-vc"
    venv_sentinel = target / ".venv" / _VENV_SENTINEL
    venv_sentinel.write_text("keep-venv\n", encoding="utf-8")

    diff_pack = _build_diff_pack(out, base_pack, "0.2.0", "0.1.0")
    before = _snapshot(target)
    capsys.readouterr()

    def boom_commit(staging: Path, target_dir: Path) -> None:
        """模拟 _commit_staging 在 staging → target 阶段失败（target 已先改名）。"""
        backup = target_dir.with_name(target_dir.name + ".backup")
        target_dir.rename(backup)
        try:
            raise RuntimeError("injected: staging → target 失败")
        finally:
            if backup.exists() and not target_dir.exists():
                backup.rename(target_dir)

    monkeypatch.setattr(install_svc_engine, "_commit_staging", boom_commit)
    code = main(
        ["--engine", "seedvc", "--offline", "--pack", str(diff_pack), "--allow-unsigned", "--diff"]
    )
    output = capsys.readouterr().out

    assert code == 1
    assert "injected" in output
    assert venv_sentinel.is_file(), ".venv 必须在失败后回迁"
    assert _snapshot(target) == before, "失败后 target 必须仍是完整旧版本"
    assert _residue(engine_root) == []

