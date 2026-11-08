"""SVC 引擎安装插件接口、通用安装执行器与插件发现。

约定：具体插件模块（``tools/svc_engines/seedvc.py`` / ``yingmusic.py``）暴露
模块级 ``PLUGIN``（EnginePlugin 实例）。插件只声明固定元数据（repo / commit /
权重 / 入口 / 参数模板），实际联网动作统一由本模块的通用执行器完成：

    git_clone → create_venv → pip_install → download_weights → write_manifest
    → 原子 rename 到 ``engines/<id>``

失败语义：任一步失败即抛 ``InstallError``，调用方清理 staging 并退出非 0；
**绝不写入 engine.json**（避免假 ready）。固定 commit 必须是 40 位 hex；
全零占位、分支名兜底、未指定 ref 一律拒绝。
"""
from __future__ import annotations

import hashlib
import importlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_COMMIT_RE = re.compile(r"[0-9a-f]{40}")
_ZERO_COMMIT = "0" * 40

_VENV_TIMEOUT = 300
_PIP_TIMEOUT = 3600
_GIT_TIMEOUT = 600
_DOWNLOAD_TIMEOUT = 60
_HF_DEFAULT_ENDPOINT = "https://huggingface.co"
_MODELSCOPE_DEFAULT_ENDPOINT = "https://modelscope.cn/models"

# 可安装引擎目录（sovits_svc 为内置引擎，不由安装脚本处理）
ENGINE_CATALOG: dict[str, dict[str, str]] = {
    "seedvc": {
        "display_name": "Seed-VC",
        "kind": "zero_shot",
        "dir_name": "seed-vc",
        "repo_url": "https://github.com/Plachtaa/seed-vc",
        "entry_hint": "inference.py",
    },
    "yingmusic": {
        "display_name": "YingMusic-SVC",
        "kind": "zero_shot",
        "dir_name": "yingmusic-svc",
        "repo_url": "https://github.com/GiantAILab/YingMusic-SVC",
        "entry_hint": "my_inference.py",
    },
}


class InstallError(RuntimeError):
    """在线安装可读失败（命令、URL、校验或文件缺失）。"""


@dataclass(frozen=True)
class WeightSpec:
    """权重声明（安装后写入 engine.json 的 weights[]）。

    ``repo_id`` 为 HuggingFace / ModelScope 模型仓 id（如 ``Plachta/Seed-VC``），
    ``path`` 为安装后落盘路径（``engines/<id>/checkpoints/<file>``），
    ``sha256`` 为发布方公布的期望哈希（空串表示下载后仅记录实际哈希）。
    """

    id: str
    revision: str
    path: str
    sha256: str = ""
    repo_id: str = ""


def _tail(text: str, limit: int = 500) -> str:
    """截取输出末尾，避免把整段日志塞进异常。"""
    cleaned = (text or "").strip()
    return cleaned[-limit:] if len(cleaned) > limit else cleaned


def _kill_process_tree(proc: subprocess.Popen[str]) -> None:
    """超时后连同子进程一起终止（Windows git 会派生 git-remote-https）。"""
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
                capture_output=True,
                timeout=10,
            )
            return
        except Exception:  # noqa: BLE001 - 回退到单进程 kill
            pass
    else:
        try:
            import signal

            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            return
        except Exception:  # noqa: BLE001 - 回退到单进程 kill
            pass
    try:
        proc.kill()
    except Exception:  # noqa: BLE001 - 进程可能已退出
        pass


