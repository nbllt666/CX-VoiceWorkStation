"""enginepack 离线引擎包测试（Task 11）。

覆盖：synthetic lock-only 构建、verify 通过/篡改 FAIL、synthetic 离线安装 ready、
差分包应用后哈希一致、INDEX/分层、缺 wheelhouse 非 0。

约束：全部产物落在 tmp_path；engine_root 通过 monkeypatch 重定向，
不写入真实 ``engines/``，不联网。
"""
from __future__ import annotations

import json
import os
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
    sha256_file,
)
from tools.verify_enginepack import main as verify_main, verify_pack  # noqa: E402
from workstation.services.svc import manifest  # noqa: E402

PLATFORM = "win-x64"


def _pack_name(version: str, engine: str = "seedvc", torch: str = "cpu") -> str:
    return f"{engine}-{version}-{PLATFORM}-{torch}.enginepack"


def _build_synthetic(out: Path, version: str, *extra: str) -> Path:
    """构建 synthetic 测试包，返回包路径。"""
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
            *extra,
        ]
    )
    assert code == 0
    return out / _pack_name(version)


def test_lock_only_synthetic_build_writes_lock_pack_index(tmp_path):
    out = tmp_path / "packs"
    pack = _build_synthetic(out, "0.1.0")
    assert pack.is_file()

    index = json.loads((out / "INDEX.json").read_text(encoding="utf-8"))
    entry = index["packs"][0]
    assert entry["id"] == "seedvc-0.1.0-win-x64-cpu"
    assert entry["version"] == "0.1.0"
    assert entry["platform"] == PLATFORM
    assert entry["torch"] == "cpu"
    assert entry["tier"] == "T1"
    assert entry["synthetic"] is True
    assert entry["pack_path"] == pack.name
    assert entry["sha256"] == sha256_file(pack)
    assert entry["size"] == pack.stat().st_size
    assert "created_at" in entry

    manifest_lines = (out / "MANIFEST.sha256").read_text(encoding="utf-8").splitlines()
    assert manifest_lines == [f"{sha256_file(pack)}  {pack.name}"]

    lock = read_lock_from_pack(pack, tmp_path / "extract-lock")
    assert "synthetic" not in lock  # lock 契约（additionalProperties=false）不含 synthetic 字段
    assert lock["engine_id"] == "seedvc"
    assert lock["platform"] == PLATFORM
    assert lock["torch"] == "cpu"
    assert lock["repo_commit"] == "synthetic-placeholder"
    assert lock["hf_revision"] == "synthetic"
    assert lock["pip"] == {}
    assert lock["files"]
    assert all(len(item["sha256"]) == 64 for item in lock["files"])

    # 包内 pack.meta.json 显式标记 synthetic，避免被当作真实引擎包
    meta = json.loads((tmp_path / "extract-lock" / "pack.meta.json").read_text(encoding="utf-8"))
    assert meta["synthetic"] is True
    assert meta["kind"] == "full"


def test_verify_pack_passes_and_cli_exit_zero(tmp_path, capsys):
    out = tmp_path / "packs"
    pack = _build_synthetic(out, "0.1.0")
    capsys.readouterr()  # 清空构建日志，只解析 CLI 的 JSON 输出

    result = verify_pack(pack, index_path=out / "INDEX.json", require_signature=False)
    assert result["ok"] is True
    assert result["kind"] == "full"
    assert result["synthetic"] is True
    assert result["signature"] == "unsigned"
    assert result["signature_required"] is False
    assert result["engine_id"] == "seedvc"
    assert result["pack_id"] == "seedvc-0.1.0-win-x64-cpu"
    assert result["files_checked"] >= 1
    assert result["errors"] == []

    code = verify_main(
        ["--pack", str(pack), "--index", str(out / "INDEX.json"), "--allow-unsigned"]
    )
    assert code == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True


def test_verify_pack_unsigned_fails_closed_by_default(tmp_path, capsys):
    """签名默认 fail-closed：未签名包必须失败，--allow-unsigned 才放行。"""
    out = tmp_path / "packs"
    pack = _build_synthetic(out, "0.1.0")
    capsys.readouterr()

    result = verify_pack(pack, require_signature=True)
    assert result["ok"] is False
    assert result["signature"] == "unsigned"
    assert result["signature_required"] is True
    assert any("未签名" in error for error in result["errors"])

    assert verify_main(["--pack", str(pack)]) == 1
    capsys.readouterr()  # 丢弃 fail-closed 的 JSON 输出
    assert verify_main(["--pack", str(pack), "--allow-unsigned"]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True


def test_verify_pack_detects_tampered_file(tmp_path):
    out = tmp_path / "packs"
    pack = _build_synthetic(out, "0.1.0")

    extract_dir = tmp_path / "tamper"
    extract_archive(pack, extract_dir)
    target = extract_dir / "payload" / "inference.py"
    target.write_text("# tampered\n", encoding="utf-8")
    tampered = tmp_path / "tampered.enginepack"
    create_archive(extract_dir, tampered, prefer_zstd=False)

    result = verify_pack(tampered, require_signature=False)
    assert result["ok"] is False
    assert any("哈希/大小不符" in error for error in result["errors"])
    assert verify_main(["--pack", str(tampered), "--allow-unsigned"]) == 1


def test_offline_install_synthetic_reports_ready(tmp_path, monkeypatch, capsys):
    out = tmp_path / "packs"
    engine_root = tmp_path / "engines"
    monkeypatch.setattr(install_svc_engine, "_engine_root", lambda: engine_root)

    pack = _build_synthetic(out, "0.1.0")
    capsys.readouterr()  # 清空构建日志，只保留安装事件
    code = install_svc_engine.main(
        [
            "--engine",
            "seedvc",
            "--offline",
            "--pack",
            str(pack),
            "--index",
            str(out / "INDEX.json"),
            "--allow-unsigned",
            "--json-events",
        ]
    )
    events = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.strip()]
    assert code == 0
    assert events[-1] == {"event": "exit_code", "code": 0}
    assert any(
        event.get("event") == "step" and event.get("step") == "manifest" and event.get("ready") is True
        for event in events
    )

    engine_dir = engine_root / "seed-vc"
    data = manifest.read_manifest("seedvc", engine_root)
    assert data is not None
    assert data["engine_id"] == "seedvc"
    assert data["runtime"]["venv"].endswith(".venv")
    assert (engine_dir / ".venv").is_dir()
    assert (engine_dir / "inference.py").is_file()
    assert (engine_dir / "checkpoints").is_dir()
    assert manifest.manifest_reasons("seedvc", engine_root)[1] == []

    # 不残留 staging / extract 临时目录
    assert not list(engine_root.glob(".*.staging"))
    assert not list(engine_root.glob(".*.extract"))


