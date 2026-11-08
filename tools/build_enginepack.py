"""enginepack 离线引擎包构建（Task 11，T11.1 / T11.4）。

构建态工具，**绝不联网**：所有输入必须是本机已有目录。

输入：
  ``--wheelhouse <dir>`` 本地 wheelhouse（真实构建必需）
  ``--weights <dir>``    本地权重目录（真实构建必需）
  ``--repo-dir <dir>``   本地仓库快照（缺省取 ``engines/<引擎目录名>``）
输出（``--output``，缺省读配置 ``enginepack.dist_dir``）：
  ``<pack_id>.enginepack``    tar.zst（zstd 不可用或 ``--tar`` 时回退 tar.gz）
  ``<pack_id>.lock.json``     ``--lock-only`` 时单出的锁文件
  ``INDEX.json``              包索引（id/version/platform/torch/pack_path/sha256/size/...）
  ``MANIFEST.sha256``         输出目录内全部 enginepack 的 sha256 清单
  ``<pack>.minisig``          ``--sign-key`` 且 minisign 可用时的签名

包里固定包含：
  ``engine.lock.json``  符合 ``contracts/enginepack-lock.schema.json`` 1.0.0
  ``pack.meta.json``    构建元数据（synthetic / tier / kind / compression）
  ``payload/``          安装后落到 ``engines/<引擎目录>/`` 的文件（含 ``checkpoints/``、
                        ``wheelhouse/``、仓库快照）

测试/链路验证：``--lock-only --synthetic`` 生成只含 lock + 占位文件的最小包，
并显式标记 ``synthetic: true``；该包**不得**被当作真实引擎包分发。

用法：
    .venv\\Scripts\\python.exe tools\\build_enginepack.py --engine seedvc --version 0.1.0 \\
        --platform win-x64 --torch cpu --wheelhouse vendor\\engine-wheels\\seedvc \\
        --weights vendor\\engine-weights\\seedvc --commit <sha> --hf-revision <rev>
    .venv\\Scripts\\python.exe tools\\build_enginepack.py --engine seedvc --version 0.1.0 \\
        --lock-only --synthetic --output dist\\enginepacks
退出码 0 = 成功；2 = 参数/输入缺失；1 = 构建或校验失败。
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
import tarfile
import tempfile
import time
from datetime import datetime
from pathlib import Path
from typing import Any

_TOOLS_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _TOOLS_DIR.parent
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))
if str(_TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(_TOOLS_DIR))

try:
    from svc_engines.base import ENGINE_CATALOG, get_plugin
except ImportError:  # 以脚本方式运行
    from tools.svc_engines.base import ENGINE_CATALOG, get_plugin

_START = time.monotonic()

LOCK_SCHEMA_PATH = _PROJECT_ROOT / "contracts" / "enginepack-lock.schema.json"
LOCK_NAME = "engine.lock.json"
PACK_META_NAME = "pack.meta.json"
PAYLOAD_DIR = "payload"
DELETIONS_NAME = "deletions.json"
INDEX_NAME = "INDEX.json"
MANIFEST_NAME = "MANIFEST.sha256"
INDEX_SCHEMA_VERSION = 1

PLATFORMS = ("win-x64", "linux-x64", "any")
TORCH_VARIANTS = ("cpu", "cu121", "cu124", "cu128", "any")
TORCH_ALIASES = {"cu12x": "cu124"}
TIERS = ("T0", "T1", "T2", "T3")

TIER_NOTES: dict[str, str] = {
    "T0": "基础物料（vendor/wheelhouse + frontend/dist），不产出 enginepack",
    "T1": "SeedVC（默认构建层级）",
    "T2": "SeedVC + YingMusic-SVC",
    "T3": "T2 + CUDA（cu12x torch 变体）",
}

TIER_ENGINES: dict[str, tuple[str, ...]] = {
    "T1": ("seedvc",),
    "T2": ("seedvc", "yingmusic"),
    "T3": ("seedvc", "yingmusic"),
}

# 复制仓库快照时排除的目录/文件（venv、权重、安装产物不属于仓库快照）
_REPO_EXCLUDE_DIRS = {".venv", "__pycache__", ".git", "checkpoints", "wheelhouse"}
_REPO_EXCLUDE_FILES = {"engine.json"}

_WHEEL_SUFFIX = ".whl"


def _log(level: str, message: str) -> None:
    """[timestamp] [INFO/ERROR] [elapsed] 终端输出格式。"""
    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    elapsed = time.monotonic() - _START
    print(f"[{timestamp}] [{level}] [{elapsed:.1f}s] {message}", flush=True)


# ---------------------------------------------------------------------------
# 通用工具（verify_enginepack / install_svc_engine 复用）
# ---------------------------------------------------------------------------
def sha256_file(path: Path) -> str:
    """分块计算文件 sha256（十六进制小写）。"""
    digest = hashlib.sha256()
    with open(path, "rb") as fp:
        for chunk in iter(lambda: fp.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def now_iso() -> str:
    """带本地时区的 ISO 8601 时间（秒精度）。"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _zstandard_module() -> Any | None:
    """返回 zstandard 模块（未安装则 None）。"""
    try:
        import zstandard  # type: ignore[import-not-found]

        return zstandard
    except Exception:  # noqa: BLE001 - 可选依赖
        return None


