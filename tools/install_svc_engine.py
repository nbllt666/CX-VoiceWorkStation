"""SVC 引擎安装器（在线 / 离线）核心入口。

- ``--dry-run`` 打印安装计划（无任何副作用，含真实 commit / HF revision）；
- ``--json-events`` 逐行输出 ``step/status/progress/error/exit_code``；
- 在线安装：``--engine seedvc|yingmusic`` 由插件提供固定元数据，核心调用
  ``tools/svc_engines/base.py`` 的通用执行器完成
  ``git init+fetch --depth 1 → venv → pip → weights → engine.json``，
  失败清理 staging、退出非 0、绝不写 manifest；
  ``--no-deps`` / ``--no-weights`` 仅用于缩短链路验证（后者安装后不视为 ready）。
- 离线安装（T11）：``--offline --pack <file> [--index INDEX.json] [--diff] [--pubkey ...]``
  → 调 ``tools/verify_enginepack.py`` 校验（默认要求签名，``--allow-unsigned``
  显式放行并 WARN）→ staging 解包 → 建 venv →
  ``pip install --no-index --find-links=<staging>/wheelhouse -r requirements.txt``
  → 写 ``engine.json`` → 原子 rename 到 ``engines/<id>``。
  synthetic 包跳过 pip；失败清理 staging 且绝不写 manifest。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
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
    from tools.svc_engines.base import ENGINE_CATALOG, EnginePlugin, get_plugin
except ImportError:  # 以脚本方式运行（python tools/install_svc_engine.py）
    from svc_engines.base import ENGINE_CATALOG, EnginePlugin, get_plugin

_START = time.monotonic()

_DEVICES = ("auto", "cpu", "cuda")
_MIRRORS = ("hf", "modelscope", "none")
_BUILTIN_ENGINES = ("sovits_svc",)


def _log(level: str, message: str) -> None:
    """[timestamp] [INFO/ERROR] [elapsed] 终端输出格式。"""
    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    elapsed = time.monotonic() - _START
    print(f"[{timestamp}] [{level}] [{elapsed:.1f}s] {message}", flush=True)


class _Emitter:
    """统一人类可读输出与 ``--json-events`` 逐行 JSON 输出。"""

    def __init__(self, json_events: bool):
        self._json = json_events

    def _emit_json(self, event: str, **payload: Any) -> None:
        print(json.dumps({"event": event, **payload}, ensure_ascii=False), flush=True)

    def plan(self, plan: dict[str, Any]) -> None:
        if self._json:
            self._emit_json("plan", plan=plan)
            return
        _log("INFO", f"安装计划 {plan['engine']}（{plan['display_name']}）")
        print(f"  engine_dir : {plan['engine_dir']}")
        print(f"  repo       : {plan['repo']['url']} @ {plan['repo']['commit'] or '<待插件确定>'}")
        print(f"  venv       : {plan['venv']['python']}")
        print(f"  entry      : {plan['entry'] or '<以 engine.json 为准>'}")
        print(f"  device     : {plan['device']}  mirror: {plan['mirror']}  cache: {plan['cache_dir']}")
        print(f"  weights    : {len(plan['weights'])} 项")
        for item in plan["weights"]:
            print(
                f"    - {item.get('id')}: {item.get('repo_id') or '<no-repo>'}"
                f"@{item.get('revision')} sha256={item.get('sha256') or '<待下载>'}"
            )
        for index, step in enumerate(plan["steps"], start=1):
            print(f"  {index}. {step}")
        for note in plan.get("notes", []):
            print(f"  note       : {note}")

    def step(self, name: str, status: str = "ok", **payload: Any) -> None:
        if self._json:
            self._emit_json("step", step=name, status=status, **payload)
        else:
            _log("INFO", f"{name}: {status}")

    def error(self, message: str, **payload: Any) -> None:
        if self._json:
            self._emit_json("error", message=message, **payload)
        else:
            _log("ERROR", message)

    def exit(self, code: int) -> None:
        if self._json:
            self._emit_json("exit_code", code=code)
        else:
            _log("INFO" if code == 0 else "ERROR", f"exit_code={code}")


def _resolve_path(value: str) -> Path:
    """相对路径锚定项目根；绝对路径原样返回。"""
    candidate = Path(value).expanduser()
    if candidate.is_absolute():
        return candidate
    return _PROJECT_ROOT / candidate


def _engine_root() -> Path:
    """读取 svc.engine_root；配置不可用时回退项目根 engines/。"""
    try:
        from workstation.config import get_settings

        root = get_settings().svc.engine_root
        if root:
            return _resolve_path(root)
    except Exception:  # noqa: BLE001 - 安装器不得因配置异常中断
        pass
    return _PROJECT_ROOT / "engines"


def _cache_dir(value: str | None) -> Path:
    if value:
        return _resolve_path(value)
    return _PROJECT_ROOT / "vendor" / "engine-cache"


def _validate_args(args: argparse.Namespace, emit: _Emitter) -> bool:
    if args.engine in _BUILTIN_ENGINES:
        emit.error(f"{args.engine} 为内置引擎，无需安装")
        return False
    if args.engine not in ENGINE_CATALOG:
        available = ", ".join(ENGINE_CATALOG)
        emit.error(
            f"未知引擎: {args.engine}；可安装引擎: {available}（sovits_svc 为内置引擎）"
        )
        return False
    if args.device not in _DEVICES:
        emit.error(f"不支持的 --device: {args.device}（可选: {', '.join(_DEVICES)}）")
        return False
    if args.mirror not in _MIRRORS:
        emit.error(f"不支持的 --mirror: {args.mirror}（可选: {', '.join(_MIRRORS)}）")
        return False
    return True


_PAYLOAD_PREFIX = "payload/"
_VENV_TIMEOUT = 300
_PIP_TIMEOUT = 3600


def _sha256_file(path: Path) -> str:
    """分块计算文件 sha256。"""
    digest = hashlib.sha256()
    with open(path, "rb") as fp:
        for chunk in iter(lambda: fp.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _manifest_path_str(path: Path) -> str:
    """项目内路径写相对路径（锚定项目根），项目外写绝对路径。"""
    resolved = path.resolve()
    try:
        return resolved.relative_to(_PROJECT_ROOT).as_posix()
    except ValueError:
        return str(resolved)


def _venv_python(venv_dir: Path) -> Path:
    """venv 解释器路径（Windows / POSIX 约定）。"""
    if os.name == "nt":
        return venv_dir / "Scripts" / "python.exe"
    return venv_dir / "bin" / "python"


def _payload_entries(lock: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """lock 中属于安装内容的条目（payload/ 前缀）。"""
    return {
        str(item.get("path")): item
        for item in lock.get("files", [])
        if isinstance(item, dict) and str(item.get("path", "")).startswith(_PAYLOAD_PREFIX)
    }


def _prepare_staging(engine_root: Path, dir_name: str) -> tuple[Path, Path]:
    """创建干净的 staging 与解包目录（同盘，便于原子 rename）。"""
    engine_root.mkdir(parents=True, exist_ok=True)
    staging = engine_root / f".{dir_name}.staging"
    extract_dir = engine_root / f".{dir_name}.extract"
    for path in (staging, extract_dir):
        if path.exists():
            shutil.rmtree(path)
    return staging, extract_dir


def _create_venv(venv_dir: Path, *, synthetic: bool) -> None:
    """用当前解释器创建独立 venv（synthetic 跳过 pip 安装，加速链路验证）。"""
    command = [sys.executable, "-m", "venv"]
    if synthetic:
        command.append("--without-pip")
    command.append(str(venv_dir))
    proc = subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=_VENV_TIMEOUT,
    )
    if proc.returncode != 0 or not _venv_python(venv_dir).is_file():
        raise RuntimeError(f"创建 venv 失败: {(proc.stderr or proc.stdout).strip()[-400:]}")


def _pip_install(
    directory: Path,
    lock: dict[str, Any],
    *,
    synthetic: bool,
    emit: _Emitter,
) -> None:
    """``pip install --no-index --find-links=<dir>/wheelhouse -r requirements.txt``。"""
    if synthetic:
        emit.step("pip", status="skipped", reason="synthetic 包跳过依赖安装")
        return
    if not lock.get("pip"):
        emit.step("pip", status="skipped", reason="lock.pip 为空")
        return
    requirements = directory / "requirements.txt"
    wheelhouse = directory / "wheelhouse"
    python = _venv_python(directory / ".venv")
    if not requirements.is_file():
        raise RuntimeError("包内缺少 requirements.txt，无法离线安装依赖")
    if not wheelhouse.is_dir():
        raise RuntimeError("包内缺少 wheelhouse/，无法离线安装依赖")
    if not python.is_file():
        raise RuntimeError(f"venv 解释器缺失: {python}")
    command = [
        str(python),
        "-m",
        "pip",
        "install",
        "--no-index",
        f"--find-links={wheelhouse}",
        "-r",
        str(requirements),
    ]
    emit.step("pip", status="running", wheelhouse=str(wheelhouse))
    proc = subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=_PIP_TIMEOUT,
    )
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout).strip()[-500:]
        raise RuntimeError(f"pip install 失败（exit={proc.returncode}）: {tail}")
    emit.step("pip", status="ok")


def _build_manifest_data(
    *,
    engine_id: str,
    lock: dict[str, Any],
    plugin: EnginePlugin,
    target: Path,
) -> dict[str, Any]:
    """构造 ``engine.json``（路径锚定项目根；项目外写绝对路径）。"""
    entries = _payload_entries(lock)
    entry_name = plugin.entry_hint or "inference.py"
    weights: list[dict[str, Any]] = []
    for weight in list(getattr(plugin, "weights", []) or []):
        filename = Path(weight.path).name
        digest = entries.get(f"{_PAYLOAD_PREFIX}checkpoints/{filename}", {}).get("sha256", "")
        weights.append(
            {
                "id": weight.id,
                "revision": weight.revision,
                "sha256": digest,
                "path": _manifest_path_str(target / "checkpoints" / filename),
            }
        )
    if not weights:
        for rel, item in sorted(entries.items()):
            if not rel.startswith(f"{_PAYLOAD_PREFIX}checkpoints/"):
                continue
            filename = Path(rel).name
            weights.append(
                {
                    "id": Path(filename).stem,
                    "revision": str(lock.get("hf_revision", "")),
                    "sha256": item.get("sha256", ""),
                    "path": _manifest_path_str(target / "checkpoints" / filename),
                }
            )
    return {
        "schema_version": "1.0",
        "sdk_version": "1.0",
        "engine_id": engine_id,
        "kind": plugin.kind,
        "repo": {"url": plugin.repo_url, "commit": str(lock.get("repo_commit", "unknown"))},
        "runtime": {
            "venv": _manifest_path_str(target / ".venv"),
            "entry": _manifest_path_str(target / entry_name),
        },
        "weights": weights,
        "cli": {"args_template": list(plugin.args_template) or ["--help"]},
        "health": {"probe": ["--help"], "timeout_s": 60},
        "installed_at": datetime.now().astimezone().isoformat(timespec="seconds"),
    }


def _write_engine_json(directory: Path, engine_id: str, data: dict[str, Any]) -> None:
    """校验后写入 engine.json（先 tmp 再替换，避免半截文件）。"""
    from workstation.services.svc import manifest

    problems = manifest.validate_manifest(data, engine_id)
    if problems:
        raise RuntimeError("engine.json 校验失败: " + "; ".join(problems))
    target = directory / manifest.MANIFEST_FILENAME
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target.with_suffix(".json.tmp")
    with open(tmp_path, "w", encoding="utf-8") as fp:
        json.dump(data, fp, ensure_ascii=False, indent=2)
        fp.write("\n")
    os.replace(tmp_path, target)


def _commit_staging(staging: Path, target: Path) -> None:
    """原子提交：target → backup，staging → target，成功后再删 backup。"""
    backup = target.with_name(target.name + ".backup")
    if backup.exists():
        shutil.rmtree(backup)
    if target.exists():
        target.rename(backup)
    try:
        staging.rename(target)
    except Exception:
        if backup.exists():
            backup.rename(target)
        raise
    if backup.exists():
        shutil.rmtree(backup, ignore_errors=True)


def _read_deletions(extract_dir: Path) -> list[str]:
    """读取差分包 deletions.json（``{paths: []}`` 或裸数组）。"""
    path = extract_dir / "deletions.json"
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    paths = data.get("paths", []) if isinstance(data, dict) else data
    if not isinstance(paths, list) or not all(isinstance(item, str) for item in paths):
        raise RuntimeError("deletions.json 格式非法（paths 必须是字符串数组）")
    return [item for item in paths if item]


def _install_from_full_pack(
    *,
    pack_path: Path,
    lock: dict[str, Any],
    meta: dict[str, Any],
    plugin: EnginePlugin,
    engine_id: str,
    engine_root: Path,
    emit: _Emitter,
) -> int:
    """整包离线安装：staging 解包 → venv → pip → engine.json → 原子提交。"""
    from build_enginepack import extract_archive

    synthetic = bool(meta.get("synthetic", False))
    target = engine_root / plugin.dir_name
    staging, extract_dir = _prepare_staging(engine_root, plugin.dir_name)
    try:
        extract_archive(pack_path, extract_dir)
        payload = extract_dir / _PAYLOAD_PREFIX.rstrip("/")
        if not payload.is_dir():
            raise RuntimeError("包内缺少 payload/ 目录")
        shutil.copytree(payload, staging)
        emit.step(
            "unpack",
            status="ok",
            files=sum(1 for path in staging.rglob("*") if path.is_file()),
        )
        _create_venv(staging / ".venv", synthetic=synthetic)
        emit.step("venv", status="ok", python=str(_venv_python(staging / ".venv")))
        _pip_install(staging, lock, synthetic=synthetic, emit=emit)
        data = _build_manifest_data(engine_id=engine_id, lock=lock, plugin=plugin, target=target)
        _write_engine_json(staging, engine_id, data)
        _commit_staging(staging, target)
        emit.step("install", status="ok", engine_dir=str(target), synthetic=synthetic)
        return 0
    except Exception as exc:  # noqa: BLE001 - 安装失败必须清理 staging 且不写 manifest
        emit.error(f"离线安装失败: {exc}", code="OFFLINE_INSTALL_FAILED")
        return 1
    finally:
        for path in (staging, extract_dir):
            if path.exists():
                shutil.rmtree(path, ignore_errors=True)


def _apply_diff_pack(
    *,
    pack_path: Path,
    lock: dict[str, Any],
    meta: dict[str, Any],
    plugin: EnginePlugin,
    engine_id: str,
    engine_root: Path,
    emit: _Emitter,
) -> int:
    """应用差分包：合并 staging 校验 → 覆盖 → 再校验目标全量哈希。"""
    from build_enginepack import extract_archive
    from workstation.services.svc import manifest

    synthetic = bool(meta.get("synthetic", False))
    target = engine_root / plugin.dir_name
    if not target.is_dir():
        emit.error(f"差分包需要先安装基包目录: {target}", code="BASE_MISSING")
        return 1

    staging, extract_dir = _prepare_staging(engine_root, plugin.dir_name)
    backup = engine_root / f".{plugin.dir_name}.diff-backup"
    if backup.exists():
        shutil.rmtree(backup)
    deletions: list[str] = []
    try:
        extract_archive(pack_path, extract_dir)
        deletions = _read_deletions(extract_dir)
        entries = _payload_entries(lock)
        if not entries:
            raise RuntimeError("目标 lock 不含任何 payload 文件")
        staging.mkdir(parents=True, exist_ok=True)
        changed = 0
        for rel, item in entries.items():
            engine_rel = rel[len(_PAYLOAD_PREFIX) :]
            source = extract_dir / rel
            if source.is_file():
                changed += 1
            else:
                source = target / engine_rel
            if not source.is_file():
                raise RuntimeError(f"合并所需文件缺失: {engine_rel}")
            if _sha256_file(source) != item.get("sha256"):
                raise RuntimeError(f"合并结果哈希不符: {engine_rel}")
            destination = staging / engine_rel
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, destination)
        emit.step("diff-verify", status="ok", changed=changed, lock_files=len(entries))

        # 备份将被覆盖/删除的现有文件（失败可回滚）
        backup_rels = [rel[len(_PAYLOAD_PREFIX) :] for rel in entries]
        backup_rels += [
            rel[len(_PAYLOAD_PREFIX) :] if rel.startswith(_PAYLOAD_PREFIX) else rel
            for rel in deletions
        ]
        for engine_rel in backup_rels:
            source = target / engine_rel
            if source.is_file():
                destination = backup / engine_rel
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, destination)

        # 覆盖新增/变更文件
        for path in staging.rglob("*"):
            if not path.is_file():
                continue
            engine_rel = path.relative_to(staging)
            destination = target / engine_rel
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, destination)
        # 删除已废弃文件
        for rel in deletions:
            engine_rel = rel[len(_PAYLOAD_PREFIX) :] if rel.startswith(_PAYLOAD_PREFIX) else rel
            obsolete = target / engine_rel
            if obsolete.is_file():
                obsolete.unlink()

        # 应用后校验：目标目录哈希 = 目标整包 lock 全量（payload 部分）
        for rel, item in entries.items():
            engine_rel = rel[len(_PAYLOAD_PREFIX) :]
            installed = target / engine_rel
            if not installed.is_file() or _sha256_file(installed) != item.get("sha256"):
                raise RuntimeError(f"应用后哈希与目标 lock 不符: {engine_rel}")
        emit.step("diff-apply", status="ok", deletions=len(deletions))

        if not (target / ".venv").is_dir():
            _create_venv(target / ".venv", synthetic=synthetic)
        _pip_install(target, lock, synthetic=synthetic, emit=emit)

        data = _build_manifest_data(engine_id=engine_id, lock=lock, plugin=plugin, target=target)
        manifest.write_manifest(engine_id, data, engine_root)
        emit.step("install", status="ok", engine_dir=str(target), diff=True)
        return 0
    except Exception as exc:  # noqa: BLE001 - 失败回滚，绝不写 manifest
        if backup.is_dir():
            for path in backup.rglob("*"):
                if path.is_file():
                    engine_rel = path.relative_to(backup)
                    destination = target / engine_rel
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(path, destination)
        emit.error(f"差分包应用失败: {exc}", code="DIFF_APPLY_FAILED")
        return 1
    finally:
        for path in (staging, extract_dir, backup):
            if path.exists():
                shutil.rmtree(path, ignore_errors=True)


def _handle_offline(args: argparse.Namespace, emit: _Emitter) -> int:
    if not args.pack:
        emit.error("--offline 需要 --pack <path.enginepack>")
        return 2
    pack_path = _resolve_path(args.pack)
    if not pack_path.is_file():
        emit.error(f"引擎包不存在: {pack_path}", code="PACK_NOT_FOUND", pack=str(pack_path))
        return 2

    try:
        from verify_enginepack import verify_pack
    except ImportError:
        try:
            from tools.verify_enginepack import verify_pack  # type: ignore[no-redef]
        except ImportError as exc:
            emit.error(f"无法加载校验器 tools/verify_enginepack.py: {exc}", code="VERIFY_UNAVAILABLE")
            return 1

    index_path = _resolve_path(args.index) if args.index else None
    result = verify_pack(
        pack_path,
        index_path=index_path,
        pubkey=args.pubkey,
        include_lock=True,
        require_signature=False if args.allow_unsigned else None,
    )
    if not result.get("ok"):
        errors = result.get("errors") or ["未知原因"]
        emit.error("引擎包校验失败: " + "；".join(errors[:5]), code="PACK_INVALID", errors=errors)
        return 1
    if result.get("signature") == "unsigned":
        emit.step(
            "signature",
            status="warned",
            reason="包未签名，已按 --allow-unsigned 显式放行",
        )
    lock = result.get("lock") or {}
    meta = result.get("meta") or {}
    emit.step(
        "verify",
        status="ok",
        kind=result.get("kind"),
        synthetic=result.get("synthetic"),
        signature=result.get("signature"),
    )

    if lock.get("engine_id") != args.engine:
        emit.error(
            f"引擎包与 --engine 不匹配: 包为 {lock.get('engine_id')}，期望 {args.engine}",
            code="ENGINE_MISMATCH",
        )
        return 2

    is_diff = result.get("kind") == "diff"
    if args.diff and not is_diff:
        emit.error("--diff 需要差分包（整包请去掉 --diff）", code="NOT_A_DIFF_PACK")
        return 2
    if is_diff and not args.diff:
        emit.error("该包为差分包，请追加 --diff（需先安装基包）", code="DIFF_REQUIRES_FLAG")
        return 2

    try:
        plugin = get_plugin(args.engine)
    except KeyError:
        emit.error(f"未知引擎: {args.engine}")
        return 2
    engine_root = _engine_root()

    if is_diff:
        code = _apply_diff_pack(
            pack_path=pack_path,
            lock=lock,
            meta=meta,
            plugin=plugin,
            engine_id=args.engine,
            engine_root=engine_root,
            emit=emit,
        )
    else:
        code = _install_from_full_pack(
            pack_path=pack_path,
            lock=lock,
            meta=meta,
            plugin=plugin,
            engine_id=args.engine,
            engine_root=engine_root,
            emit=emit,
        )
    if code != 0:
        return code

    from workstation.services.svc import manifest

    data, reasons = manifest.manifest_reasons(args.engine, engine_root)
    if reasons:
        emit.error("安装后清单校验未通过: " + "; ".join(reasons[:5]), code="MANIFEST_NOT_READY")
        return 1
    emit.step(
        "manifest",
        status="ready",
        ready=True,
        engine_dir=str(engine_root / plugin.dir_name),
        installed_at=(data or {}).get("installed_at"),
    )
    return 0


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="SVC 引擎安装器（在线 / 离线 enginepack）",
    )
    parser.add_argument("--engine", required=True, help="引擎 id：seedvc | yingmusic")
    parser.add_argument("--device", default="auto", help="推理设备：auto | cpu | cuda")
    parser.add_argument("--mirror", default="hf", help="下载镜像：hf | modelscope | none")
    parser.add_argument("--cache-dir", default=None, help="下载缓存目录（相对路径锚定项目根）")
    parser.add_argument("--dry-run", action="store_true", help="只打印安装计划，不做任何改动")
    parser.add_argument("--json-events", action="store_true", help="逐行输出 JSON 事件")
    parser.add_argument("--offline", action="store_true", help="离线安装（需 --pack）")
    parser.add_argument("--pack", default=None, help="离线引擎包路径（*.enginepack）")
    parser.add_argument("--index", default=None, help="INDEX.json（离线安装时校验登记哈希）")
    parser.add_argument("--diff", action="store_true", help="应用差分包（需先安装基包）")
    parser.add_argument("--pubkey", default=None, help="minisign 公钥（包已签名时必需）")
    parser.add_argument(
        "--allow-unsigned",
        action="store_true",
        help="显式放行未签名引擎包（默认 fail-closed；会输出 WARN）",
    )
    parser.add_argument("--torch-index", default=None, help="torch wheel 源（可选）")
    parser.add_argument("--no-deps", action="store_true", help="跳过 pip 依赖安装（缩短链路验证）")
    parser.add_argument(
        "--no-weights",
        action="store_true",
        help="跳过权重下载（用于只验证 clone/venv/manifest 链路，安装后不视为 ready）",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    """CLI 入口；返回进程退出码（0=成功，2=参数/未实现，1=安装失败）。"""
    args = _build_parser().parse_args(argv)
    emit = _Emitter(args.json_events)

    if not _validate_args(args, emit):
        emit.exit(2)
        return 2

    if args.offline:
        code = _handle_offline(args, emit)
        emit.exit(code)
        return code

    try:
        plugin: EnginePlugin = get_plugin(args.engine)
    except KeyError:
        emit.error(f"未知引擎: {args.engine}")
        emit.exit(2)
        return 2

    engine_dir = _engine_root() / plugin.dir_name
    plan = plugin.build_plan(
        engine_dir=engine_dir,
        device=args.device,
        mirror=args.mirror,
        cache_dir=_cache_dir(args.cache_dir),
        torch_index=args.torch_index,
    )
    plan["no_deps"] = bool(args.no_deps)
    plan["no_weights"] = bool(args.no_weights)
    emit.plan(plan)

    if args.dry_run:
        # --json-events 下把计划步骤逐条作为 step 事件输出（供桌面向导流式消费）
        if args.json_events:
            for index, step_text in enumerate(plan["steps"], start=1):
                emit.step(f"step{index}", status="planned", detail=step_text)
        emit.exit(0)
        return 0

    # 事件回调交给核心发射器统一输出 step/status（插件不直接 print）
    plan["emit"] = emit.step
    try:
        result = plugin.install(plan)
    except Exception as exc:  # noqa: BLE001 - 安装失败必须非 0 退出且不写 ready
        emit.error(f"安装失败: {exc}", code="INSTALL_FAILED")
        emit.exit(1)
        return 1

    manifest_path = (result or {}).get("manifest")
    if manifest_path and not args.json_events:
        _log("INFO", f"engine.json: {manifest_path}")

    from workstation.services.svc import manifest

    _data, reasons = manifest.manifest_reasons(args.engine, engine_dir.parent)
    partial = bool((result or {}).get("no_weights"))
    if reasons:
        level = "partial" if partial else "not_ready"
        emit.step("manifest", status=level, reasons=reasons[:5], partial=partial)
        if not partial:
            emit.exit(1)
            return 1
    emit.step("install", status="done", result=result or {})
    emit.exit(0)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
