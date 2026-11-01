"""确定性构建检查（Task 13）：两次干净构建后逐文件 sha256 比对。

做法：
  1. 删除 `frontend/dist`；
  2. `npm --prefix frontend run build`；
  3. 记录 `frontend/dist` 每个文件的 sha256 与大小；
  4. 重复 1–3（默认 2 轮）；
  5. 逐文件比较轮次间哈希，打印差异（缺失/多余/哈希不一致）。

用法：
    .venv\\Scripts\\python.exe tools\\check_reproducible_build.py [--runs 2]
退出码 0 = 各轮产物逐文件哈希完全相等。
"""
from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(os.path.dirname(os.path.abspath(__file__))).parent
FRONTEND = PROJECT_ROOT / "frontend"
DIST = FRONTEND / "dist"

# 影响构建结果的输入（用于检测「构建期间源码被并发修改」）
SOURCE_TREES = ["frontend/src"]
SOURCE_FILES = [
    "frontend/index.html",
    "frontend/vite.config.ts",
    "frontend/tailwind.config.ts",
    "frontend/postcss.config.js",
    "frontend/package.json",
    "frontend/package-lock.json",
    "frontend/tsconfig.json",
]


def log(level: str, message: str) -> None:
    """打印带时间戳的日志行。"""
    print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] [{level}] {message}")


def sha256_file(path: Path) -> str:
    """分块计算文件 sha256。"""
    digest = hashlib.sha256()
    with open(path, "rb") as fp:
        for chunk in iter(lambda: fp.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def source_fingerprint() -> str:
    """构建输入的指纹：src 全文件 + 配置/锁文件。"""
    items: list[str] = []
    for tree in SOURCE_TREES:
        root = PROJECT_ROOT / tree
        for current, dirs, names in os.walk(root):
            dirs[:] = [d for d in dirs if d not in {"__pycache__"}]
            for name in names:
                path = Path(current) / name
                items.append(f"{path.relative_to(PROJECT_ROOT).as_posix()}:{sha256_file(path)}")
    for rel in SOURCE_FILES:
        path = PROJECT_ROOT / rel
        if path.is_file():
            items.append(f"{rel}:{sha256_file(path)}")
    return hashlib.sha256("\n".join(sorted(items)).encode("utf-8")).hexdigest()


def dist_snapshot() -> dict[str, tuple[str, int]]:
    """返回 dist 的 {相对路径: (sha256, 字节数)} 快照。"""
    snapshot: dict[str, tuple[str, int]] = {}
    for current, dirs, names in os.walk(DIST):
        dirs[:] = [d for d in dirs if d not in {"__pycache__"}]
        for name in names:
            path = Path(current) / name
            snapshot[path.relative_to(DIST).as_posix()] = (sha256_file(path), path.stat().st_size)
    return snapshot


def run_build(index: int) -> bool:
    """执行一次干净构建，返回是否成功。"""
    npm = shutil.which("npm")
    if npm is None:
        log("ERROR", "未找到 npm，无法执行构建")
        return False
    if DIST.exists():
        shutil.rmtree(DIST)
        log("INFO", f"第 {index} 轮：已清空 frontend/dist")
    proc = subprocess.run(
        [npm, "--prefix", "frontend", "run", "build"],
        cwd=str(PROJECT_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=900,
    )
    tail = "\n".join((proc.stdout or "").strip().splitlines()[-12:])
    if proc.returncode != 0:
        log("ERROR", f"第 {index} 轮构建失败（exit={proc.returncode}）")
        print(tail)
        print((proc.stderr or "").strip()[-2000:])
        return False
    log("INFO", f"第 {index} 轮构建完成")
    print(tail)
    return True


def compare(
    base: dict[str, tuple[str, int]], other: dict[str, tuple[str, int]], label: str
) -> list[str]:
    """比较两次快照，返回差异描述列表。"""
    diffs: list[str] = []
    missing = sorted(set(base) - set(other))
    extra = sorted(set(other) - set(base))
    changed = sorted(rel for rel in set(base) & set(other) if base[rel][0] != other[rel][0])
    for rel in missing:
        diffs.append(f"仅第 1 轮存在: {rel}")
    for rel in extra:
        diffs.append(f"仅{label}存在: {rel}")
    for rel in changed:
        diffs.append(
            f"哈希不同: {rel}（{base[rel][0][:16]}… {base[rel][1]}B ≠ {other[rel][0][:16]}… {other[rel][1]}B）"
        )
    return diffs


def main() -> int:
    parser = argparse.ArgumentParser(description="两次干净构建的逐文件哈希比对")
    parser.add_argument("--runs", type=int, default=2, help="构建轮数（默认 2）")
    args = parser.parse_args()
    runs = max(1, args.runs)

    started = datetime.now()
    log("INFO", f"check_reproducible_build 开始（{runs} 轮）")

    snapshots: list[dict[str, tuple[str, int]]] = []
    for index in range(1, runs + 1):
        before = source_fingerprint()
        if not run_build(index):
            return 1
        after = source_fingerprint()
        if before != after:
            log(
                "ERROR",
                "构建期间前端源码/配置被并发修改（指纹变化），本轮结果不可判定；"
                "请在源码静止后重跑本脚本",
            )
            return 2
        snapshot = dist_snapshot()
        if not snapshot:
            log("ERROR", f"第 {index} 轮产物为空（frontend/dist 无文件）")
            return 1
        snapshots.append(snapshot)
        log("INFO", f"第 {index} 轮产物：{len(snapshot)} 个文件")

    all_diffs: list[str] = []
    base = snapshots[0]
    for offset, snapshot in enumerate(snapshots[1:], start=2):
        diffs = compare(base, snapshot, f"第 {offset} 轮")
        if diffs:
            all_diffs.extend(diffs)

    elapsed = (datetime.now() - started).total_seconds()
    if all_diffs:
        log("ERROR", f"构建不可复现，差异 {len(all_diffs)} 项：")
        for item in all_diffs[:30]:
            print(f"    {item}")
        if len(all_diffs) > 30:
            print(f"    … 其余 {len(all_diffs) - 30} 项省略")
        print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] [ERROR] FAIL（耗时 {elapsed:.2f}s）")
        return 1

    fingerprint = hashlib.sha256(
        "\n".join(f"{rel}:{digest}" for rel, (digest, _size) in sorted(base.items())).encode("utf-8")
    ).hexdigest()
    log(
        "INFO",
        f"PASS：{runs} 轮产物逐文件哈希一致（{len(base)} 个文件，指纹 {fingerprint[:16]}…，"
        f"耗时 {elapsed:.2f}s）",
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