def _run(
    command: list[str],
    *,
    cwd: Path | None = None,
    timeout: int = _GIT_TIMEOUT,
) -> subprocess.CompletedProcess[str]:
    """执行外部命令；非 0/超时/不可执行统一抛可读 ``InstallError``。

    超时必须终止整棵进程树后再读取管道，否则 Windows 下 ``git`` 派生的
    ``git-remote-https`` 持有管道会让 ``communicate()`` 永久阻塞。
    """
    popen_kwargs: dict[str, Any] = {}
    if os.name == "nt" and hasattr(subprocess, "CREATE_NEW_PROCESS_GROUP"):
        popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    elif os.name != "nt":
        popen_kwargs["start_new_session"] = True
    try:
        proc = subprocess.Popen(
            command,
            cwd=str(cwd) if cwd is not None else None,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            **popen_kwargs,
        )
    except FileNotFoundError as exc:
        raise InstallError(f"命令不可用: {command[0]}（{exc}）") from exc

    try:
        stdout, stderr = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        _kill_process_tree(proc)
        try:
            proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        raise InstallError(
            f"命令超时（{timeout}s）: {' '.join(command[:4])}…"
        ) from exc

    if proc.returncode != 0:
        detail = _tail(stderr or stdout or "")
        raise InstallError(
            f"命令失败（exit={proc.returncode}）: {' '.join(command[:5])} — {detail}"
        )
    return subprocess.CompletedProcess(command, proc.returncode, stdout, stderr)


def is_commit_sha(value: str) -> bool:
    """是否 40 位小写 hex commit（全零占位不算有效 pin）。"""
    candidate = (value or "").strip().lower()
    return bool(_COMMIT_RE.fullmatch(candidate)) and candidate != _ZERO_COMMIT


def git_clone(
    repo_url: str,
    dest: str | os.PathLike[str],
    commit: str | None = None,
    ref: str | None = None,
    timeout: int = _GIT_TIMEOUT,
) -> str:
    """浅克隆固定 commit/ref 到 ``dest``，返回实际解析出的 40 位 commit。

    命令序列（禁止 ``git clone`` 全量历史）::

        git init <dest>
        git -C <dest> remote add origin <repo_url>
        git -C <dest> fetch --depth 1 origin <commit|ref>
        git -C <dest> checkout --detach FETCH_HEAD
        git -C <dest> rev-parse HEAD

    ``commit`` 为 40 位 hex 时优先按 commit 拉取；否则必须显式提供 ``ref``
    （tag/分支）。全零占位与“两者都未指定”一律拒绝。
    """
    if not repo_url or not str(repo_url).strip():
        raise InstallError("git_clone 缺少 repo_url")

    destination = Path(dest)
    pin = (commit or "").strip()
    if pin.lower() == _ZERO_COMMIT:
        raise InstallError("commit 为全零占位，拒绝安装；请写入真实 40 位 commit")

    if is_commit_sha(pin):
        spec = pin.lower()
    else:
        reference = (ref or "").strip()
        if not reference:
            raise InstallError(
                f"未提供可解析的固定引用：commit={pin or '<空>'} 不是 40 位 hex，且未指定 ref"
            )
        spec = reference

    if destination.exists():
        if not destination.is_dir():
            raise InstallError(f"clone 目标不是目录: {destination}")
        if any(destination.iterdir()):
            raise InstallError(f"clone 目标非空，拒绝覆盖: {destination}")
    else:
        destination.mkdir(parents=True, exist_ok=True)

    _run(["git", "init", "-q", str(destination)], timeout=timeout)
    _run(
        ["git", "-C", str(destination), "remote", "add", "origin", repo_url],
        timeout=timeout,
    )
    _run(
        ["git", "-C", str(destination), "fetch", "--depth", "1", "origin", spec],
        timeout=timeout,
    )
    _run(
        ["git", "-C", str(destination), "checkout", "--detach", "FETCH_HEAD"],
        timeout=timeout,
    )
    resolved = _run(
        ["git", "-C", str(destination), "rev-parse", "HEAD"], timeout=timeout
    ).stdout.strip().lower()
    if not is_commit_sha(resolved):
        raise InstallError(f"无法解析仓库 commit: {resolved!r}")
    if is_commit_sha(pin) and resolved != pin.lower():
        raise InstallError(f"实际 commit 与固定 pin 不符: {resolved} != {pin}")
    return resolved


def venv_python_path(venv_dir: str | os.PathLike[str]) -> Path:
    """返回 venv 解释器路径（Windows / POSIX 约定）。"""
    directory = Path(venv_dir)
    if os.name == "nt":
        return directory / "Scripts" / "python.exe"
    return directory / "bin" / "python"


