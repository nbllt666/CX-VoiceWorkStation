"""离线完整性清单测试（P0-5）：清单必须覆盖程序本体，且排除缓存/临时产物。

覆盖点：
  1. `MANIFEST_TREES` 必须包含程序本体目录，且实际能收集到条目
  2. `walk()` / `is_skipped()` 必须排除 `__pycache__`、`*.pyc`、`.venv`、
     `node_modules` 与下载缓存
  3. 已生成的 `MANIFEST.sha256` 必须含各类源码条目（回归断言，防止清单退回仅物料）
  4. 清单收集可重复（同一工作树两次收集顺序一致）
  5. wheel 版本锁 `vendor/wheelhouse-manifest.txt` 与 wheel 实体一致
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import build_offline_manifest as bom  # noqa: E402

REQUIRED_PREFIXES = (
    "workstation/",
    "contracts/",
    "deploy/",
    "desktop/lib/",
    "frontend/src/",
    "frontend/e2e/",
    "tests/",
    "tools/",
)


def _rel_files(tree: str) -> list[str]:
    """按清单口径列出某目录树下的相对路径。"""
    return [bom.rel_posix(path) for path in bom.walk(ROOT / tree)]


@pytest.mark.parametrize("prefix", REQUIRED_PREFIXES)
def test_manifest_trees_cover_core_code(prefix: str) -> None:
    tree = prefix.rstrip("/")
    assert tree in bom.MANIFEST_TREES, f"{tree} 未纳入 MANIFEST_TREES"
    rels = _rel_files(tree)
    assert rels, f"{tree} 未收集到任何文件（目录缺失或排除规则过宽）"
    assert all(rel.startswith(prefix) for rel in rels)


def test_walk_excludes_caches_and_transients() -> None:
    for tree in ("workstation", "frontend/src", "desktop/lib", "contracts"):
        for rel in _rel_files(tree):
            assert "__pycache__" not in rel, f"{rel} 不应进入清单"
            assert not rel.endswith((".pyc", ".pyo")), f"{rel} 不应进入清单"
    assert bom.is_skipped("workstation/__pycache__/config.cpython-313.pyc")
    assert bom.is_skipped("workstation/api/handler.pyc")
    assert bom.is_skipped(".venv/Lib/site-packages/anyio/__init__.py")
    assert bom.is_skipped("frontend/src/node_modules/pkg/index.js")
    assert bom.is_skipped("vendor/engine-cache/seedvc-clone/README.md")
    assert bom.is_skipped("data/music/drafts/draft_1.json")
    assert not bom.is_skipped("workstation/config.py")


def test_manifest_file_covers_core_code() -> None:
    manifest = ROOT / bom.MANIFEST_NAME
    if not manifest.is_file():
        pytest.skip("MANIFEST.sha256 尚未生成")
    entries = [
        line.split(None, 1)[1].strip()
        for line in manifest.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    assert entries, "MANIFEST.sha256 为空"
    for prefix in REQUIRED_PREFIXES:
        hits = [entry for entry in entries if entry.startswith(prefix)]
        assert hits, f"MANIFEST.sha256 未覆盖 {prefix}"
    assert not any("__pycache__" in entry or entry.endswith(".pyc") for entry in entries)


def test_manifest_covers_desktop_shell_root_files() -> None:
    """GN-004 F3：desktop 根文件（安全边界所在）必须进清单，不能只覆盖 lib/renderer/scripts。"""
    for rel in (
        "desktop/main.js",
        "desktop/preload.js",
        "desktop/package.json",
        "desktop/electron-builder.yml",
    ):
        assert rel in bom.MANIFEST_FILES, f"{rel} 未纳入 MANIFEST_FILES"
    manifest = ROOT / bom.MANIFEST_NAME
    if not manifest.is_file():
        pytest.skip("MANIFEST.sha256 尚未生成")
    entries = {
        line.split(None, 1)[1].strip()
        for line in manifest.read_text(encoding="utf-8").splitlines()
        if line.strip()
    }
    for rel in ("desktop/main.js", "desktop/preload.js"):
        assert rel in entries, f"MANIFEST.sha256 未收录 {rel}"


def test_check_mode_detects_stale_entries() -> None:
    """`--check` 的差异计算：哈希变化、条目增删都应被识别。"""
    base = "a" * 64 + "  workstation/config.py\n" + "b" * 64 + "  contracts/README.md\n"
    assert bom._stale_paths(base, base) == []
    changed = base.replace("a" * 64, "c" * 64)
    assert bom._stale_paths(base, changed) == ["workstation/config.py"]
    added = base + "d" * 64 + "  desktop/main.js\n"
    assert bom._stale_paths(base, added) == ["desktop/main.js"]


def test_manifest_collection_is_repeatable() -> None:
    first = [rel for rel, _path in bom.collect(["workstation", "contracts"], bom.MANIFEST_FILES)]
    second = [rel for rel, _path in bom.collect(["workstation", "contracts"], bom.MANIFEST_FILES)]
    assert first == second
    assert first == sorted(first)


def test_wheelhouse_lock_matches_wheels() -> None:
    lock = ROOT / bom.WHEELHOUSE_LOCK_NAME
    if not lock.is_file():
        pytest.skip(f"{bom.WHEELHOUSE_LOCK_NAME} 尚未生成")
    declared = [line.strip() for line in lock.read_text(encoding="utf-8").splitlines() if line.strip()]
    expected = [f"{name}=={version}" for name, version in bom.wheelhouse_lock_entries()]
    assert declared == expected
