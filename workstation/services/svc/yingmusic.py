"""YingMusic-SVC 引擎适配器：manifest 驱动的零样本变声。

入口与参数不硬编码：以 ``engines/yingmusic-svc/engine.json`` 的
``runtime.entry`` / ``cli.args_template`` 为准（安装脚本探测后写入）。
就绪检测额外执行 ``health.probe``（默认 ``--help``，子进程 60s 超时、
结果缓存 60s），预检不加载权重，也不在本进程 import torch。
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Any

from workstation.services.security_utils import _WS_ROOT
from workstation.services.svc.base import (
    ENGINE_KINDS,
    SvcError,
    SvcReadiness,
    SvcRequest,
    SvcResult,
)
from workstation.services.svc.manifest import (
    ENGINE_DIR_NAMES,
    MANIFEST_FILENAME,
    _missing_runtime_files,
    engine_root_dir,
    engine_settings,
    resolve_engine_dir,
    resolve_manifest_path,
    resolve_project_path,
    validate_manifest,
)

logger = logging.getLogger(__name__)

_SDK_VERSION = "1.0"
_INSTALL_HINT = "python tools/install_svc_engine.py --engine yingmusic"

# 模板占位符：{audio}/{reference}/{output}/{transpose}/{engine_params.<key>}
# 以及引擎级常量 {checkpoint}/{config}/{cuda}/{fp16}（YingMusic CLI 无默认值，必须显式传）。
_PLACEHOLDER_RE = re.compile(r"\{([^{}]+)\}")
# audio/reference 必需；output 可选——部分引擎 CLI（如 YingMusic）固定写入 outputs/，
# 此时由 runtime.output_dir（缺省 <entry 同级>/outputs）事后收集产物。
_REQUIRED_PLACEHOLDERS: tuple[str, ...] = ("audio", "reference")
_SUPPORTED_PLACEHOLDERS: frozenset[str] = frozenset(
    {"audio", "reference", "output", "transpose", "checkpoint", "config", "cuda", "fp16"}
)
_ENGINE_PARAM_PREFIX = "engine_params."

_PRECHECK_TTL_SECONDS = 60.0
_PRECHECK_MAX_TIMEOUT_SECONDS = 60.0
_DEFAULT_TIMEOUT_SECONDS = 900.0
_MAX_TIMEOUT_SECONDS = 1800.0

# (engine_id, python, entry, probe, timeout) → (时间戳, 是否通过, 失败原因)
_precheck_cache: dict[tuple[Any, ...], tuple[float, bool, str]] = {}

# 已提示过的「配置目录 → engine_root 回退」组合，避免每次 probe 重复刷日志
_dir_fallback_warned: set[tuple[str, str]] = set()


def _now() -> float:
    """时钟注入点（测试 monkeypatch 以验证 60s 预检缓存）。"""
    return time.monotonic()


def invalidate_precheck(engine_id: str | None = None) -> None:
    """清空预检缓存；安装/卸载引擎后由调用方触发。"""
    if engine_id is None:
        _precheck_cache.clear()
        return
    for key in [item for item in _precheck_cache if item[0] == engine_id]:
        _precheck_cache.pop(key, None)


def _venv_python(venv_dir: Path) -> Path:
    """返回 venv 解释器路径（Windows / POSIX 约定）。"""
    if os.name == "nt":
        return venv_dir / "Scripts" / "python.exe"
    return venv_dir / "bin" / "python"


def _is_executable(path: Path) -> bool:
    """解释器必须是文件；POSIX 下额外检查执行位（Windows 无 X_OK 语义）。"""
    if not path.is_file():
        return False
    if os.name == "nt":
        return True
    return os.access(path, os.X_OK)


def _iter_placeholders(template: list[str]) -> list[str]:
    """按出现顺序收集模板占位符名（含 ``engine_params.<key>``）。"""
    names: list[str] = []
    for item in template:
        names.extend(_PLACEHOLDER_RE.findall(item))
    return names


def _unknown_placeholders(template: list[str]) -> list[str]:
    """返回不被适配器支持的占位符（去重、保持出现顺序）。"""
    unknown: list[str] = []
    for name in _iter_placeholders(template):
        if name in _SUPPORTED_PLACEHOLDERS:
            continue
        if name.startswith(_ENGINE_PARAM_PREFIX):
            key = name[len(_ENGINE_PARAM_PREFIX) :]
            if key and "." not in key:
                continue
        if name not in unknown:
            unknown.append(name)
    return unknown


def _missing_required_placeholders(template: list[str]) -> list[str]:
    """返回缺失的必需占位符。"""
    present = set(_iter_placeholders(template))
    return [name for name in _REQUIRED_PLACEHOLDERS if name not in present]


def _render_template(
    template: list[str],
    context: dict[str, Any],
    *,
    engine_id: str,
) -> list[str]:
    """按上下文渲染参数模板；未知占位符视为引擎未就绪。"""
    unknown = _unknown_placeholders(template)
    if unknown:
        raise SvcError(
            "SVC_ENGINE_NOT_READY",
            "YingMusic-SVC args_template 含未知占位符: "
            + ", ".join(f"{{{name}}}" for name in unknown),
            details={"engine": engine_id, "unknown_placeholders": unknown},
        )

    engine_params = context.get("engine_params") or {}

    def _replace(match: re.Match[str]) -> str:
        name = match.group(1)
        if name in _SUPPORTED_PLACEHOLDERS:
            return str(context[name])
        key = name[len(_ENGINE_PARAM_PREFIX) :]
        if key not in engine_params:
            raise SvcError(
                "SVC_INFER_FAILED",
                f"args_template 引用了未提供的 engine_params.{key}",
                details={"engine": engine_id, "param": key},
            )
        return str(engine_params[key])

    return [_PLACEHOLDER_RE.sub(_replace, item) for item in template]


async def _run_subprocess(
    args: list[str],
    *,
    cwd: Path,
    timeout: float,
    env: dict[str, str] | None = None,
) -> tuple[bytes, bytes]:
    """执行子进程；超时先 terminate 再 kill，非 0 退出抛 RuntimeError。"""
    process = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        cwd=str(cwd),
        env=env,
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if sys.platform == "win32" else 0,
    )
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            process.terminate()
        except ProcessLookupError:
            pass
        try:
            await asyncio.wait_for(process.wait(), timeout=5.0)
        except asyncio.TimeoutError:
            logger.error("YingMusic-SVC subprocess did not exit after terminate, killing")
            try:
                process.kill()
            except ProcessLookupError:
                pass
            try:
                await asyncio.wait_for(process.wait(), timeout=5.0)
            except asyncio.TimeoutError:
                pass
        raise

    if process.returncode != 0:
        error_msg = stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(
            f"return code {process.returncode}: {error_msg[:500] or '<no stderr>'}"
        )
    return stdout, stderr


def _cleanup(path: Path) -> None:
    """best-effort 删除失败推理留下的半成品。"""
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


_AUDIO_SUFFIXES = {".wav", ".flac", ".mp3", ".m4a", ".ogg"}

# 无 ``{output}`` 占位符的收集路径互斥：CLI 固定写同一 ``outputs/`` 目录，
# 并发推理会互相认领/移动对方产物。锁只覆盖「启动子进程 → 收集 → 移动到目标」，
# 不覆盖预检/路径校验；有 ``{output}`` 的引擎不进入该锁。
_collect_lock: asyncio.Lock | None = None


def _get_collect_lock() -> asyncio.Lock:
    """返回收集路径的进程内互斥锁（模块级惰性单例）。"""
    global _collect_lock
    if _collect_lock is None:
        _collect_lock = asyncio.Lock()
    return _collect_lock


def _snapshot_collect_dir(directory: Path) -> dict[Path, tuple[int, int]]:
    """记录收集目录基线快照 ``{path: (st_mtime_ns, st_size)}``。"""
    if not directory.is_dir():
        return {}
    snapshot: dict[Path, tuple[int, int]] = {}
    for item in directory.iterdir():
        try:
            if not item.is_file():
                continue
            stat = item.stat()
        except OSError:
            continue
        snapshot[item] = (stat.st_mtime_ns, stat.st_size)
    return snapshot


def _mtime_ns(path: Path) -> int:
    """安全取 ``st_mtime_ns``（文件被并发移走时返回 -1，不抛错）。"""
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return -1


def _claim_new_audio(
    directory: Path,
    baseline: dict[Path, tuple[int, int]],
) -> Path | None:
    """在固定输出目录认领「快照后新增或元数据已变化」的音频产物。

    多候选取 ``st_mtime_ns`` 最大者，并以 ``logger.warning`` 记录被忽略的候选
    （不得静默丢弃，便于排查 CLI 一次写多文件的情形）。
    """
    if not directory.is_dir():
        return None
    candidates: list[Path] = []
    for item in directory.iterdir():
        try:
            if not item.is_file() or item.suffix.lower() not in _AUDIO_SUFFIXES:
                continue
            stat = item.stat()
        except OSError:
            continue
        if baseline.get(item) == (stat.st_mtime_ns, stat.st_size):
            continue
        candidates.append(item)
    if not candidates:
        return None
    newest = max(candidates, key=_mtime_ns)
    ignored = [item for item in candidates if item != newest]
    if ignored:
        logger.warning(
            "YingMusic-SVC 收集目录存在多个新产物，仅认领最新: chosen=%s ignored=%s",
            newest.name,
            ", ".join(sorted(item.name for item in ignored)),
        )
    return newest


def _move_or_convert(source: Path, target: Path) -> None:
    """把引擎产物归一到目标 wav；非 wav 优先 soundfile 转写，失败回退复制。"""
    if source.suffix.lower() == ".wav":
        shutil.move(str(source), str(target))
        return
    try:
        import soundfile as sf  # 局部导入，避免引擎未安装时拖慢启动

        data, samplerate = sf.read(str(source), always_2d=True)
        sf.write(str(target), data, samplerate, subtype="PCM_16")
        source.unlink(missing_ok=True)
        return
    except Exception:  # noqa: BLE001 - 转换失败时保留原始文件副本
        logger.warning("YingMusic-SVC 产物转换失败，回退复制: %s", source)
        shutil.copyfile(str(source), str(target))


class YingMusicEngine:
    """YingMusic-SVC（zero_shot）适配器。"""

    id = "yingmusic"
    display_name = "YingMusic-SVC"
    kind = ENGINE_KINDS["yingmusic"]

    def __init__(self, settings: Any | None = None):
        self._settings = settings

    def _settings_or_default(self) -> Any:
        """延迟取配置，避免测试注入时触发单例读取。"""
        if self._settings is not None:
            return self._settings
        from workstation.config import get_settings

        return get_settings()

    def _options(self) -> dict[str, Any]:
        return engine_settings(self.id, self._settings_or_default())

    def _engine_dir(self) -> Path:
        """解析引擎目录：配置口径优先，缺清单时回退 ``engine_root/<dir_name>``。

        ``svc.engines.yingmusic.dir`` 的契约默认值是项目相对 ``engines/yingmusic-svc``，
        而安装器 ``write_manifest`` 按 ``svc.engine_root`` 落盘；``engine_root`` 被改到
        项目外（桌面分发 / AppData）时两者会分叉，导致「清单已安装但读不到」。
        故首选目录无 ``engine.json`` 时回退引擎根目录，并留 warning 便于排查。
        """
        settings = self._settings_or_default()
        primary = resolve_engine_dir(self.id, settings)
        if (primary / MANIFEST_FILENAME).is_file():
            return primary
        fallback = engine_root_dir(settings) / ENGINE_DIR_NAMES.get(self.id, self.id)
        if fallback != primary and (fallback / MANIFEST_FILENAME).is_file():
            pair = (str(primary), str(fallback))
            if pair not in _dir_fallback_warned:
                _dir_fallback_warned.add(pair)
                logger.warning(
                    "YingMusic-SVC 清单不在配置目录，已回退 engine_root: %s -> %s",
                    primary,
                    fallback,
                )
            return fallback
        return primary

    def _read_manifest(self) -> tuple[dict[str, Any] | None, list[str]]:
        """读取并校验引擎目录下的 ``engine.json``，返回 ``(数据, 未就绪原因)``。"""
        path = self._engine_dir() / MANIFEST_FILENAME
        if not path.is_file():
            return None, [f"未找到引擎清单: {path}"]
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            return None, [f"引擎清单读取失败: {path}: {exc}"]
        if not isinstance(data, dict):
            return None, [f"引擎清单必须是 JSON 对象: {path}"]

        reasons = validate_manifest(data, self.id)
        if reasons:
            return data, reasons
        # 复用 T1 的运行时文件存在性检查（venv 目录 / entry / 权重）
        return data, _missing_runtime_files(data)

    def _resolve_python(self, data: dict[str, Any]) -> Path | None:
        """解析并可执行性校验解释器：配置优先，回退 manifest runtime.venv。"""
        configured = (self._options().get("venv_python") or "").strip()
        if configured:
            candidate = Path(configured)
            if candidate.is_absolute() or "\\" in configured or "/" in configured:
                resolved = resolve_project_path(configured)
                return resolved if _is_executable(resolved) else None
            found = shutil.which(configured)
            return Path(found) if found else None

        venv = ((data.get("runtime") or {}).get("venv") or "").strip()
        if not venv:
            return None
        resolved = _venv_python(resolve_manifest_path(venv))
        return resolved if _is_executable(resolved) else None

    async def _precheck(
        self,
        data: dict[str, Any],
        python_path: Path,
    ) -> tuple[bool, str]:
        """``health.probe`` 轻量预检（60s 超时、结果缓存 60s，不加载权重）。"""
        entry = resolve_manifest_path(str((data.get("runtime") or {}).get("entry") or ""))
        health = data.get("health") or {}
        probe = [str(item) for item in (health.get("probe") or ["--help"])]
        try:
            raw_timeout = float(health.get("timeout_s") or _PRECHECK_MAX_TIMEOUT_SECONDS)
        except (TypeError, ValueError):
            raw_timeout = _PRECHECK_MAX_TIMEOUT_SECONDS
        timeout = min(max(raw_timeout, 1.0), _PRECHECK_MAX_TIMEOUT_SECONDS)

        key = (self.id, str(python_path), str(entry), tuple(probe), timeout)
        now = _now()
        cached = _precheck_cache.get(key)
        if cached is not None and now - cached[0] < _PRECHECK_TTL_SECONDS:
            return cached[1], cached[2]

        args = [str(python_path), str(entry), *probe]
        try:
            await _run_subprocess(args, cwd=entry.parent, timeout=timeout)
        except asyncio.TimeoutError:
            ok, message = False, f"预检超时（{timeout:g}s）: {entry.name} {' '.join(probe)}".strip()
        except Exception as exc:  # noqa: BLE001 - 预检失败必须转为可读原因
            ok, message = False, f"预检失败: {exc}"
        else:
            ok, message = True, ""

        _precheck_cache[key] = (now, ok, message)
        return ok, message

    async def probe(self) -> SvcReadiness:
        """就绪检测：清单/权重/解释器/占位符齐全且 ``--help`` 预检通过。"""
        data, reasons = self._read_manifest()
        weights = data.get("weights") if isinstance(data, dict) else None
        models_count = len(weights) if isinstance(weights, list) else 0
        sdk_version = str(data.get("sdk_version") or "") if isinstance(data, dict) else ""

        if not reasons and isinstance(data, dict):
            python_path = self._resolve_python(data)
            if python_path is None:
                reasons.append(
                    "venv python 不可执行（runtime.venv 或 "
                    "svc.engines.yingmusic.venv_python）"
                )

            template = [str(item) for item in ((data.get("cli") or {}).get("args_template") or [])]
            missing = _missing_required_placeholders(template)
            if missing:
                reasons.append(
                    "args_template 缺少必需占位符: "
                    + ", ".join(f"{{{name}}}" for name in missing)
                )
            unknown = _unknown_placeholders(template)
            if unknown:
                reasons.append(
                    "args_template 含未知占位符: "
                    + ", ".join(f"{{{name}}}" for name in unknown)
                )
            if "config" in set(_iter_placeholders(template)):
                config_path = self._config_path()
                if not config_path.is_file():
                    reasons.append(f"模型配置缺失: {config_path}")
            if self._is_cpu_device():
                reasons.append(
                    "YingMusic-SVC 仅支持 CUDA（上游 CLI 固定 torch.device('cuda:N')，无 CPU 分支）"
                )

            if not reasons and python_path is not None:
                ok, message = await self._precheck(data, python_path)
                if not ok:
                    reasons.append(message)

        return SvcReadiness(
            id=self.id,
            name=self.display_name,
            kind=self.kind,
            ready=not reasons,
            reasons=reasons,
            models_count=models_count,
            install_hint="" if not reasons else _INSTALL_HINT,
            sdk_version=sdk_version,
        )

    async def list_models(self) -> list[dict[str, Any]]:
        """列出 manifest 声明的权重（只读，不下载）。"""
        data, _ = self._read_manifest()
        if not isinstance(data, dict):
            return []
        models: list[dict[str, Any]] = []
        for item in data.get("weights") or []:
            if not isinstance(item, dict):
                continue
            path = resolve_manifest_path(str(item.get("path") or ""))
            models.append(
                {
                    "id": item.get("id"),
                    "revision": item.get("revision"),
                    "sha256": item.get("sha256") or "",
                    "path": str(path),
                    "exists": path.is_file(),
                }
            )
        return models

    def _whitelist_roots(self) -> list[Path]:
        """输入白名单：``data/input``、``data/music/songs``、``data/voice_refs``。"""
        settings = self._settings_or_default()
        svc = getattr(settings, "svc", None)
        data_root_value = (getattr(svc, "data_root", "") or "") if svc is not None else ""
        data_root = (
            resolve_project_path(data_root_value)
            if data_root_value
            else (_WS_ROOT / "data")
        )
        reference_value = (
            (getattr(svc, "reference_root", "") or "") if svc is not None else ""
        )
        reference_root = (
            resolve_project_path(reference_value)
            if reference_value
            else (data_root / "voice_refs")
        )
        return [
            (data_root / "input").resolve(),
            (data_root / "music" / "songs").resolve(),
            reference_root.resolve(),
        ]

    def _validate_audio(self, audio_path: str) -> Path:
        """校验输入音频落在白名单与 ``realpath`` 之内。

        相对路径锚定项目根（与 ``seedvc`` 同口径，``resolve_project_path``），
        不锚定进程 CWD——避免换工作目录后指向错误位置。
        """
        if not audio_path:
            raise SvcError(
                "SVC_INFER_FAILED",
                "YingMusic-SVC 需要 audio_path",
                details={"engine": self.id},
            )
        try:
            resolved = resolve_project_path(audio_path).resolve()
        except (OSError, RuntimeError) as exc:
            raise SvcError(
                "SVC_INFER_FAILED",
                f"无效的 audio_path: {audio_path}: {exc}",
                details={"engine": self.id},
            ) from exc
        roots = self._whitelist_roots()
        if not any(resolved.is_relative_to(root) for root in roots):
            raise SvcError(
                "SVC_INFER_FAILED",
                f"audio_path 不在白名单内: {resolved}",
                details={"engine": self.id, "allowed": [str(root) for root in roots]},
            )
        if not resolved.is_file():
            raise SvcError(
                "SVC_INFER_FAILED",
                f"audio_path 不存在: {resolved}",
                details={"engine": self.id},
            )
        return resolved

    def _resolve_reference(self, request: SvcRequest) -> Path:
        """参考音色解析：``voice_ref_id`` 优先，其次 ``reference_audio_path``。

        相对路径锚定项目根（与 ``seedvc`` 同口径），不锚定进程 CWD。
        """
        voice_ref_id = (request.voice_ref_id or "").strip()
        if voice_ref_id:
            root = self._whitelist_roots()[-1]
            try:
                candidate = (root / voice_ref_id / "ref.wav").resolve()
            except (OSError, RuntimeError) as exc:
                raise SvcError(
                    "VOICE_REF_INVALID",
                    f"音色卡路径无效: {voice_ref_id}: {exc}",
                    details={"engine": self.id, "voice_ref_id": voice_ref_id},
                ) from exc
            if not candidate.is_relative_to(root):
                raise SvcError(
                    "VOICE_REF_INVALID",
                    f"voice_ref_id 越界: {voice_ref_id}",
                    details={"engine": self.id, "voice_ref_id": voice_ref_id},
                )
            if not candidate.is_file():
                raise SvcError(
                    "VOICE_REF_INVALID",
                    f"音色卡不存在或缺少 ref.wav: {voice_ref_id}",
                    details={"engine": self.id, "voice_ref_id": voice_ref_id},
                )
            return candidate

        reference_path = (request.reference_audio_path or "").strip()
        if reference_path:
            try:
                resolved = resolve_project_path(reference_path).resolve()
            except (OSError, RuntimeError) as exc:
                raise SvcError(
                    "VOICE_REF_INVALID",
                    f"参考音频路径无效: {reference_path}: {exc}",
                    details={"engine": self.id},
                ) from exc
            roots = self._whitelist_roots()
            if not any(resolved.is_relative_to(root) for root in roots):
                raise SvcError(
                    "VOICE_REF_INVALID",
                    f"reference_audio_path 不在白名单内: {resolved}",
                    details={"engine": self.id, "allowed": [str(root) for root in roots]},
                )
            if not resolved.is_file():
                raise SvcError(
                    "VOICE_REF_INVALID",
                    f"参考音色不存在: {resolved}",
                    details={"engine": self.id},
                )
            return resolved

        raise SvcError(
            "VOICE_REF_INVALID",
            "YingMusic-SVC 需要参考音色（voice_ref_id 或 reference_audio_path）",
            details={"engine": self.id},
        )

    def _output_dir(self) -> Path:
        """推理产物目录：沿用 ``sovits_svc.infer_output_dir``（data/svc-results）。"""
        settings = self._settings_or_default()
        legacy = getattr(settings, "sovits_svc", None)
        configured = (getattr(legacy, "infer_output_dir", "") or "") if legacy is not None else ""
        if configured:
            return resolve_project_path(configured)
        svc = getattr(settings, "svc", None)
        data_root_value = (getattr(svc, "data_root", "") or "") if svc is not None else ""
        data_root = (
            resolve_project_path(data_root_value)
            if data_root_value
            else (_WS_ROOT / "data")
        )
        return data_root / "svc-results"

    def _timeout(self, request: SvcRequest) -> float:
        """推理超时：配置默认 900s，``engine_params.timeout_seconds`` 上限 1800s。"""
        engine_params = request.engine_params or {}
        override = engine_params.get("timeout_seconds")
        try:
            base = float(
                override
                if override is not None
                else (self._options().get("timeout_seconds") or _DEFAULT_TIMEOUT_SECONDS)
            )
        except (TypeError, ValueError):
            base = _DEFAULT_TIMEOUT_SECONDS
        return min(max(base, 1.0), _MAX_TIMEOUT_SECONDS)

    def _checkpoint_path(self, data: dict[str, Any]) -> Path:
        """清单首个权重路径（渲染 ``{checkpoint}``）。"""
        for item in data.get("weights") or []:
            if isinstance(item, dict) and str(item.get("path") or "").strip():
                return resolve_manifest_path(str(item["path"]))
        raise SvcError(
            "SVC_ENGINE_NOT_READY",
            "YingMusic-SVC 清单未声明权重路径（{checkpoint} 无法渲染）",
            details={"engine": self.id},
        )

    def _config_path(self) -> Path:
        """模型 YAML 配置路径（渲染 ``{config}``；上游约定 ``configs/YingMusic-SVC.yml``）。"""
        return self._engine_dir() / "configs" / "YingMusic-SVC.yml"

    def _cuda_index(self) -> str:
        """``--cuda`` 取值：从 ``svc.engines.yingmusic.device`` 提取 GPU 序号。"""
        device = str(self._options().get("device") or "auto").strip().lower()
        match = re.search(r"(?:cuda[:_]?)?(\d+)", device)
        return match.group(1) if match else "0"

    def _is_cpu_device(self) -> bool:
        """配置显式要求 CPU（该引擎无 CPU 分支，probe 必须提前拒绝）。"""
        return str(self._options().get("device") or "").strip().lower() == "cpu"

    def _fp16_flag(self) -> str:
        """``--fp16`` 取值：CUDA 引擎固定 true（``device=cpu`` 由 probe 直接判不可用）。"""
        return "false" if self._is_cpu_device() else "true"

    def _engine_placeholders(
        self, data: dict[str, Any], template: list[str]
    ) -> dict[str, Any]:
        """按模板实际引用的引擎级占位符取值（未引用则不解析，避免多余失败）。"""
        names = set(_iter_placeholders(template))
        values: dict[str, Any] = {}
        if "checkpoint" in names:
            values["checkpoint"] = str(self._checkpoint_path(data))
        if "config" in names:
            values["config"] = str(self._config_path())
        if "cuda" in names:
            values["cuda"] = self._cuda_index()
        if "fp16" in names:
            values["fp16"] = self._fp16_flag()
        return values

    def _subprocess_env(self) -> dict[str, str]:
        """辅助模型齐备时强制离线，避免推理阶段联网校验挂起（同 seedvc 口径）。

        判据为四类辅助模型缓存全部存在；任一缺失则不加离线，让上游按「缺模型」
        报错而不是被离线伪装成不可解释的本地缓存错误。
        """
        env = dict(os.environ)
        checkpoints = self._engine_dir() / "checkpoints"
        cached = (
            checkpoints / "models--lj1995--VoiceConversionWebUI",
            checkpoints / "models--funasr--campplus",
            checkpoints / "hf_cache" / "models--nvidia--bigvgan_v2_44khz_128band_512x",
            checkpoints / "hf_cache" / "models--openai--whisper-small",
        )
        if all(path.is_dir() for path in cached):
            env["HF_HUB_OFFLINE"] = "1"
            env["TRANSFORMERS_OFFLINE"] = "1"
            env["HF_HUB_DISABLE_XET"] = "1"
        return env

    async def infer(self, request: SvcRequest) -> SvcResult:
        """执行推理；超时映射 504，其余失败映射 502。"""
        readiness = await self.probe()
        if not readiness.ready:
            raise SvcError(
                "SVC_ENGINE_NOT_READY",
                "YingMusic-SVC 引擎未就绪: " + "; ".join(readiness.reasons),
                details={"engine": self.id, "reasons": readiness.reasons},
            )

        data, reasons = self._read_manifest()
        if not isinstance(data, dict) or reasons:
            raise SvcError(
                "SVC_ENGINE_NOT_READY",
                "YingMusic-SVC 引擎未就绪: " + "; ".join(reasons or ["引擎清单不可用"]),
                details={"engine": self.id, "reasons": reasons},
            )

        audio = self._validate_audio(request.audio_path)
        reference = self._resolve_reference(request)

        entry = resolve_manifest_path(str((data.get("runtime") or {}).get("entry") or ""))
        python_path = self._resolve_python(data)
        if python_path is None:
            raise SvcError(
                "SVC_ENGINE_NOT_READY",
                "YingMusic-SVC venv python 不可执行",
                details={"engine": self.id},
            )

        template = [str(item) for item in ((data.get("cli") or {}).get("args_template") or [])]
        if request.transpose and not any("{transpose}" in str(item) for item in template):
            logger.warning(
                "YingMusic-SVC CLI 无变调参数，已忽略 transpose=%s", request.transpose
            )
        output_dir = self._output_dir()
        output_dir.mkdir(parents=True, exist_ok=True)
        output_path = output_dir / f"yingmusic_{uuid.uuid4().hex[:8]}.wav"

        context: dict[str, Any] = {
            "audio": str(audio),
            "reference": str(reference),
            "output": str(output_path),
            "transpose": request.transpose,
            "engine_params": dict(request.engine_params or {}),
        }
        context.update(self._engine_placeholders(data, template))
        rendered = _render_template(template, context, engine_id=self.id)
        args = [str(python_path), str(entry), *rendered]
        timeout = self._timeout(request)
        writes_output = any("{output}" in str(item) for item in template)
        collect_dir = self._collect_dir(entry)

        logger.info(
            "YingMusic-SVC inference: audio=%s reference=%s transpose=%s timeout=%ss",
            audio,
            reference,
            request.transpose,
            timeout,
        )
        if writes_output:
            # 有 {output} 占位符：产物路径由 CLI 直接写入，无需收集/加锁
            await self._run_inference(
                args, cwd=entry.parent, timeout=timeout, output_path=output_path
            )
        else:
            # 无 {output}：CLI 固定写同一 outputs/，必须串行化 + 基线快照
            async with _get_collect_lock():
                baseline = _snapshot_collect_dir(collect_dir)
                await self._run_inference(
                    args, cwd=entry.parent, timeout=timeout, output_path=output_path
                )
                collected = _claim_new_audio(collect_dir, baseline)
                if collected is None:
                    _cleanup(output_path)
                    raise SvcError(
                        "SVC_INFER_FAILED",
                        f"推理完成但未在 {collect_dir} 找到新音频产物",
                        details={"engine": self.id, "collect_dir": str(collect_dir)},
                    )
                try:
                    _move_or_convert(collected, output_path)
                except OSError as exc:
                    _cleanup(output_path)
                    logger.error("YingMusic-SVC 产物归一失败: %s", exc)
                    raise SvcError(
                        "SVC_INFER_FAILED",
                        f"推理产物归一失败: {exc}",
                        details={"engine": self.id, "collected": str(collected)},
                    ) from exc

        if not output_path.is_file():
            _cleanup(output_path)
            raise SvcError(
                "SVC_INFER_FAILED",
                f"推理完成但未找到产物: {output_path}",
                details={"engine": self.id},
            )

        return SvcResult(
            status="success",
            output_filename=output_path.name,
            audio_url=f"/api/audio-files/svc-results/{output_path.name}",
            engine=self.id,
        )

    async def _run_inference(
        self,
        args: list[str],
        *,
        cwd: Path,
        timeout: float,
        output_path: Path,
    ) -> None:
        """启动推理子进程；超时映射 504、其余失败映射 502（含半成品清理）。"""
        try:
            await _run_subprocess(
                args, cwd=cwd, timeout=timeout, env=self._subprocess_env()
            )
        except asyncio.TimeoutError as exc:
            _cleanup(output_path)
            raise SvcError(
                "SVC_INFER_TIMEOUT",
                f"YingMusic-SVC 推理超时（{timeout:g}s）",
                details={"engine": self.id},
            ) from exc
        except SvcError:
            _cleanup(output_path)
            raise
        except Exception as exc:  # noqa: BLE001 - 统一映射为领域错误
            _cleanup(output_path)
            logger.error("YingMusic-SVC inference failed: %s", exc)
            raise SvcError(
                "SVC_INFER_FAILED",
                f"YingMusic-SVC 推理失败: {exc}",
                details={"engine": self.id},
            ) from exc

    def _collect_dir(self, entry: Path) -> Path:
        """固定输出目录：``<entry 同级>/outputs``。

        真实 CLI 无 ``--output``，产物固定写入 ``./outputs``；适配器以
        ``cwd=entry.parent`` 启动子进程，故收集目录与 CLI 的 CWD 一致。
        manifest 契约（1.0）的 ``runtime`` 只有 ``venv``/``entry``，不承载该字段。
        """
        return entry.parent / "outputs"


def create_engine(settings: Any | None = None) -> YingMusicEngine:
    """工厂函数（registry 统一入口；注册表以无参方式调用）。"""
    return YingMusicEngine(settings)