def test_diff_pack_applies_to_target_lock_hashes(tmp_path, monkeypatch, capsys):
    out = tmp_path / "packs"
    engine_root = tmp_path / "engines"
    monkeypatch.setattr(install_svc_engine, "_engine_root", lambda: engine_root)

    base_pack = _build_synthetic(out, "0.1.0")
    assert (
        install_svc_engine.main(
            ["--engine", "seedvc", "--offline", "--pack", str(base_pack), "--allow-unsigned"]
        )
        == 0
    )
    capsys.readouterr()

    code = build_main(
        [
            "--engine",
            "seedvc",
            "--version",
            "0.2.0",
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
    diff_pack = out / "seedvc-0.2.0-win-x64-cpu-diff-from-seedvc-0.1.0-win-x64-cpu.enginepack"
    assert diff_pack.is_file()

    result = verify_pack(diff_pack, index_path=out / "INDEX.json", require_signature=False)
    assert result["ok"] is True, result["errors"]
    assert result["kind"] == "diff"

    code = install_svc_engine.main(
        [
            "--engine",
            "seedvc",
            "--offline",
            "--pack",
            str(diff_pack),
            "--index",
            str(out / "INDEX.json"),
            "--allow-unsigned",
            "--diff",
        ]
    )
    assert code == 0
    capsys.readouterr()

    entry = (engine_root / "seed-vc" / "inference.py").read_text(encoding="utf-8")
    assert "0.2.0" in entry
    assert manifest.manifest_reasons("seedvc", engine_root)[1] == []

    # 合并结果 = 目标整包 lock 全量（payload 部分）
    target_lock = read_lock_from_pack(diff_pack, tmp_path / "extract-diff")
    for item in target_lock["files"]:
        rel = item["path"]
        if not rel.startswith("payload/"):
            continue
        installed = engine_root / "seed-vc" / rel[len("payload/") :]
        assert installed.is_file(), rel
        assert sha256_file(installed) == item["sha256"], rel


def test_tier_rules_t0_skips_pack_and_t1_limits_engine(tmp_path, capsys):
    out = tmp_path / "packs"
    assert build_main(
        ["--engine", "seedvc", "--version", "0.1.0", "--platform", PLATFORM, "--tier", "T0", "--output", str(out)]
    ) == 0
    assert not list(out.glob("*.enginepack"))
    index = json.loads((out / "INDEX.json").read_text(encoding="utf-8"))
    assert index["packs"] == []
    assert "T0" in index["tier_notes"]

    # T1 只允许 SeedVC
    assert build_main(
        [
            "--engine",
            "yingmusic",
            "--version",
            "0.1.0",
            "--platform",
            PLATFORM,
            "--output",
            str(out),
            "--lock-only",
            "--synthetic",
        ]
    ) == 2

    # CUDA 变体只在 T3（cu12x 别名 → cu124）
    assert build_main(
        [
            "--engine",
            "seedvc",
            "--version",
            "0.1.0",
            "--platform",
            PLATFORM,
            "--torch",
            "cu12x",
            "--output",
            str(out),
            "--lock-only",
            "--synthetic",
        ]
    ) == 2
    assert build_main(
        [
            "--engine",
            "seedvc",
            "--version",
            "0.1.0",
            "--platform",
            PLATFORM,
            "--torch",
            "cu12x",
            "--tier",
            "T3",
            "--output",
            str(out),
            "--lock-only",
            "--synthetic",
        ]
    ) == 0
    cuda_lock = read_lock_from_pack(out / _pack_name("0.1.0", torch="cu124"), tmp_path / "extract-cuda")
    assert cuda_lock["torch"] == "cu124"


def test_real_build_requires_local_wheelhouse_and_weights(tmp_path, capsys):
    out = tmp_path / "packs"
    common = [
        "--engine",
        "seedvc",
        "--version",
        "0.1.0",
        "--platform",
        PLATFORM,
        "--output",
        str(out),
        "--commit",
        "abc1234",
        "--hf-revision",
        "main",
    ]
    # 缺 --wheelhouse/--weights
    assert build_main(common) == 2
    # 目录不存在
    assert build_main(common + ["--wheelhouse", str(tmp_path / "nope"), "--weights", str(tmp_path / "nope2")]) == 2
    assert not list(out.glob("*.enginepack"))