def create_venv(
    python_exe: str | os.PathLike[str],
    venv_dir: str | os.PathLike[str],
    *,
    timeout: int = _VENV_TIMEOUT,
) -> Path:
    """用指定解释器创建独立 venv，返回 venv 内 python 路径。"""
    target = Path(venv_dir)
    if target.exists() and any(target.iterdir()):
        raise InstallError(f"venv 目标非空，拒绝覆盖: {target}")
    _run([str(python_exe), "-m", "venv", str(target)], timeout=timeout)
    python = venv_python_path(target)
    if not python.is_file():
        raise InstallError(f"venv 创建后找不到解释器: {python}")
    return python


def pip_install(
    venv_python: str | os.PathLike[str],
    requirements: str | os.PathLike[str],
    index_url: str | None = None,
    find_links: str | os.PathLike[str] | None = None,
    extra_index: str | None = None,
    *,
    timeout: int = _PIP_TIMEOUT,
) -> None:
    """在 venv 内 ``pip install -r requirements``（可叠加源参数）。"""
    python = Path(venv_python)
    req = Path(requirements)
    if not python.is_file():
        raise InstallError(f"venv 解释器缺失: {python}")
    if not req.is_file():
        raise InstallError(f"缺少 requirements 文件: {req}")

    command = [str(python), "-m", "pip", "install", "-r", str(req)]
    if index_url:
        command.extend(["--index-url", index_url])
    if extra_index:
        command.extend(["--extra-index-url", extra_index])
    if find_links:
        command.extend(["--find-links", str(find_links)])
    _run(command, timeout=timeout)