def zstd_command() -> str | None:
    """返回可用的 zstd 可执行文件路径（无则 None）。"""
    return shutil.which("zstd")


def zstd_available() -> bool:
    """zstd 是否可用（Python 模块或 CLI 任一）。"""
    return _zstandard_module() is not None or zstd_command() is not None


def _zstd_compress_file(source: Path, target: Path) -> bool:
    """压缩单文件为 zstd；成功返回 True。"""
    module = _zstandard_module()
    if module is not None:
        try:
            with open(source, "rb") as src, open(target, "wb") as dst:
                module.ZstdCompressor(level=19).copy_stream(src, dst)
            return True
        except Exception:  # noqa: BLE001 - 回退 CLI
            if target.exists():
                target.unlink()
    command = zstd_command()
    if command is None:
        return False
    proc = subprocess.run(
        [command, "-q", "-f", "-19", "-T0", "-o", str(target), str(source)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return proc.returncode == 0 and target.is_file()


def _zstd_decompress_file(source: Path, target: Path) -> bool:
    """解压 zstd 单文件；成功返回 True。"""
    module = _zstandard_module()
    if module is not None:
        try:
            with open(source, "rb") as src, open(target, "wb") as dst:
                module.ZstdDecompressor().copy_stream(src, dst)
            return True
        except Exception:  # noqa: BLE001 - 回退 CLI
            if target.exists():
                target.unlink()
    command = zstd_command()
    if command is None:
        return False
    proc = subprocess.run(
        [command, "-d", "-q", "-f", "-o", str(target), str(source)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return proc.returncode == 0 and target.is_file()


def compression_of(path: Path) -> str:
    """按魔数判断压缩格式：zst / gz / tar。"""
    with open(path, "rb") as fp:
        magic = fp.read(4)
    if magic[:4] == b"\x28\xb5\x2f\xfd":
        return "zst"
    if magic[:2] == b"\x1f\x8b":
        return "gz"
    return "tar"


def create_archive(stage: Path, archive_path: Path, *, prefer_zstd: bool = True) -> str:
    """把 stage 目录打包为 tar.zst（或 tar.gz），返回实际压缩格式。"""
    members = sorted(
        (path for path in stage.rglob("*") if path.is_file()),
        key=lambda path: path.relative_to(stage).as_posix(),
    )
    use_zstd = prefer_zstd and zstd_available()
    if use_zstd:
        raw_tar = archive_path.with_name(archive_path.name + ".tar.tmp")
        try:
            with tarfile.open(raw_tar, "w") as handle:
                for path in members:
                    handle.add(path, arcname=path.relative_to(stage).as_posix(), recursive=False)
            if _zstd_compress_file(raw_tar, archive_path):
                return "zst"
            _log("WARN", "zstd 压缩失败，回退 tar.gz")
        finally:
            if raw_tar.exists():
                raw_tar.unlink()
    with tarfile.open(archive_path, "w:gz", compresslevel=6) as handle:
        for path in members:
            handle.add(path, arcname=path.relative_to(stage).as_posix(), recursive=False)
    return "gz"


def extract_archive(archive_path: Path, dest_dir: Path) -> str:
    """解包 enginepack 到 dest_dir，返回压缩格式；拒绝路径穿越。"""
    dest_dir.mkdir(parents=True, exist_ok=True)
    kind = compression_of(archive_path)
    if kind == "zst":
        raw_tar = archive_path.with_name(archive_path.name + ".tar.tmp")
        try:
            if not _zstd_decompress_file(archive_path, raw_tar):
                raise RuntimeError(f"zstd 不可用，无法解包: {archive_path}")
            with tarfile.open(raw_tar, "r:") as handle:
                handle.extractall(dest_dir, filter="data")
        finally:
            if raw_tar.exists():
                raw_tar.unlink()
        return "zst"
    mode = "r:gz" if kind == "gz" else "r:"
    with tarfile.open(archive_path, mode) as handle:
        handle.extractall(dest_dir, filter="data")
    return kind


def lock_schema_errors(lock: dict[str, Any]) -> list[str]:
    """用 enginepack-lock 契约校验锁文件，返回错误列表（空=合法）。"""
    try:
        from jsonschema import Draft7Validator, FormatChecker
    except ImportError:  # 兜底：至少校验必填字段
        required = (
            "pack_id",
            "engine_id",
            "version",
            "platform",
            "torch",
            "repo_commit",
            "hf_revision",
            "files",
            "pip",
            "created_at",
        )
        missing = [key for key in required if key not in lock]
        return [f"缺少字段: {key}" for key in missing] or (
            [] if lock.get("files") else ["files 不能为空"]
        )

    schema = json.loads(LOCK_SCHEMA_PATH.read_text(encoding="utf-8"))
    validator = Draft7Validator(schema, format_checker=FormatChecker())
    return [
        f"{list(error.path)}: {error.message}"
        for error in sorted(validator.iter_errors(lock), key=lambda item: list(item.path))
    ]


def collect_files(root: Path) -> list[dict[str, Any]]:
    """列出 root 下全部文件的 (相对路径, sha256, size)，按路径排序。"""
    rows: list[dict[str, Any]] = []
    for path in sorted(root.rglob("*"), key=lambda item: item.relative_to(root).as_posix()):
        if not path.is_file():
            continue
        rows.append(
            {
                "path": path.relative_to(root).as_posix(),
                "sha256": sha256_file(path),
                "size": path.stat().st_size,
            }
        )
    return rows


def read_lock_from_pack(pack_path: Path, workdir: Path) -> dict[str, Any]:
    """从 enginepack 中读取 engine.lock.json（解包到 workdir）。"""
    extract_archive(pack_path, workdir)
    lock_path = workdir / LOCK_NAME
    if not lock_path.is_file():
        raise RuntimeError(f"包内缺少 {LOCK_NAME}: {pack_path}")
    data = json.loads(lock_path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise RuntimeError(f"{LOCK_NAME} 必须是 JSON 对象: {pack_path}")
    return data


def read_index(index_path: Path) -> dict[str, Any]:
    """读取 INDEX.json；缺失或非法时返回空索引。"""
    if not index_path.is_file():
        return {"schema_version": INDEX_SCHEMA_VERSION, "packs": []}
    try:
        data = json.loads(index_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"schema_version": INDEX_SCHEMA_VERSION, "packs": []}
    if not isinstance(data, dict) or not isinstance(data.get("packs"), list):
        return {"schema_version": INDEX_SCHEMA_VERSION, "packs": []}
    return data


def _tier_summary(packs: list[dict[str, Any]]) -> dict[str, list[str]]:
    summary: dict[str, list[str]] = {tier: [] for tier in TIERS}
    for entry in packs:
        tier = entry.get("tier") or "T1"
        summary.setdefault(tier, []).append(entry.get("id", ""))
    return summary


def write_index(index_path: Path, entry: dict[str, Any] | None = None) -> dict[str, Any]:
    """原子更新 INDEX.json（同 id 覆盖），返回写入后的索引。"""
    index = read_index(index_path)
    packs = [item for item in index["packs"] if isinstance(item, dict)]
    if entry is not None:
        packs = [item for item in packs if item.get("id") != entry.get("id")]
        packs.append(entry)
    packs.sort(key=lambda item: str(item.get("id", "")))
    index = {
        "schema_version": INDEX_SCHEMA_VERSION,
        "updated_at": now_iso(),
        "tier_notes": TIER_NOTES,
        "packs": packs,
        "tiers": _tier_summary(packs),
    }
    index_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = index_path.with_suffix(".json.tmp")
    tmp_path.write_text(
        json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    os.replace(tmp_path, index_path)
    return index


def write_manifest(output_dir: Path) -> int:
    """重写 MANIFEST.sha256：输出目录内全部 *.enginepack 的 sha256。"""
    packs = sorted(output_dir.glob("*.enginepack"), key=lambda path: path.name)
    lines = [f"{sha256_file(path)}  {path.name}" for path in packs]
    target = output_dir / MANIFEST_NAME
    with open(target, "w", encoding="utf-8", newline="\n") as fp:
        fp.write("\n".join(lines) + ("\n" if lines else ""))
    return len(lines)


def sign_pack(pack_path: Path, sign_key: str) -> bool:
    """minisign 签名（不可用时返回 False，由调用方标记 unsigned）。"""
    command = shutil.which("minisign")
    if command is None:
        return False
    proc = subprocess.run(
        [command, "-Sm", str(pack_path), "-s", sign_key],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return proc.returncode == 0 and pack_path.with_name(pack_path.name + ".minisig").is_file()


def _resolve_path(value: str | None, *, default: Path | None = None) -> Path | None:
    """相对路径锚定项目根；绝对路径原样返回。"""
    if not value:
        return default
    candidate = Path(value).expanduser()
    return candidate if candidate.is_absolute() else _PROJECT_ROOT / candidate


def _default_output_dir() -> Path:
    """配置 ``enginepack.dist_dir`` 优先，失败回退 ``dist/enginepacks``。"""
    try:
        from workstation.config import get_settings

        configured = get_settings().enginepack.dist_dir
        if configured:
            resolved = _resolve_path(configured)
            if resolved is not None:
                return resolved
    except Exception:  # noqa: BLE001 - 构建器不得因配置异常中断
        pass
    return _PROJECT_ROOT / "dist" / "enginepacks"


def _host_platform() -> str:
    return "win-x64" if os.name == "nt" else "linux-x64"


def _normalize_torch(value: str) -> str:
    return TORCH_ALIASES.get(value, value)


def _wheel_versions(wheelhouse: Path) -> dict[str, str]:
    """从 wheel 文件名解析 pip 精确版本（包名 → 版本）。"""
    versions: dict[str, str] = {}
    for wheel in sorted(wheelhouse.glob(f"*{_WHEEL_SUFFIX}")):
        parts = wheel.name[: -len(_WHEEL_SUFFIX)].split("-")
        if len(parts) >= 2 and parts[1]:
            versions[parts[0]] = parts[1]
    return versions


def _copy_tree_filtered(source: Path, target: Path) -> None:
    """复制仓库快照（排除 venv / 权重 / 安装产物 / 缓存）。"""
    target.mkdir(parents=True, exist_ok=True)
    for current, dirs, names in os.walk(source):
        dirs[:] = [
            name
            for name in dirs
            if name not in _REPO_EXCLUDE_DIRS and not name.startswith(".venv-")
        ]
        current_path = Path(current)
        rel_dir = current_path.relative_to(source)
        (target / rel_dir).mkdir(parents=True, exist_ok=True)
        for name in names:
            if name in _REPO_EXCLUDE_FILES or name.endswith(".pyc"):
                continue
            shutil.copy2(current_path / name, target / rel_dir / name)


def _copy_all_files(source: Path, target: Path) -> int:
    """把目录下全部文件复制到 target（保持相对路径），返回文件数。"""
    copied = 0
    for path in sorted(source.rglob("*"), key=lambda item: item.relative_to(source).as_posix()):
        if not path.is_file():
            continue
        destination = target / path.relative_to(source)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, destination)
        copied += 1
    return copied


def _synthetic_payload(payload: Path, plugin: Any, pack_id: str) -> None:
    """写入 synthetic 占位文件（入口 + 权重），内容随 pack_id 变化以便差分。"""
    entry_name = plugin.entry_hint or "inference.py"
    entry = payload / entry_name
    entry.parent.mkdir(parents=True, exist_ok=True)
    entry.write_text(f"# synthetic placeholder — {pack_id}\n", encoding="utf-8")

    weight_name = "synthetic.pth"
    if getattr(plugin, "weights", None):
        weight_name = Path(plugin.weights[0].path).name
    weight = payload / "checkpoints" / weight_name
    weight.parent.mkdir(parents=True, exist_ok=True)
    weight.write_text(f"SYNTHETIC_PLACEHOLDER {pack_id}\n", encoding="utf-8")

    requirements = payload / "requirements.txt"
    requirements.write_text(
        f"# synthetic placeholder（不安装任何依赖）— {pack_id}\n", encoding="utf-8"
    )


def _pack_meta(
    *,
    pack_id: str,
    engine_id: str,
    tier: str,
    synthetic: bool,
    kind: str = "full",
    compression: str = "zst",
    base_pack_id: str | None = None,
    deletions_sha256: str | None = None,
) -> dict[str, Any]:
    meta: dict[str, Any] = {
        "schema_version": 1,
        "pack_id": pack_id,
        "kind": kind,
        "engine_id": engine_id,
        "tier": tier,
        "synthetic": synthetic,
        "compression": compression,
        "created_at": now_iso(),
    }
    if synthetic:
        meta["note"] = "synthetic 测试包：仅用于链路验证，不得作为真实引擎包分发"
    if base_pack_id:
        meta["base_pack_id"] = base_pack_id
    if deletions_sha256:
        meta["deletions_sha256"] = deletions_sha256
    return meta


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )


def _validate_engine(engine: str) -> bool:
    return engine in ENGINE_CATALOG


def _validate_tier(tier: str, engine: str, torch_variant: str) -> str | None:
    """校验分层与引擎/torch 组合；返回错误信息或 None。"""
    if tier not in TIERS:
        return f"不支持的 --tier: {tier}（可选: {', '.join(TIERS)}）"
    if tier == "T0":
        return None
    allowed = TIER_ENGINES.get(tier, ())
    if engine not in allowed:
        return f"--tier {tier} 仅允许引擎 {', '.join(allowed)}；当前 {engine}"
    if torch_variant.startswith("cu") and tier != "T3":
        return f"CUDA 变体（{torch_variant}）属于 T3，当前 --tier {tier}"
    return None


def _build_full_stage(
    *,
    stage: Path,
    args: argparse.Namespace,
    plugin: Any,
    pack_id: str,
    torch_variant: str,
    synthetic: bool,
) -> dict[str, Any]:
    """构造目标包 stage（payload + pack.meta.json + engine.lock.json）。"""
    payload = stage / PAYLOAD_DIR
    payload.mkdir(parents=True, exist_ok=True)

    if synthetic:
        _synthetic_payload(payload, plugin, pack_id)
    else:
        repo_dir = _resolve_path(args.repo_dir) or (_PROJECT_ROOT / "engines" / plugin.dir_name)
        if not repo_dir.is_dir():
            raise RuntimeError(f"仓库快照目录不存在: {repo_dir}（用 --repo-dir 指定）")
        _copy_tree_filtered(repo_dir, payload)
        copied = _copy_all_files(_resolve_path(args.weights), payload / "checkpoints")  # type: ignore[arg-type]
        if copied == 0:
            _log("WARN", f"权重目录为空: {args.weights}")
        copied = _copy_all_files(_resolve_path(args.wheelhouse), payload / "wheelhouse")  # type: ignore[arg-type]
        if copied == 0:
            _log("WARN", f"wheelhouse 为空: {args.wheelhouse}")

    meta = _pack_meta(
        pack_id=pack_id,
        engine_id=args.engine,
        tier=args.tier,
        synthetic=synthetic,
        kind="full",
    )
    _write_json(stage / PACK_META_NAME, meta)

    files = collect_files(stage)
    if not files:
        raise RuntimeError("payload 为空，无法生成 engine.lock.json（files 至少 1 项）")

    wheelhouse = payload / "wheelhouse"
    lock: dict[str, Any] = {
        "pack_id": pack_id,
        "engine_id": args.engine,
        "version": args.version,
        "platform": args.platform,
        "torch": torch_variant,
        "repo_commit": args.commit,
        "hf_revision": args.hf_revision,
        "files": files,
        "pip": {} if synthetic else _wheel_versions(wheelhouse),
        "created_at": now_iso(),
    }
    problems = lock_schema_errors(lock)
    if problems:
        raise RuntimeError("engine.lock.json 不符合契约: " + "; ".join(problems))

    _write_json(stage / LOCK_NAME, lock)
    return lock


def _build_diff_stage(
    *,
    stage: Path,
    full_stage: Path,
    lock: dict[str, Any],
    args: argparse.Namespace,
    base_pack: Path,
    pack_id: str,
    synthetic: bool,
) -> None:
    """基于目标 stage 与基包生成差分包 stage。"""
    workdir = stage.parent / (stage.name + "-base")
    if workdir.exists():
        shutil.rmtree(workdir)
    try:
        base_lock = read_lock_from_pack(base_pack, workdir)
    finally:
        if workdir.exists():
            shutil.rmtree(workdir, ignore_errors=True)

    old = {
        item["path"]: item
        for item in base_lock.get("files", [])
        if isinstance(item, dict) and str(item.get("path", "")).startswith(f"{PAYLOAD_DIR}/")
    }
    new = {
        item["path"]: item
        for item in lock["files"]
        if str(item.get("path", "")).startswith(f"{PAYLOAD_DIR}/")
    }
    changed = sorted(
        path
        for path, item in new.items()
        if path not in old or old[path].get("sha256") != item.get("sha256")
    )
    deletions = sorted(path for path in old if path not in new)

    for rel in changed:
        source = full_stage / rel
        destination = stage / rel
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)

    deletions_payload = {"schema_version": 1, "paths": deletions}
    _write_json(stage / DELETIONS_NAME, deletions_payload)

    meta = _pack_meta(
        pack_id=pack_id,
        engine_id=args.engine,
        tier=args.tier,
        synthetic=synthetic,
        kind="diff",
        base_pack_id=base_lock.get("pack_id", ""),
        deletions_sha256=sha256_file(stage / DELETIONS_NAME),
    )
    meta["target_pack_id"] = lock["pack_id"]
    meta["changed_count"] = len(changed)
    meta["deletion_count"] = len(deletions)
    _write_json(stage / PACK_META_NAME, meta)
    _write_json(stage / LOCK_NAME, lock)
    _log(
        "INFO",
        f"差分包：{len(changed)} 个新增/变更、{len(deletions)} 个删除（基包 {base_lock.get('pack_id')}）",
    )


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="构建离线引擎包（enginepack）")
    parser.add_argument("--engine", required=True, help="引擎 id：seedvc | yingmusic")
    parser.add_argument("--version", required=True, help="引擎包版本（语义版本号 x.y.z）")
    parser.add_argument("--platform", default=_host_platform(), choices=PLATFORMS, help="目标平台")
    parser.add_argument("--torch", default="cpu", help="torch 变体：cpu | cu12x | cu121 | cu124 | cu128")
    parser.add_argument("--output", default=None, help="输出目录（缺省读配置 enginepack.dist_dir）")
    parser.add_argument("--wheelhouse", default=None, help="本地 wheelhouse 目录（真实构建必需）")
    parser.add_argument("--weights", default=None, help="本地权重目录（真实构建必需）")
    parser.add_argument("--repo-dir", default=None, help="本地仓库快照（缺省 engines/<引擎目录>）")
    parser.add_argument("--commit", default=None, help="引擎仓库固定 commit")
    parser.add_argument("--hf-revision", default=None, help="权重固定 revision")
    parser.add_argument("--sign-key", default=None, help="minisign 私钥路径（可选）")
    parser.add_argument("--lock-only", action="store_true", help="只生成 engine.lock.json")
    parser.add_argument(
        "--synthetic",
        action="store_true",
        help="生成 synthetic 占位包（必须与 --lock-only 同用，仅用于链路验证）",
    )
    parser.add_argument("--diff-from", default=None, help="基包路径，生成文件级差分包")
    parser.add_argument("--tier", default="T1", choices=TIERS, help="分层：T0 | T1 | T2 | T3")
    parser.add_argument("--tar", action="store_true", help="强制 tar.gz（不使用 zstd）")
    return parser


def main(argv: list[str] | None = None) -> int:
    """CLI 入口；0=成功，2=参数/输入缺失，1=构建失败。"""
    args = _build_parser().parse_args(argv)

    if not _validate_engine(args.engine):
        _log("ERROR", f"未知引擎: {args.engine}（可选: {', '.join(ENGINE_CATALOG)}）")
        return 2
    if not re.match(r"^\d+\.\d+\.\d+$", args.version):
        _log("ERROR", f"--version 必须是 x.y.z 形式: {args.version}")
        return 2
    args.torch = _normalize_torch(args.torch)
    if args.torch not in TORCH_VARIANTS:
        _log("ERROR", f"不支持的 --torch: {args.torch}（可选: {', '.join(TORCH_VARIANTS)}）")
        return 2
    tier_problem = _validate_tier(args.tier, args.engine, args.torch)
    if tier_problem:
        _log("ERROR", tier_problem)
        return 2
    if args.synthetic and not args.lock_only:
        _log("ERROR", "--synthetic 必须与 --lock-only 同用（避免伪装真实引擎包）")
        return 2
    if args.diff_from and args.lock_only and not args.synthetic:
        _log("ERROR", "--diff-from 需要完整构建（不能与 --lock-only 同用）")
        return 2

    output_dir = _resolve_path(args.output) or _default_output_dir()
    output_dir.mkdir(parents=True, exist_ok=True)
    index_path = output_dir / INDEX_NAME

    if args.tier == "T0":
        write_index(index_path)
        _log("INFO", "T0 仅包含基础物料说明（vendor/wheelhouse + frontend/dist），不产出 enginepack")
        return 0

    pack_id = f"{args.engine}-{args.version}-{args.platform}-{args.torch}"
    synthetic = bool(args.synthetic)

    if synthetic:
        args.commit = args.commit or "synthetic-placeholder"
        args.hf_revision = args.hf_revision or "synthetic"
    else:
        if not args.commit:
            _log("ERROR", "真实构建必须显式提供 --commit（固定 commit）")
            return 2
        if not args.hf_revision:
            _log("ERROR", "真实构建必须显式提供 --hf-revision（固定权重 revision）")
            return 2
        for flag, value in (("--wheelhouse", args.wheelhouse), ("--weights", args.weights)):
            if not value:
                _log("ERROR", f"真实构建必须提供 {flag} <dir>（本工具不联网下载）")
                return 2
            resolved = _resolve_path(value)
            if resolved is None or not resolved.is_dir():
                _log("ERROR", f"{flag} 目录不存在: {resolved}")
                return 2

    try:
        plugin = get_plugin(args.engine)
    except KeyError:
        _log("ERROR", f"未知引擎: {args.engine}")
        return 2

    if args.lock_only and not synthetic:
        stage = Path(tempfile.mkdtemp(prefix=f"enginepack-{pack_id}-", dir=str(output_dir)))
        try:
            lock = _build_full_stage(
                stage=stage,
                args=args,
                plugin=plugin,
                pack_id=pack_id,
                torch_variant=args.torch,
                synthetic=False,
            )
            target = output_dir / f"{pack_id}.lock.json"
            _write_json(target, lock)
            _log("INFO", f"已生成锁文件 {target.name}（{len(lock['files'])} 个文件）")
            return 0
        except Exception as exc:  # noqa: BLE001 - 构建失败必须非 0
            _log("ERROR", f"锁文件生成失败: {exc}")
            return 1
        finally:
            shutil.rmtree(stage, ignore_errors=True)

    stage = Path(tempfile.mkdtemp(prefix=f"enginepack-{pack_id}-", dir=str(output_dir)))
    try:
        lock = _build_full_stage(
            stage=stage,
            args=args,
            plugin=plugin,
            pack_id=pack_id,
            torch_variant=args.torch,
            synthetic=synthetic,
        )

        build_stage = stage
        build_id = pack_id
        kind = "full"
        base_pack: Path | None = None
        if args.diff_from:
            base_pack = _resolve_path(args.diff_from)
            if base_pack is None or not base_pack.is_file():
                _log("ERROR", f"基包不存在: {base_pack}")
                return 2
            base_lock = read_lock_from_pack(base_pack, stage.parent / (stage.name + "-basecheck"))
            shutil.rmtree(stage.parent / (stage.name + "-basecheck"), ignore_errors=True)
            if base_lock.get("engine_id") != args.engine:
                _log("ERROR", f"基包引擎不匹配: {base_lock.get('engine_id')} != {args.engine}")
                return 2
            diff_stage = stage.parent / (stage.name + "-diff")
            if diff_stage.exists():
                shutil.rmtree(diff_stage)
            diff_stage.mkdir(parents=True)
            _build_diff_stage(
                stage=diff_stage,
                full_stage=stage,
                lock=lock,
                args=args,
                base_pack=base_pack,
                pack_id=f"{pack_id}-diff-from-{base_lock.get('pack_id')}",
                synthetic=synthetic,
            )
            build_stage = diff_stage
            build_id = f"{pack_id}-diff-from-{base_lock.get('pack_id')}"
            kind = "diff"

        pack_path = output_dir / f"{build_id}.enginepack"
        compression = create_archive(build_stage, pack_path, prefer_zstd=not args.tar)
        size = pack_path.stat().st_size
        digest = sha256_file(pack_path)
        _log("INFO", f"已生成 {pack_path.name}（{compression}，{size} 字节，sha256={digest[:16]}…）")

        signed = False
        if args.sign_key:
            signed = sign_pack(pack_path, args.sign_key)
            if signed:
                _log("INFO", f"minisign 签名完成: {pack_path.name}.minisig")
            else:
                _log("WARN", "minisign 不可用或签名失败，包标记为 unsigned")

        entry: dict[str, Any] = {
            "id": build_id,
            "engine": args.engine,
            "version": args.version,
            "platform": args.platform,
            "torch": args.torch,
            "tier": args.tier,
            "kind": kind,
            "synthetic": synthetic,
            "signed": signed,
            "pack_path": pack_path.name,
            "sha256": digest,
            "size": size,
            "created_at": now_iso(),
        }
        if base_pack is not None:
            entry["base_pack"] = base_pack.name
        write_index(index_path, entry)
        count = write_manifest(output_dir)
        _log("INFO", f"INDEX.json / MANIFEST.sha256 已更新（MANIFEST {count} 条）")
        return 0
    except Exception as exc:  # noqa: BLE001 - 构建失败必须非 0
        _log("ERROR", f"enginepack 构建失败: {exc}")
        return 1
    finally:
        shutil.rmtree(stage, ignore_errors=True)
        for leftover in output_dir.glob(f"{stage.name}-*"):
            shutil.rmtree(leftover, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
