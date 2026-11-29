"""离线包清单与构建元数据生成（Task 13）。

职责（只读源码，只写清单/元数据文件）：
  1. 默认：生成 `MANIFEST.sha256`（程序本体 + 离线物料 + 关键脚本）、
     `checksums.sha256`（核心交付物）与 `vendor/wheelhouse-manifest.txt`
     （wheel 版本锁 `name==version`，由 wheel 实体反推，禁止手写）。
  2. `--build-info`：生成 `frontend/build-info.json`（构建时间、git/版本、
     node/npm/vite、dist 逐文件 sha256 与整体指纹）。
  3. `--npm-cache-manifest`：生成 `vendor/npm-cache-manifest.json`
     （package-lock 哈希 + 缓存内 tarball 清单）。
  4. `--all`：以上全部。

清单覆盖范围（P0-5）：`MANIFEST.sha256` 必须同时覆盖**程序本体**
（`workstation/` / `contracts/` / `deploy/` / `desktop/{lib,renderer,scripts}/` /
`frontend/src/`）与**离线物料**（`vendor/` / `frontend/dist/`），否则改动后端
源码后 `tools/verify_offline.py` 仍会 PASS，交付介质被篡改不可发现。

用法：
    .venv\\Scripts\\python.exe tools\\build_offline_manifest.py [--all]
    .venv\\Scripts\\python.exe tools\\build_offline_manifest.py --build-info
    .venv\\Scripts\\python.exe tools\\build_offline_manifest.py --check
`--check` 为只读模式：不写任何文件，仅校验三份清单（wheel 锁 / MANIFEST /
checksums）是否与当前工作树一致，过期或缺失即非 0 退出——用于提交前强制拦截
「改了源码忘重建清单」。
退出码 0 = 生成成功 / 校验一致。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

PROJECT_ROOT = Path(os.path.dirname(os.path.abspath(__file__))).parent

MANIFEST_NAME = "MANIFEST.sha256"
CHECKSUMS_NAME = "checksums.sha256"
BUILD_INFO_NAME = "frontend/build-info.json"
NPM_CACHE_MANIFEST_NAME = "vendor/npm-cache-manifest.json"
WHEELHOUSE_LOCK_NAME = "vendor/wheelhouse-manifest.txt"

# MANIFEST 覆盖范围：程序本体（源码/契约/部署/桌面壳/前端源码）+ 离线物料 + 关键脚本
MANIFEST_TREES = [
    "workstation",
    "contracts",
    "deploy",
    "desktop/lib",
    "desktop/renderer",
    "desktop/scripts",
    "frontend/src",
    "frontend/e2e",
    "tests",
    "tools",
    "vendor",
    "frontend/dist",
]
MANIFEST_FILES = [
    "start.bat",
    "install-offline.bat",
    "requirements.txt",
    "pyproject.toml",
    "config.default.json",
    "Dockerfile",
    ".dockerignore",
    "frontend/package.json",
    "frontend/package-lock.json",
    # 桌面壳根文件（GN-004 F3：此前只覆盖 lib/renderer/scripts，main.js 被篡改
    # 不会触发任何门禁，而 P0-47/48/50 的安全边界正落在 main.js / preload.js）
    "desktop/main.js",
    "desktop/preload.js",
    "desktop/package.json",
    "desktop/package-lock.json",
    "desktop/electron-builder.yml",
    "desktop/playwright.config.ts",
    "desktop/README.md",
    "tools/build_offline_manifest.py",
    "tools/verify_offline.py",
    "tools/check_reproducible_build.py",
    "tools/verify_migration.py",
]

# checksums 覆盖范围：核心交付物（不含 npm 缓存内部文件）
CHECKSUMS_TREES = ["frontend/dist", "vendor/wheelhouse"]
CHECKSUMS_FILES = [
    "start.bat",
    "install-offline.bat",
    "requirements.txt",
    "frontend/package.json",
    "frontend/package-lock.json",
    "vendor/wheelhouse-manifest.txt",
    "tools/build_offline_manifest.py",
    "tools/verify_offline.py",
    "tools/check_reproducible_build.py",
]

# 不参与哈希的文件（会随每次运行变化，或本身是清单）
SKIP_SUFFIXES = {".log", ".pyc", ".pyo", ".tmp", ".swp"}
SKIP_DIR_NAMES = {
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".git",
    ".venv",
    "node_modules",
    "test-results",
}
# 整树排除（可由网络重建的下载缓存 / 用户运行时数据，不进交付清单）
# - data/：用户数据区（草稿/曲库/上传），随使用变化，不属交付介质
# - vendor/engine-cache：引擎克隆探针缓存（约 1.7 GB），属开发期物料（P2-2 另案）
# - vendor/npm-cache/_logs：npm 运行日志
SKIP_TREE_PREFIXES = (
    "data/",
    "vendor/engine-cache",
    "vendor/npm-cache/_logs",
    # tools/ffmpeg*：开发期下载的 ffmpeg 可执行文件与解包临时目录（可由
    # tools/setup_separation.py 重建），不属交付介质
    "tools/ffmpeg",
    "tools/ffmpeg-tmp",
)
SKIP_EXACT = {
    MANIFEST_NAME,
    CHECKSUMS_NAME,
    BUILD_INFO_NAME,
}


def now_local() -> datetime:
    """带本地时区的当前时间。"""
    return datetime.now().astimezone()


def sha256_file(path: Path) -> str:
    """分块计算文件 sha256（返回十六进制小写）。"""
    digest = hashlib.sha256()
    with open(path, "rb") as fp:
        for chunk in iter(lambda: fp.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_text(text: str) -> str:
    """计算文本的 sha256（UTF-8）。"""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def rel_posix(path: Path) -> str:
    """相对项目根的正斜杠路径。"""
    return path.relative_to(PROJECT_ROOT).as_posix()


def is_skipped(rel: str) -> bool:
    """判断相对路径是否应从清单中排除（缓存/临时产物/整树排除项）。"""
    if rel in SKIP_EXACT:
        return True
    if rel.startswith(SKIP_TREE_PREFIXES):
        return True
    if Path(rel).suffix in SKIP_SUFFIXES:
        return True
    parts = rel.split("/")
    if any(part in SKIP_DIR_NAMES for part in parts):
        return True
    return False


def walk(root: Path) -> list[Path]:
    """递归列出 root 下的普通文件（跳过缓存/日志/清单自身）。

    目录名与顺序统一处理：缓存目录在遍历前剪枝，最终结果按相对路径排序，
    保证同一工作树两次生成字节一致。
    """
    files: list[Path] = []
    if not root.is_dir():
        return files
    for current, dirs, names in os.walk(root):
        dirs[:] = sorted(
            d
            for d in dirs
            if d not in SKIP_DIR_NAMES
            and not rel_posix(Path(current) / d).startswith(SKIP_TREE_PREFIXES)
        )
        for name in sorted(names):
            path = Path(current) / name
            rel = rel_posix(path)
            if is_skipped(rel):
                continue
            files.append(path)
    return files


def collect(trees: list[str], extra_files: list[str]) -> list[tuple[str, Path]]:
    """收集 (相对路径, 绝对路径) 列表，按相对路径排序。"""
    items: list[tuple[str, Path]] = []
    for tree in trees:
        items.extend((rel_posix(p), p) for p in walk(PROJECT_ROOT / tree))
    for rel in extra_files:
        path = PROJECT_ROOT / rel
        if path.is_file() and not is_skipped(rel):
            items.append((rel, path))
    return sorted(items, key=lambda item: item[0])


def manifest_text(items: list[tuple[str, Path]]) -> str:
    """构造 `<sha256>  <relpath>` 清单文本（LF，末尾单换行）。"""
    lines = [f"{sha256_file(path)}  {rel}" for rel, path in items]
    return "\n".join(lines) + ("\n" if lines else "")


def write_manifest(rel_name: str, items: list[tuple[str, Path]]) -> int:
    """写入 `<sha256>  <relpath>` 清单（LF、UTF-8 无 BOM），返回条目数。"""
    text = manifest_text(items)
    target = PROJECT_ROOT / rel_name
    with open(target, "w", encoding="utf-8", newline="\n") as fp:
        fp.write(text)
    return len(text.splitlines())


def parse_wheel_filename(filename: str) -> tuple[str, str]:
    """解析 PEP 427 wheel 文件名 → (PEP 503 归一化分发名, 版本)。

    `pydantic_core-2.50.2-cp313-cp313-win_amd64.whl` → `("pydantic-core", "2.50.2")`。
    分发名本身可能含 `-`，故以「首个以数字开头的段」作为版本起点，
    避免把 build tag 或 python tag 误当版本。
    """
    stem = filename[:-4] if filename.endswith(".whl") else filename
    segments = stem.split("-")
    name_parts: list[str] = []
    for segment in segments:
        if segment and segment[0].isdigit():
            break
        name_parts.append(segment)
    name = re.sub(r"[-_.]+", "-", "-".join(name_parts)).lower()
    rest = segments[len(name_parts) :]
    return name, (rest[0] if rest else "")


def wheelhouse_lock_entries() -> list[tuple[str, str]]:
    """vendor/wheelhouse/*.whl 的 (归一化名, 版本) 列表，按名字升序。"""
    wheel_dir = PROJECT_ROOT / "vendor" / "wheelhouse"
    if not wheel_dir.is_dir():
        return []
    return sorted(parse_wheel_filename(path.name) for path in wheel_dir.glob("*.whl"))


def wheelhouse_lock_text() -> str:
    """由 wheel 实体构造版本锁文本 `name==version`（按名字升序，末尾单换行）。"""
    lines = [f"{name}=={version}" for name, version in wheelhouse_lock_entries()]
    return "\n".join(lines) + ("\n" if lines else "")


def write_wheelhouse_lock() -> int:
    """由 wheel 实体生成版本锁 `name==version`（单一真相源，禁止手写）。

    该锁是 `tools/verify_offline.py` 校验「wheel 版本 == 锁」的基准：锁与介质
    由同一次生成写入，此后任何 wheel 被替换/新增/删除都会在校验时 FAIL。
    """
    text = wheelhouse_lock_text()
    target = PROJECT_ROOT / WHEELHOUSE_LOCK_NAME
    target.parent.mkdir(parents=True, exist_ok=True)
    with open(target, "w", encoding="utf-8", newline="\n") as fp:
        fp.write(text)
    return len(text.splitlines())


def dist_files() -> list[tuple[str, Path]]:
    """frontend/dist 下的全部产物（相对 root/dist 的路径, 绝对路径）。"""
    dist = PROJECT_ROOT / "frontend" / "dist"
    return sorted(
        ((p.relative_to(dist).as_posix(), p) for p in walk(dist)),
        key=lambda item: item[0],
    )


def run_capture(args: list[str], cwd: Path | None = None) -> str | None:
    """运行命令并返回 stdout（失败返回 None）。Windows 下按 PATH 解析 npm.cmd 等可执行文件。"""
    if os.sep not in args[0] and "/" not in args[0]:
        resolved = shutil.which(args[0])
        if resolved is None:
            return None
        args = [resolved, *args[1:]]
    try:
        proc = subprocess.run(
            args,
            cwd=str(cwd or PROJECT_ROOT),
            capture_output=True,
            text=True,
            timeout=30,
            encoding="utf-8",
            errors="replace",
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    return proc.stdout.strip()


def git_info() -> dict:
    """采集 git 提交/分支/脏标记；无提交的仓库按 unknown 记录。"""
    commit = run_capture(["git", "rev-parse", "HEAD"])
    branch = run_capture(["git", "rev-parse", "--abbrev-ref", "HEAD"]) or run_capture(
        ["git", "symbolic-ref", "--short", "HEAD"]
    ) or "unknown"
    commit_time = run_capture(["git", "show", "-s", "--format=%cI", "HEAD"]) if commit else None
    status = run_capture(["git", "status", "--porcelain"])
    return {
        "commit": commit,
        "commit_short": commit[:12] if commit else None,
        "branch": branch,
        "commit_time": commit_time,
        "dirty": bool(status) if status is not None else None,
        "dirty_entries": len(status.splitlines()) if status else 0,
        "note": None if commit else "仓库尚无提交（git rev-parse HEAD 失败），commit 记为 null",
    }


def package_versions() -> dict:
    """读取前端依赖版本（package-lock 优先，node_modules 兜底）。"""
    lock_path = PROJECT_ROOT / "frontend" / "package-lock.json"
    pkg_path = PROJECT_ROOT / "frontend" / "package.json"
    versions: dict = {"package_lock_sha256": None, "frontend_version": None}
    if lock_path.is_file():
        versions["package_lock_sha256"] = sha256_file(lock_path)
        try:
            lock = json.loads(lock_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            lock = {}
        for name in ("vite", "typescript", "react"):
            info = lock.get("packages", {}).get(f"node_modules/{name}", {})
            if info.get("version"):
                versions[name] = info["version"]
    if pkg_path.is_file():
        try:
            versions["frontend_version"] = json.loads(pkg_path.read_text(encoding="utf-8")).get("version")
        except (OSError, json.JSONDecodeError):
            pass
    for name in ("vite", "typescript"):
        if name not in versions:
            mod = PROJECT_ROOT / "frontend" / "node_modules" / name / "package.json"
            if mod.is_file():
                try:
                    versions[name] = json.loads(mod.read_text(encoding="utf-8")).get("version")
                except (OSError, json.JSONDecodeError):
                    pass
    versions["node"] = run_capture(["node", "--version"], cwd=PROJECT_ROOT / "frontend")
    versions["npm"] = run_capture(["npm", "--version"], cwd=PROJECT_ROOT / "frontend")
    return versions


def build_info() -> dict:
    """构造 frontend/build-info.json 内容。"""
    files = dist_files()
    entries = {rel: sha256_file(path) for rel, path in files}
    fingerprint = sha256_text("\n".join(f"{rel}:{digest}" for rel, digest in sorted(entries.items())))
    stamp = now_local()
    return {
        "schema_version": 1,
        "generated_at": stamp.isoformat(timespec="seconds"),
        "generated_at_utc": stamp.astimezone(timezone.utc).isoformat(timespec="seconds"),
        "timezone": stamp.strftime("%z"),
        "frontend_version": package_versions().get("frontend_version"),
        "git": git_info(),
        "toolchain": {
            "node": package_versions().get("node"),
            "npm": package_versions().get("npm"),
            "vite": package_versions().get("vite"),
            "typescript": package_versions().get("typescript"),
            "python": sys.version.split()[0],
        },
        "inputs": {
            "package_lock_sha256": package_versions().get("package_lock_sha256"),
            "requirements_sha256": sha256_file(PROJECT_ROOT / "requirements.txt")
            if (PROJECT_ROOT / "requirements.txt").is_file()
            else None,
        },
        "dist_dir": "frontend/dist",
        "dist_file_count": len(entries),
        "dist_total_bytes": sum(path.stat().st_size for _, path in files),
        "dist_fingerprint": fingerprint,
        "dist_files": entries,
        "build_command": "npm --prefix frontend run build（vite build，base=/ui/）",
        "reproducible": {
            "checked_by": "tools/check_reproducible_build.py",
            "method": "两次干净构建后逐文件 sha256 比对",
        },
    }


TARBALL_RE = re.compile(r"make-fetch-happen:request-cache:(https://[^\s\"\\]+\.tgz)")


def npm_cache_tarballs() -> list[str]:
    """从 npm 缓存 index-v5 中提取已缓存 tarball 的 URL（去重排序）。"""
    cache = PROJECT_ROOT / "vendor" / "npm-cache"
    urls: set[str] = set()
    index_root = cache / "_cacache" / "index-v5"
    if not index_root.is_dir():
        return []
    for current, _dirs, names in os.walk(index_root):
        for name in names:
            path = Path(current) / name
            try:
                text = path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            urls.update(TARBALL_RE.findall(text))
    return sorted(urls)


def npm_cache_manifest() -> dict:
    """构造 vendor/npm-cache-manifest.json 内容。"""
    cache = PROJECT_ROOT / "vendor" / "npm-cache"
    files = [p for p in cache.rglob("*") if p.is_file()] if cache.is_dir() else []
    lock = PROJECT_ROOT / "frontend" / "package-lock.json"
    tarballs = npm_cache_tarballs()
    stamp = now_local()
    return {
        "schema_version": 1,
        "generated_at": stamp.isoformat(timespec="seconds"),
        "cache_dir": "vendor/npm-cache",
        "populate_command": (
            "npm --prefix frontend ci --cache vendor/npm-cache --prefer-offline"
        ),
        "offline_install_command": (
            "npm --prefix frontend ci --offline --cache vendor/npm-cache"
        ),
        "npm_version": run_capture(["npm", "--version"], cwd=PROJECT_ROOT / "frontend"),
        "node_version": run_capture(["node", "--version"], cwd=PROJECT_ROOT / "frontend"),
        "package_lock": {
            "path": "frontend/package-lock.json",
            "sha256": sha256_file(lock) if lock.is_file() else None,
            "lockfile_version": (
                json.loads(lock.read_text(encoding="utf-8")).get("lockfileVersion")
                if lock.is_file()
                else None
            ),
        },
        "cache_file_count": len(files),
        "cache_total_bytes": sum(p.stat().st_size for p in files),
        "tarball_count": len(tarballs),
        "tarballs": tarballs,
    }


def _digest_map(text: str) -> dict[str, str]:
    """把清单文本解析为 {相对路径: sha256}（忽略空行与畸形行）。"""
    entries: dict[str, str] = {}
    for line in text.splitlines():
        digest, sep, rel = line.partition("  ")
        if sep and digest:
            entries[rel] = digest
    return entries


def _stale_paths(actual: str, expected: str) -> list[str]:
    """两份清单文本的差异路径（新增/删除/哈希变化），按路径排序。"""
    actual_map, expected_map = _digest_map(actual), _digest_map(expected)
    return sorted(
        rel
        for rel in set(actual_map) | set(expected_map)
        if actual_map.get(rel) != expected_map.get(rel)
    )


def check_targets() -> list[tuple[str, str]]:
    """三份清单的 (相对路径, 期望文本)，顺序与生成一致（轮锁先于 checksums）。"""
    return [
        (WHEELHOUSE_LOCK_NAME, wheelhouse_lock_text()),
        (MANIFEST_NAME, manifest_text(collect(MANIFEST_TREES, MANIFEST_FILES))),
        (CHECKSUMS_NAME, manifest_text(collect(CHECKSUMS_TREES, CHECKSUMS_FILES))),
    ]


def check_manifests() -> int:
    """只读校验三份清单是否与当前工作树一致（不写盘；过期/缺失返回 1）。

    与生成共用同一套遍历与文本构造，保证「校验基准 == 生成结果」；差异按路径
    列出（最多 5 条示例），便于定位是哪次改动未重建清单。
    """
    stamp = now_local().strftime("%Y-%m-%d %H:%M:%S")
    targets = check_targets()
    stale: list[str] = []
    for rel, expected in targets:
        target = PROJECT_ROOT / rel
        if not target.is_file():
            print(f"[{stamp}] [ERROR] {rel} 缺失，请先运行 tools/build_offline_manifest.py")
            stale.append(rel)
            continue
        diff = _stale_paths(target.read_text(encoding="utf-8"), expected)
        if diff:
            print(f"[{stamp}] [ERROR] {rel} 已过期（{len(diff)} 条差异；示例: {', '.join(diff[:5])}）")
            stale.append(rel)
        else:
            print(f"[{stamp}] [INFO] {rel} 与工作树一致")
    if stale:
        print(f"[{stamp}] [ERROR] 离线清单校验未通过（{len(stale)}/{len(targets)} 份过期）")
        return 1
    print(f"[{stamp}] [INFO] 离线清单校验通过（{len(targets)} 份一致）")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="生成离线清单与构建元数据")
    parser.add_argument("--build-info", action="store_true", help="生成 frontend/build-info.json")
    parser.add_argument(
        "--npm-cache-manifest", action="store_true", help="生成 vendor/npm-cache-manifest.json"
    )
    parser.add_argument("--all", action="store_true", help="以上全部 + 两份 sha256 清单")
    parser.add_argument(
        "--check",
        action="store_true",
        help="只读校验三份清单是否与当前工作树一致（不写盘，过期非 0 退出）",
    )
    args = parser.parse_args()
    if args.check:
        return check_manifests()
    do_all = args.all or not (args.build_info or args.npm_cache_manifest)

    stamp = now_local().strftime("%Y-%m-%d %H:%M:%S")
    started = datetime.now()

    if args.npm_cache_manifest or args.all:
        data = npm_cache_manifest()
        target = PROJECT_ROOT / NPM_CACHE_MANIFEST_NAME
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
        )
        print(f"[{stamp}] [INFO] 写入 {NPM_CACHE_MANIFEST_NAME}（tarball={data['tarball_count']}）")

    if args.build_info or args.all:
        info = build_info()
        target = PROJECT_ROOT / BUILD_INFO_NAME
        target.write_text(
            json.dumps(info, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
        )
        print(
            f"[{stamp}] [INFO] 写入 {BUILD_INFO_NAME}"
            f"（dist 文件={info['dist_file_count']}，指纹={info['dist_fingerprint'][:16]}…）"
        )

    if do_all:
        # 顺序敏感：版本锁先写，两份清单后写（checksums 收录版本锁的哈希）
        count = write_wheelhouse_lock()
        print(f"[{stamp}] [INFO] 写入 {WHEELHOUSE_LOCK_NAME}（{count} 条 name==version）")
        count = write_manifest(MANIFEST_NAME, collect(MANIFEST_TREES, MANIFEST_FILES))
        print(f"[{stamp}] [INFO] 写入 {MANIFEST_NAME}（{count} 条）")
        count = write_manifest(CHECKSUMS_NAME, collect(CHECKSUMS_TREES, CHECKSUMS_FILES))
        print(f"[{stamp}] [INFO] 写入 {CHECKSUMS_NAME}（{count} 条）")

    elapsed = (datetime.now() - started).total_seconds()
    print(f"[{stamp}] [INFO] build_offline_manifest 完成，耗时 {elapsed:.2f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