def _sha256_file(path: Path) -> str:
    """分块计算文件 sha256。"""
    digest = hashlib.sha256()
    with open(path, "rb") as fp:
        for chunk in iter(lambda: fp.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _weight_field(weight: Any, name: str, default: str = "") -> str:
    value = weight.get(name, default) if isinstance(weight, dict) else getattr(weight, name, default)
    return "" if value is None else str(value)


def _weight_url(
    repo_id: str,
    revision: str,
    filename: str,
    *,
    hf_endpoint: str | None,
    modelscope: bool | str | None,
) -> str:
    """构造 HF / ModelScope 权重直链。"""
    quoted = urllib.parse.quote(filename)
    if modelscope:
        base = (
            str(modelscope).rstrip("/")
            if isinstance(modelscope, str) and modelscope.strip()
            else _MODELSCOPE_DEFAULT_ENDPOINT
        )
        return f"{base}/{repo_id}/resolve/{revision}/{quoted}"
    endpoint = (hf_endpoint or os.environ.get("HF_ENDPOINT") or _HF_DEFAULT_ENDPOINT).rstrip("/")
    return f"{endpoint}/{repo_id}/resolve/{revision}/{quoted}"


def _download_one(
    url: str,
    target: Path,
    expected_sha256: str,
    *,
    retries: int,
    timeout: int = _DOWNLOAD_TIMEOUT,
) -> str:
    """流式下载到 ``*.part``，校验后 ``os.replace`` 原子落位；失败重试。"""
    attempts = max(1, int(retries))
    part = target.with_name(target.name + ".part")
    last_error: Exception | None = None

    for attempt in range(1, attempts + 1):
        digest = hashlib.sha256()
        try:
            request = urllib.request.Request(
                url,
                headers={"User-Agent": "CX-VoiceWorkStation/1.0 (svc-engine-installer)"},
            )
            with urllib.request.urlopen(request, timeout=timeout) as response, open(
                part, "wb"
            ) as fp:
                for chunk in iter(lambda: response.read(1024 * 1024), b""):
                    digest.update(chunk)
                    fp.write(chunk)
            actual = digest.hexdigest()
            if expected_sha256 and actual != expected_sha256.lower():
                raise InstallError(
                    f"权重 sha256 不符: 实际 {actual} / 期望 {expected_sha256}"
                )
            os.replace(part, target)
            return actual
        except Exception as exc:  # noqa: BLE001 - 网络/哈希失败统一重试后报错
            last_error = exc
            if part.exists():
                part.unlink(missing_ok=True)
            if attempt < attempts:
                time.sleep(min(2 ** (attempt - 1), 5))

    raise InstallError(f"权重下载失败（{attempts} 次）: {url} — {last_error}")


def download_weights(
    weights: Iterable[Any],
    dest_dir: str | os.PathLike[str],
    hf_endpoint: str | None = None,
    modelscope: bool | str | None = None,
    cache_dir: str | os.PathLike[str] | None = None,
    retries: int = 3,
) -> list[dict[str, str]]:
    """下载并校验声明权重，返回 ``[{id, revision, sha256, path}]``（path 为落盘绝对路径）。

    - 直链：HF ``https://huggingface.co/<repo>/resolve/<revision>/<path>``；
      ``--mirror modelscope`` 切到 ``https://modelscope.cn/models/<repo>/resolve/...``；
      ``HF_ENDPOINT`` / ``hf_endpoint`` 可覆盖 HF 域名（如 ``https://hf-mirror.com``）。
    - 原子性：先写 ``<file>.part``，sha256 通过后 ``os.replace``。
    - 缓存：``cache_dir`` 命中且哈希一致时直接复制，不重复下载。
    """
    destination = Path(dest_dir)
    destination.mkdir(parents=True, exist_ok=True)
    cache = Path(cache_dir) if cache_dir else None
    if cache:
        cache.mkdir(parents=True, exist_ok=True)

    results: list[dict[str, str]] = []
    for weight in weights:
        repo_id = _weight_field(weight, "repo_id").strip()
        revision = _weight_field(weight, "revision").strip()
        declared_path = _weight_field(weight, "path").strip()
        expected = _weight_field(weight, "sha256").strip().lower()
        weight_id = _weight_field(weight, "id") or Path(declared_path).stem
        if not repo_id:
            raise InstallError(f"权重 {weight_id} 缺少 repo_id，无法确定下载来源")
        if not revision:
            raise InstallError(f"权重 {weight_id} 缺少固定 revision（不允许 main 兜底）")
        if not declared_path:
            raise InstallError(f"权重 {weight_id} 缺少安装路径")

        filename = Path(declared_path).name
        target = destination / filename
        if target.is_file() and (
            not expected or _sha256_file(target) == expected
        ):
            results.append(
                {
                    "id": weight_id,
                    "revision": revision,
                    "sha256": _sha256_file(target),
                    "path": str(target),
                }
            )
            continue

        cached = cache / f"{repo_id.replace('/', '--')}--{revision}--{filename}" if cache else None
        if cached is not None and cached.is_file():
            if expected and _sha256_file(cached) != expected:
                cached.unlink(missing_ok=True)
            else:
                part = target.with_name(target.name + ".part")
                shutil.copy2(cached, part)
                os.replace(part, target)
                results.append(
                    {
                        "id": weight_id,
                        "revision": revision,
                        "sha256": _sha256_file(target),
                        "path": str(target),
                    }
                )
                continue

        url = _weight_url(
            repo_id,
            revision,
            filename,
            hf_endpoint=hf_endpoint,
            modelscope=modelscope,
        )
        digest = _download_one(url, target, expected, retries=retries)
        if cached is not None:
            part = cached.with_name(cached.name + ".part")
            shutil.copy2(target, part)
            os.replace(part, cached)
        results.append(
            {
                "id": weight_id,
                "revision": revision,
                "sha256": digest,
                "path": str(target),
            }
        )
    return results


def _manifest_path_str(path: Path) -> str:
    """项目内路径写相对路径（锚定项目根），项目外写绝对路径。"""
    resolved = Path(path).resolve()
    try:
        return resolved.relative_to(_PROJECT_ROOT).as_posix()
    except ValueError:
        return str(resolved)


def write_manifest(
    engine_id: str,
    *,
    engine_dir: str | os.PathLike[str],
    repo_url: str,
    commit: str,
    venv_dir: str | os.PathLike[str],
    entry: str | os.PathLike[str],
    weights: Iterable[dict[str, str]],
    args_template: Iterable[str],
    kind: str = "zero_shot",
    manifest_dir: str | os.PathLike[str] | None = None,
    installed_at: str | None = None,
) -> Path:
    """按 ``contracts/svc-engine-manifest.schema.json`` 构造并原子写入 engine.json。

    ``engine_dir`` 用于渲染清单内的最终路径（可指向尚未 rename 的最终位置）；
    ``manifest_dir`` 指定实际落盘目录（安装时传 staging）。结构非法时抛
    ``InstallError``，绝不写半截文件。
    """
    if not is_commit_sha(commit):
        raise InstallError(f"manifest.repo.commit 必须是 40 位 hex，收到: {commit!r}")

    target_dir = Path(engine_dir)
    weight_items: list[dict[str, Any]] = []
    for item in weights:
        weight_items.append(
            {
                "id": str(item.get("id") or ""),
                "revision": str(item.get("revision") or ""),
                "sha256": str(item.get("sha256") or ""),
                "path": str(item.get("path") or ""),
            }
        )

    from workstation.services.svc import manifest

    data: dict[str, Any] = {
        "schema_version": manifest.MANIFEST_SCHEMA_VERSION,
        "sdk_version": manifest.MANIFEST_SDK_VERSION,
        "engine_id": engine_id,
        "kind": kind,
        "repo": {"url": repo_url, "commit": commit},
        "runtime": {
            "venv": _manifest_path_str(Path(venv_dir)),
            "entry": _manifest_path_str(Path(entry)),
        },
        "weights": [
            {
                "id": item["id"],
                "revision": item["revision"],
                "sha256": item["sha256"],
                "path": _manifest_path_str(Path(item["path"])),
            }
            for item in weight_items
        ],
        "cli": {"args_template": list(args_template) or ["--help"]},
        "health": {"probe": ["--help"], "timeout_s": 60},
        "installed_at": installed_at
        or datetime.now().astimezone().isoformat(timespec="seconds"),
    }

    problems = manifest.validate_manifest(data, engine_id)
    if problems:
        raise InstallError("engine.json 校验失败: " + "; ".join(problems))

    directory = Path(manifest_dir) if manifest_dir is not None else target_dir
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / manifest.MANIFEST_FILENAME
    tmp_path = target.with_suffix(".json.tmp")
    with open(tmp_path, "w", encoding="utf-8") as fp:
        json.dump(data, fp, ensure_ascii=False, indent=2)
        fp.write("\n")
    os.replace(tmp_path, target)
    return target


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


def resolve_entry(directory: str | os.PathLike[str], hint: str = "") -> Path:
    """定位推理入口；``hint`` 缺失时按常见文件名探测。"""
    root = Path(directory)
    candidates = [hint] if hint else []
    candidates.extend(["inference.py", "my_inference.py", "infer.py", "main.py", "app.py"])
    seen: set[str] = set()
    for name in candidates:
        if not name or name in seen:
            continue
        seen.add(name)
        path = root / name
        if path.is_file():
            return path
    raise InstallError(
        f"未找到推理入口（尝试: {', '.join(seen)}）；请在插件中设置 entry_hint"
    )


class EnginePlugin:
    """安装插件基类：声明固定元数据，``install()`` 复用通用执行器。"""

    engine_id: str = ""
    display_name: str = ""
    kind: str = "zero_shot"
    dir_name: str = ""
    repo_url: str = ""
    commit: str = ""
    ref: str = ""
    weights: list[WeightSpec] = []
    entry_hint: str = ""
    args_template: list[str] = []
    # 固定输出目录（相对引擎目录）：部分 CLI 无 --output，产物写在 CWD 下的固定目录。
    # 该字段只用于计划展示与安装后建目录；manifest 契约 runtime 仅含 venv/entry，不写入。
    output_dir_hint: str = ""
    pending: bool = False
    pending_reason: str = ""

    @classmethod
    def venv_python(cls, engine_dir: Path) -> Path:
        """返回独立 venv 的解释器路径（Windows / POSIX 约定）。"""
        return venv_python_path(engine_dir / ".venv")

    def build_plan(
        self,
        *,
        engine_dir: Path,
        device: str,
        mirror: str,
        cache_dir: Path,
        torch_index: str | None = None,
        offline_pack: str | None = None,
    ) -> dict[str, Any]:
        """构造可打印/可测试的安装计划（不产生任何副作用）。"""
        venv_dir = engine_dir / ".venv"
        entry = str(engine_dir / self.entry_hint) if self.entry_hint else ""
        commit_label = self.commit or "<缺少固定 commit>"
        plan: dict[str, Any] = {
            "engine": self.engine_id,
            "display_name": self.display_name,
            "kind": self.kind,
            "pending": self.pending,
            "engine_dir": str(engine_dir),
            "device": device,
            "mirror": mirror,
            "cache_dir": str(cache_dir),
            "torch_index": torch_index,
            "offline_pack": offline_pack,
            "repo": {"url": self.repo_url, "commit": self.commit},
            "venv": {"dir": str(venv_dir), "python": str(self.venv_python(engine_dir))},
            "entry": entry,
            "output_dir": str(engine_dir / self.output_dir_hint) if self.output_dir_hint else "",
            "weights": [asdict(weight) for weight in self.weights],
            "args_template": list(self.args_template),
            "steps": [
                "检查 git / python 可用性",
                f"clone 固定 commit（git init + fetch --depth 1 {self.repo_url} @ {commit_label}）",
                "创建独立 .venv",
                "安装 requirements（可选 --torch-index）",
                "下载并校验权重（可选 --mirror modelscope / --no-weights）",
                "写入 engines/<id>/engine.json（repo.commit 为实际解析值）",
            ],
        }
        if self.pending_reason:
            plan["notes"] = [self.pending_reason]
        return plan

    def install(self, plan: dict[str, Any]) -> dict[str, Any]:
        """执行在线安装：clone → venv → pip → weights → manifest → 原子提交。"""
        if self.pending:
            raise InstallError(self.pending_reason or f"{self.display_name} 安装插件未接入")

        engine_dir = Path(plan["engine_dir"])
        engine_root = engine_dir.parent
        engine_root.mkdir(parents=True, exist_ok=True)
        staging = engine_root / f".{engine_dir.name}.staging"
        emit = plan.get("emit") or (lambda *args, **kwargs: None)
        mirror = str(plan.get("mirror") or "hf")
        no_deps = bool(plan.get("no_deps"))
        no_weights = bool(plan.get("no_weights"))
        cache_dir = Path(plan["cache_dir"]) if plan.get("cache_dir") else None

        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        try:
            if staging.exists():
                raise InstallError(f"无法清理旧 staging（可能被占用）: {staging}")
            staging.mkdir(parents=True, exist_ok=True)

            emit("clone", status="running", repo=self.repo_url, commit=self.commit)
            commit = git_clone(
                self.repo_url,
                staging,
                commit=self.commit,
                ref=getattr(self, "ref", "") or None,
                timeout=_GIT_TIMEOUT,
            )
            emit("clone", status="ok", commit=commit)

            emit("venv", status="running")
            python = create_venv(sys.executable, staging / ".venv")
            emit("venv", status="ok", python=str(python))

            if no_deps:
                emit("pip", status="skipped", reason="--no-deps")
            else:
                emit("pip", status="running", extra_index=plan.get("torch_index") or "")
                pip_install(
                    python,
                    staging / "requirements.txt",
                    extra_index=plan.get("torch_index") or None,
                )
                emit("pip", status="ok")

            declared_weights = list(self.weights)
            downloaded: list[dict[str, str]] = []
            if no_weights:
                emit("weights", status="skipped", reason="--no-weights")
                for weight in declared_weights:
                    filename = Path(weight.path).name
                    downloaded.append(
                        {
                            "id": weight.id,
                            "revision": weight.revision,
                            "sha256": weight.sha256,
                            "path": str(engine_dir / "checkpoints" / filename),
                        }
                    )
            else:
                emit(
                    "weights",
                    status="running",
                    count=len(declared_weights),
                    mirror=mirror,
                )
                raw = download_weights(
                    declared_weights,
                    staging / "checkpoints",
                    hf_endpoint=os.environ.get("HF_ENDPOINT"),
                    modelscope=(mirror == "modelscope"),
                    cache_dir=cache_dir,
                )
                by_id = {item["id"]: item for item in raw}
                for weight in declared_weights:
                    filename = Path(weight.path).name
                    item = by_id.get(weight.id) or {
                        "sha256": "",
                        "revision": weight.revision,
                    }
                    downloaded.append(
                        {
                            "id": weight.id,
                            "revision": item.get("revision") or weight.revision,
                            "sha256": item.get("sha256", ""),
                            "path": str(engine_dir / "checkpoints" / filename),
                        }
                    )
                emit("weights", status="ok", count=len(downloaded))

            entry = resolve_entry(staging, self.entry_hint)
            entry_relative = entry.relative_to(staging)
            if not no_weights:
                for weight in declared_weights:
                    installed = staging / "checkpoints" / Path(weight.path).name
                    if not installed.is_file():
                        raise InstallError(f"权重未落盘: {installed}")

            # 无 --output 的引擎在固定目录写产物；预先建目录，避免首推理前目录缺失。
            if self.output_dir_hint:
                (staging / self.output_dir_hint).mkdir(parents=True, exist_ok=True)

            emit("manifest", status="writing")
            manifest_path = write_manifest(
                self.engine_id,
                engine_dir=engine_dir,
                repo_url=self.repo_url,
                commit=commit,
                venv_dir=engine_dir / ".venv",
                entry=engine_dir / entry_relative,
                weights=downloaded,
                args_template=self.args_template,
                kind=self.kind,
                manifest_dir=staging,
            )
            _commit_staging(staging, engine_dir)
            final_manifest = engine_dir / manifest_path.name
            emit(
                "manifest",
                status="ok",
                path=str(final_manifest),
                partial=no_weights,
            )
            return {
                "engine": self.engine_id,
                "engine_dir": str(engine_dir),
                "manifest": str(final_manifest),
                "commit": commit,
                "weights": len(downloaded),
                "no_weights": no_weights,
            }
        except Exception:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)
            raise


