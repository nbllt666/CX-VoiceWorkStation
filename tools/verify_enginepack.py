"""enginepack 离线校验（Task 11，T11.2）。

校验链路（任一不符 → 退出码 1）：
  1. 包存在性与 sha256（``--index`` 时与 INDEX.json 登记比对）
  2. 签名：``<pack>.minisig`` 存在时用 minisign 验签；未签名默认 **fail-closed**
     （配置 ``enginepack.require_signature=true``），仅 ``--allow-unsigned``
     显式放行并标记 unsigned
  3. 解包后 ``engine.lock.json`` 符合 ``contracts/enginepack-lock.schema.json``
  4. 逐文件 sha256/size 与 lock 比对；包内不得出现未登记文件
  5. 差分包（``pack.meta.json`` 的 ``kind=diff``）：``deletions.json`` 哈希与清单校验

结果以 JSON 打印到 stdout（人类可读日志走 stderr）：

    {"ok": true, "kind": "full", "synthetic": false, "signature": "unsigned",
     "sha256": "...", "size": 1234, "engine_id": "seedvc", "pack_id": "...",
     "files_checked": 12, "checks": {...}, "errors": []}

用法：
    .venv\\Scripts\\python.exe tools\\verify_enginepack.py --pack dist\\enginepacks\\x.enginepack \\
        --index dist\\enginepacks\\INDEX.json [--pubkey RW...]
退出码 0 = 全部校验通过。
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

_TOOLS_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _TOOLS_DIR.parent
for _path in (_TOOLS_DIR, _PROJECT_ROOT):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

try:
    from build_enginepack import (
        DELETIONS_NAME,
        INDEX_NAME,
        LOCK_NAME,
        PACK_META_NAME,
        PAYLOAD_DIR,
        extract_archive,
        lock_schema_errors,
        read_index,
        sha256_file,
        zstd_available,
    )
except ImportError:  # 以模块方式导入（tools.verify_enginepack）
    from tools.build_enginepack import (  # type: ignore[no-redef]
        DELETIONS_NAME,
        INDEX_NAME,
        LOCK_NAME,
        PACK_META_NAME,
        PAYLOAD_DIR,
        extract_archive,
        lock_schema_errors,
        read_index,
        sha256_file,
        zstd_available,
    )

PACK_SUFFIX = ".enginepack"


def _log(level: str, message: str) -> None:
    print(f"[{level}] {message}", file=sys.stderr, flush=True)


def _default_require_signature() -> bool:
    """读取 ``enginepack.require_signature``；配置不可用时按 fail-closed 处理。"""
    try:
        from workstation.config import get_settings

        return bool(get_settings().enginepack.require_signature)
    except Exception:  # noqa: BLE001 - 校验器不得因配置异常放行未签名包
        return True


def _verify_signature(
    pack_path: Path,
    pubkey: str | None,
    checks: dict[str, Any],
    errors: list[str],
    *,
    require_signature: bool,
) -> None:
    """校验 minisign 签名；未签名在 require_signature 时 fail-closed。"""
    signature = pack_path.with_name(pack_path.name + ".minisig")
    if not signature.is_file():
        checks["signature"] = "unsigned"
        if require_signature:
            errors.append(
                "包未签名（默认 fail-closed）：请提供 <pack>.minisig，"
                "或确认来源可信后显式使用 --allow-unsigned"
            )
        return
    if not pubkey:
        checks["signature"] = "failed"
        errors.append("包已签名但未提供 --pubkey，无法验签")
        return
    command = shutil.which("minisign")
    if command is None:
        checks["signature"] = "failed"
        errors.append("包已签名但 minisign 不可用，无法验签")
        return
    proc = subprocess.run(
        [command, "-Vm", str(pack_path), "-x", str(signature), "-P", pubkey],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if proc.returncode == 0:
        checks["signature"] = "verified"
    else:
        checks["signature"] = "failed"
        errors.append(f"签名校验失败: {(proc.stderr or proc.stdout).strip()[:200]}")


def _find_index_entry(
    index_path: Path, pack_path: Path, checks: dict[str, Any], errors: list[str]
) -> dict[str, Any] | None:
    """在 INDEX.json 中查找该包并比对 sha256/size。"""
    display = pack_path.name
    if index_path.name != INDEX_NAME:
        # 允许直接传入 INDEX.json 所在目录
        if index_path.is_dir():
            index_path = index_path / INDEX_NAME
    if not index_path.is_file():
        errors.append(f"INDEX 不存在: {index_path}")
        checks["index"] = "missing"
        return None
    index = read_index(index_path)
    entries = [
        entry
        for entry in index.get("packs", [])
        if isinstance(entry, dict)
        and (entry.get("pack_path") == display or entry.get("id") == display[: -len(PACK_SUFFIX)])
    ]
    if not entries:
        errors.append(f"INDEX 未登记该包: {display}")
        checks["index"] = "missing-entry"
        return None
    entry = entries[0]
    checks["index"] = "ok"
    return entry


def _payload_entries(lock: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """lock 中属于安装内容的条目（payload/ 前缀）。"""
    return {
        item["path"]: item
        for item in lock.get("files", [])
        if isinstance(item, dict) and str(item.get("path", "")).startswith(f"{PAYLOAD_DIR}/")
    }


def verify_pack(
    pack_path: Path,
    *,
    index_path: Path | None = None,
    pubkey: str | None = None,
    include_lock: bool = False,
    require_signature: bool | None = None,
) -> dict[str, Any]:
    """校验一个 enginepack，返回结构化结果（``ok`` 为 False 时 ``errors`` 非空）。

    ``require_signature`` 缺省读取配置 ``enginepack.require_signature``（默认 true）：
    未签名包直接失败；只有显式传 ``False``（CLI ``--allow-unsigned``）才放行并标记
    ``signature=unsigned``。

    ``include_lock=True`` 时把解析后的 ``lock`` / ``meta`` 一并返回（供安装器复用，
    避免二次解包）；CLI 默认不返回以免输出过大。
    """
    errors: list[str] = []
    checks: dict[str, Any] = {}
    lock_data: dict[str, Any] | None = None
    meta_data: dict[str, Any] = {}
    signature_required = (
        _default_require_signature() if require_signature is None else bool(require_signature)
    )
    result: dict[str, Any] = {
        "pack": str(pack_path),
        "ok": False,
        "kind": None,
        "synthetic": None,
        "signature": "unsigned",
        "signature_required": signature_required,
        "sha256": None,
        "size": None,
        "engine_id": None,
        "pack_id": None,
        "files_checked": 0,
        "checks": checks,
        "errors": errors,
    }

    if not pack_path.is_file():
        errors.append(f"引擎包不存在: {pack_path}")
        checks["pack"] = "missing"
        return result

    checks["pack"] = "ok"
    digest = sha256_file(pack_path)
    size = pack_path.stat().st_size
    result["sha256"] = digest
    result["size"] = size

    entry = None
    if index_path is not None:
        entry = _find_index_entry(index_path, pack_path, checks, errors)
        if entry is not None:
            if entry.get("sha256") != digest:
                errors.append(
                    f"包 sha256 与 INDEX 不符: 实际 {digest[:16]}… / 登记 {str(entry.get('sha256'))[:16]}…"
                )
                checks["index"] = "sha256-mismatch"
            if entry.get("size") not in (None, size):
                errors.append(f"包大小与 INDEX 不符: 实际 {size} / 登记 {entry.get('size')}")
                checks["index"] = "size-mismatch"

    _verify_signature(
        pack_path, pubkey, checks, errors, require_signature=signature_required
    )
    result["signature"] = checks.get("signature", "unsigned")

    if not zstd_available():
        # 仅当包本身是 zstd 时才需要（gz 包不需要 zstd）
        with open(pack_path, "rb") as fp:
            magic = fp.read(4)
        if magic == b"\x28\xb5\x2f\xfd":
            errors.append("包为 zstd 压缩但本机无 zstd（Python 模块/CLI 均不可用）")
            checks["extract"] = "unavailable"
            return result

    with tempfile.TemporaryDirectory(prefix="verify-enginepack-") as temp:
        extract_dir = Path(temp)
        try:
            compression = extract_archive(pack_path, extract_dir)
        except Exception as exc:  # noqa: BLE001 - 解包失败即校验失败
            errors.append(f"解包失败: {exc}")
            checks["extract"] = "failed"
            return result

        checks["extract"] = compression
        lock_path = extract_dir / LOCK_NAME
        if not lock_path.is_file():
            errors.append(f"包内缺少 {LOCK_NAME}")
            checks["lock"] = "missing"
            return result
        try:
            lock = json.loads(lock_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            errors.append(f"{LOCK_NAME} JSON 非法: {exc}")
            checks["lock"] = "invalid-json"
            return result
        if not isinstance(lock, dict):
            errors.append(f"{LOCK_NAME} 必须是 JSON 对象")
            checks["lock"] = "invalid-type"
            return result
        lock_data = lock

        schema_errors = lock_schema_errors(lock)
        if schema_errors:
            errors.append("engine.lock.json 不符合契约: " + "; ".join(schema_errors[:5]))
            checks["lock"] = "schema-failed"
        else:
            checks["lock"] = "ok"

        result["engine_id"] = lock.get("engine_id")
        result["pack_id"] = lock.get("pack_id")

        meta: dict[str, Any] = {}
        meta_path = extract_dir / PACK_META_NAME
        if meta_path.is_file():
            try:
                loaded = json.loads(meta_path.read_text(encoding="utf-8"))
                meta = loaded if isinstance(loaded, dict) else {}
            except json.JSONDecodeError:
                errors.append(f"{PACK_META_NAME} JSON 非法")
        kind = str(meta.get("kind") or "full")
        meta_data = meta
        result["kind"] = kind
        result["synthetic"] = bool(meta.get("synthetic", False))
        checks["meta"] = "ok" if meta else "absent"

        lock_paths = {
            str(item.get("path")) for item in lock.get("files", []) if isinstance(item, dict)
        }
        allowed_extras = {LOCK_NAME}
        if kind == "diff":
            allowed_extras.update({PACK_META_NAME, DELETIONS_NAME})
        elif PACK_META_NAME not in lock_paths:
            allowed_extras.add(PACK_META_NAME)

        checked = 0
        missing: list[str] = []
        mismatched: list[str] = []
        for item in lock.get("files", []):
            if not isinstance(item, dict):
                continue
            rel = str(item.get("path", ""))
            if kind == "diff" and not rel.startswith(f"{PAYLOAD_DIR}/"):
                # 差分包的根级元数据（pack.meta.json）随差分包自身变化，不属于安装内容
                continue
            target = extract_dir / rel
            if kind == "diff" and not target.is_file():
                # 差分包只携带新增/变更文件，未携带的由基包提供
                continue
            checked += 1
            if not target.is_file():
                missing.append(rel)
                continue
            if target.stat().st_size != item.get("size") or sha256_file(target) != item.get("sha256"):
                mismatched.append(rel)
        result["files_checked"] = checked
        checks["files"] = {
            "checked": checked,
            "missing": missing[:10],
            "mismatched": mismatched[:10],
        }
        if missing:
            errors.append(f"{len(missing)} 个文件缺失: {', '.join(missing[:5])}")
        if mismatched:
            errors.append(f"{len(mismatched)} 个文件哈希/大小不符: {', '.join(mismatched[:5])}")
        if kind == "diff" and checked == 0:
            errors.append("差分包不含任何 lock 登记文件")

        extras = sorted(
            path.relative_to(extract_dir).as_posix()
            for path in extract_dir.rglob("*")
            if path.is_file()
            and path.relative_to(extract_dir).as_posix() not in lock_paths | allowed_extras
        )
        checks["extras"] = extras[:10]
        if extras:
            errors.append(f"包内存在未登记文件: {', '.join(extras[:5])}")

        if kind == "diff":
            deletions_path = extract_dir / DELETIONS_NAME
            if not deletions_path.is_file():
                errors.append(f"差分包缺少 {DELETIONS_NAME}")
                checks["deletions"] = "missing"
            else:
                declared = meta.get("deletions_sha256")
                if declared and sha256_file(deletions_path) != declared:
                    errors.append("deletions.json 哈希与 pack.meta.json 不符")
                try:
                    payload = json.loads(deletions_path.read_text(encoding="utf-8"))
                    paths = payload.get("paths", []) if isinstance(payload, dict) else payload
                    if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
                        raise ValueError("paths 必须是字符串数组")
                except (json.JSONDecodeError, ValueError) as exc:
                    errors.append(f"deletions.json 非法: {exc}")
                    paths = []
                duplicates = sorted({path for path in paths if path in lock_paths})
                if duplicates:
                    errors.append(
                        f"deletions 与目标 lock 冲突（不应删除目标文件）: {', '.join(duplicates[:5])}"
                    )
                checks["deletions"] = {"count": len(paths), "sha256": sha256_file(deletions_path)}

        if meta and meta.get("pack_id") and kind == "full":
            if meta.get("pack_id") != lock.get("pack_id"):
                errors.append(
                    f"pack.meta.json pack_id 与 lock 不符: {meta.get('pack_id')} != {lock.get('pack_id')}"
                )

    if include_lock:
        result["lock"] = lock_data
        result["meta"] = meta_data
    result["ok"] = not errors
    return result


def main(argv: list[str] | None = None) -> int:
    """CLI 入口；打印 JSON 结果并返回 0（通过）/1（不通过）。"""
    parser = argparse.ArgumentParser(description="校验离线引擎包（enginepack）")
    parser.add_argument("--pack", required=True, help="enginepack 路径")
    parser.add_argument("--index", default=None, help="INDEX.json（与登记哈希比对）")
    parser.add_argument("--pubkey", default=None, help="minisign 公钥字符串（有签名时必需）")
    parser.add_argument(
        "--allow-unsigned",
        action="store_true",
        help="显式放行未签名包（默认 fail-closed）",
    )
    args = parser.parse_args(argv)

    pack_path = Path(args.pack).expanduser()
    if not pack_path.is_absolute():
        pack_path = Path.cwd() / pack_path
    index_path = None
    if args.index:
        index_path = Path(args.index).expanduser()
        if not index_path.is_absolute():
            index_path = Path.cwd() / index_path

    result = verify_pack(
        pack_path,
        index_path=index_path,
        pubkey=args.pubkey,
        require_signature=False if args.allow_unsigned else None,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2), flush=True)
    for message in result["errors"]:
        _log("ERROR", message)
    _log("INFO" if result["ok"] else "ERROR", f"verify_enginepack ok={result['ok']}")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