class PendingEnginePlugin(EnginePlugin):
    """插件未落地时的占位：只允许 --dry-run 计划打印。"""

    pending = True

    def __init__(self, engine_id: str, reason: str = ""):
        meta = ENGINE_CATALOG[engine_id]
        self.engine_id = engine_id
        self.display_name = meta["display_name"]
        self.kind = meta["kind"]
        self.dir_name = meta["dir_name"]
        self.repo_url = meta["repo_url"]
        self.entry_hint = meta["entry_hint"]
        self.pending_reason = reason or (
            f"{self.display_name} 安装插件尚未接入（等待后续任务），当前仅支持 --dry-run"
        )

    def install(self, plan: dict[str, Any]) -> dict[str, Any]:
        raise InstallError(self.pending_reason)


def get_plugin(engine_id: str) -> EnginePlugin:
    """返回指定引擎的安装插件；未知 id 抛 KeyError。"""
    if engine_id not in ENGINE_CATALOG:
        raise KeyError(engine_id)

    module_name = f"{__package__}.{engine_id}" if __package__ else f"svc_engines.{engine_id}"
    try:
        module = importlib.import_module(module_name)
    except ImportError:
        return PendingEnginePlugin(engine_id)
    except Exception as exc:  # noqa: BLE001 - 插件导入失败按未接入处理
        return PendingEnginePlugin(engine_id, reason=f"安装插件导入失败: {exc}")

    plugin = getattr(module, "PLUGIN", None)
    if not isinstance(plugin, EnginePlugin):
        return PendingEnginePlugin(
            engine_id,
            reason=f"安装插件未暴露 PLUGIN（{module_name}）",
        )
    return plugin
