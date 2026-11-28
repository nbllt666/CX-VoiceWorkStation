"""Seed-VC 零样本引擎适配器：薄封装 ``engines/seed-vc/inference.py``。

就绪口径（spec §3.2 / R2）：
- ``engines/seed-vc/engine.json`` 存在且结构合法；
- 清单声明的 venv 解释器可执行；
- 至少一份 checkpoint 权重文件存在。

推理口径：
- 输入音频白名单：``data/input``、``data/music/songs``、``data/voice_refs``；
- 参考音色：``voice_ref_id`` 优先，其次 ``reference_audio_path``；两者皆缺 → 400；
- 参数走 manifest 的 ``runtime.entry``，``engine_params`` 可覆盖
  ``diffusion_steps`` / ``f0_condition`` / ``fp16`` / ``timeout_seconds``。
"""
from __future__ import annotations

import asyncio
import logging
import os
import shutil
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable

from workstation.services.security_utils import _WS_ROOT
from workstation.services.sovits_svc_infer import _communicate_with_timeout
from workstation.services.svc.base import (
    ENGINE_KINDS,
    SvcError,
    SvcReadiness,
    SvcRequest,
    SvcResult,
)
from workstation.services.svc.manifest import (
    engine_root_dir,
    engine_settings,
    manifest_reasons,
    read_manifest,
    resolve_manifest_path,
    resolve_project_path,
)

logger = logging.getLogger(__name__)

_SDK_VERSION = "1.0"
_INSTALL_HINT = "python tools/install_svc_engine.py --engine seedvc"
_DEFAULT_DIFFUSION_STEPS = 25
_DEFAULT_F0_CONDITION = True
_MAX_TIMEOUT_SECONDS = 1800.0
_OUTPUT_PREFIX = "seedvc"
_REF_AUDIO_FILENAME = "ref.wav"

# 子进程工厂签名：与 asyncio.create_subprocess_exec 对齐，测试可注入替身。
ProcessRunner = Callable[..., Awaitable[Any]]


async def _spawn_process(*args: Any, **kwargs: Any) -> Any:
    """默认子进程工厂（独立函数便于测试 monkeypatch）。"""
    return await asyncio.create_subprocess_exec(*args, **kwargs)


def _settings_or_default(settings: Any | None) -> Any:
    """延迟读取配置，避免测试注入时触发单例。"""
    if settings is not None:
        return settings
    from workstation.config import get_settings

    return get_settings()


def _data_root(settings: Any) -> Path:
    """返回数据根（``svc.data_root``，缺省项目根 ``data/``）。"""
    svc = getattr(settings, "svc", None)
    value = getattr(svc, "data_root", "") if svc is not None else ""
    return resolve_project_path(value) if value else _WS_ROOT / "data"


def _reference_root(settings: Any) -> Path:
    """返回音色库根（``svc.reference_root``，缺省 ``data/voice_refs``）。"""
    svc = getattr(settings, "svc", None)
    value = getattr(svc, "reference_root", "") if svc is not None else ""
    return resolve_project_path(value) if value else _WS_ROOT / "data" / "voice_refs"


def _output_dir(settings: Any) -> Path:
    """返回推理产物目录（与 sovits 共用 ``sovits_svc.infer_output_dir``）。"""
    legacy = getattr(settings, "sovits_svc", None)
    value = getattr(legacy, "infer_output_dir", "") if legacy is not None else ""
    return resolve_project_path(value) if value else _WS_ROOT / "data" / "svc-results"


def _allowed_audio_roots(settings: Any) -> list[Path]:
    """返回输入音频白名单根（spec §9.2 冻结值）。"""
    data_root = _data_root(settings)
    return [
        (data_root / "input").resolve(),
        (data_root / "music" / "songs").resolve(),
        _reference_root(settings).resolve(),
    ]


def _weight_records(data: dict[str, Any] | None) -> list[dict[str, Any]]:
    """返回清单中的权重记录（过滤非对象项）。"""
    if not isinstance(data, dict):
        return []
    return [item for item in (data.get("weights") or []) if isinstance(item, dict)]


def _checkpoint_records(data: dict[str, Any] | None) -> list[dict[str, Any]]:
    """筛出 checkpoint 类权重；无显式标识时回退全部权重。"""
    records = _weight_records(data)
    if not records:
        return []
    marked = [
        item
        for item in records
        if "checkpoint" in str(item.get("id") or "").lower()
        or Path(str(item.get("path") or "")).suffix.lower() in (".pth", ".pt", ".ckpt", ".safetensors")
    ]
    return marked or records


def _looks_like_path(value: str) -> bool:
    """判断配置值是否为路径（裸命令名如 ``python`` 走 PATH 查找）。"""
    return bool(value) and (
        Path(value).is_absolute() or "\\" in value or "/" in value
    )


def _venv_python(settings: Any, data: dict[str, Any] | None) -> Path | None:
    """解析 venv 解释器路径；优先 ``svc.engines.seedvc.venv_python``。"""
    options = engine_settings("seedvc", settings)
    configured = (options.get("venv_python") or "").strip()
    if configured:
        if _looks_like_path(configured):
            return resolve_project_path(configured)
        return Path(configured)

    runtime = (data or {}).get("runtime") or {}
    venv = runtime.get("venv") if isinstance(runtime, dict) else None
    if not isinstance(venv, str) or not venv.strip():
        return None
    venv_dir = resolve_manifest_path(venv)
    if os.name == "nt":
        return venv_dir / "Scripts" / "python.exe"
    return venv_dir / "bin" / "python"


def _python_is_executable(path: Path | None) -> bool:
    """判断解释器是否存在且可执行（裸命令名走 PATH 查找）。"""
    if path is None:
        return False
    text = str(path)
    if not _looks_like_path(text):
        return shutil.which(text) is not None
    if not path.is_file():
        return False
    return os.access(path, os.X_OK)


def _entry_path(data: dict[str, Any] | None) -> Path | None:
    """解析推理入口文件路径。"""
    runtime = (data or {}).get("runtime") or {}
    entry = runtime.get("entry") if isinstance(runtime, dict) else None
    if not isinstance(entry, str) or not entry.strip():
        return None
    return resolve_manifest_path(entry)


def _checkpoint_path(data: dict[str, Any] | None) -> Path | None:
    """解析用于 ``--checkpoint`` 的权重文件路径。"""
    records = _checkpoint_records(data)
    if not records:
        return None
    value = records[0].get("path")
    if not isinstance(value, str) or not value.strip():
        return None
    return resolve_manifest_path(value)


def _gpu_available(device: str) -> bool:
    """粗略判断 GPU 可用性（显式 device 优先，其次 CUDA 环境变量/nvidia-smi）。"""
    normalized = (device or "auto").strip().lower()
    if normalized == "cuda":
        return True
    if normalized == "cpu":
        return False
    visible = os.environ.get("CUDA_VISIBLE_DEVICES", "").strip()
    if visible and visible != "-1":
        return True
    return shutil.which("nvidia-smi") is not None


def _as_bool(value: Any, default: bool) -> bool:
    """把 engine_params 中的布尔值归一化。"""
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    if isinstance(value, (int, float)):
        return bool(value)
    return default


def _timeout_seconds(engine_params: dict[str, Any], options: dict[str, Any]) -> float:
    """解析超时：``engine_params`` 优先，缺省取清单参数，上限 1800s。"""
    raw = engine_params.get("timeout_seconds", options.get("timeout_seconds", 900.0))
    try:
        value = float(raw)
    except (TypeError, ValueError):
        value = 900.0
    return min(max(value, 1.0), _MAX_TIMEOUT_SECONDS)


class SeedVCEngine:
    """Seed-VC 零样本引擎适配器。"""

    id = "seedvc"
    display_name = "Seed-VC"
    kind = ENGINE_KINDS["seedvc"]

    def __init__(
        self,
        settings: Any | None = None,
        runner: ProcessRunner | None = None,
    ):
        self._settings = settings
        self._runner = runner or _spawn_process

    def _settings_or_default(self) -> Any:
        return _settings_or_default(self._settings)

    def _engine_root(self) -> Path:
        return engine_root_dir(self._settings_or_default())

    def _manifest(self) -> dict[str, Any] | None:
        return read_manifest(self.id, self._engine_root())

    async def probe(self) -> SvcReadiness:
        """就绪检测：清单 + venv 解释器 + checkpoint。"""
        settings = self._settings_or_default()
        data, reasons = manifest_reasons(self.id, self._engine_root())

        python_path = _venv_python(settings, data)
        if python_path is None:
            reasons.append("清单缺少 runtime.venv，无法定位 venv 解释器")
        elif not _python_is_executable(python_path):
            reasons.append(f"venv python 不可执行: {python_path}")

        checkpoints = _checkpoint_records(data)
        existing_checkpoints = []
        if data is not None:
            if not checkpoints:
                reasons.append("清单缺少 checkpoint 权重")
            for item in checkpoints:
                value = item.get("path")
                if isinstance(value, str) and value.strip():
                    path = resolve_manifest_path(value)
                    if path.is_file():
                        existing_checkpoints.append(path)

        ready = not reasons
        if not ready:
            reasons.append(f"安装命令: {_INSTALL_HINT}")

        return SvcReadiness(
            id=self.id,
            name=self.display_name,
            kind=self.kind,
            ready=ready,
            reasons=reasons,
            models_count=len(existing_checkpoints),
            install_hint="" if ready else _INSTALL_HINT,
            sdk_version=_SDK_VERSION,
        )

    async def list_models(self) -> list[dict[str, Any]]:
        """返回 checkpoint 权重与可用音色卡（供前端/工具面展示）。"""
        settings = self._settings_or_default()
        data = self._manifest()
        models: list[dict[str, Any]] = []

        for item in _weight_records(data):
            value = item.get("path")
            if not isinstance(value, str) or not value.strip():
                continue
            path = resolve_manifest_path(value)
            models.append(
                {
                    "id": str(item.get("id") or path.stem),
                    "name": path.name,
                    "type": "checkpoint",
                    "path": str(path),
                    "revision": str(item.get("revision") or ""),
                    "exists": path.is_file(),
                }
            )

        reference_root = _reference_root(settings)
        if reference_root.is_dir():
            for directory in sorted(reference_root.iterdir(), key=lambda p: p.name):
                ref = directory / _REF_AUDIO_FILENAME
                if directory.is_dir() and ref.is_file():
                    models.append(
                        {
                            "id": directory.name,
                            "name": directory.name,
                            "type": "voice_ref",
                            "path": str(ref),
                        }
                    )
        return models

    def _validate_audio_path(self, settings: Any, audio_path: str) -> Path:
        """校验输入音频落在白名单根内。"""
        if not audio_path or not str(audio_path).strip():
            raise SvcError(
                "SVC_INFER_FAILED",
                "Seed-VC 推理缺少 audio_path",
                status_code=400,
                details={"engine": self.id},
            )
        try:
            resolved = resolve_project_path(audio_path).resolve()
        except (OSError, RuntimeError) as exc:
            raise SvcError(
                "SVC_INFER_FAILED",
                f"无效的 audio_path: {audio_path}: {exc}",
                status_code=400,
                details={"engine": self.id},
            ) from exc

        roots = _allowed_audio_roots(settings)
        if not any(resolved.is_relative_to(root) for root in roots):
            raise SvcError(
                "SVC_INFER_FAILED",
                f"audio_path 不在允许的输入目录内: {resolved}",
                status_code=400,
                details={"engine": self.id, "allowed_roots": [str(root) for root in roots]},
            )
        if not resolved.is_file():
            raise SvcError(
                "SVC_INFER_FAILED",
                f"音频文件不存在: {resolved}",
                status_code=400,
                details={"engine": self.id},
            )
        return resolved

    def _resolve_voice_ref(self, settings: Any, request: SvcRequest) -> Path:
        """解析参考音色：音色卡优先，其次参考音频路径。"""
        if request.voice_ref_id:
            ref_root = _reference_root(settings).resolve()
            candidate = (ref_root / request.voice_ref_id / _REF_AUDIO_FILENAME)
            try:
                resolved = candidate.resolve()
            except (OSError, RuntimeError) as exc:
                raise SvcError(
                    "VOICE_REF_INVALID",
                    f"音色卡路径无效: {request.voice_ref_id}: {exc}",
                    details={"engine": self.id, "voice_ref_id": request.voice_ref_id},
                ) from exc
            if not resolved.is_relative_to(ref_root) or not resolved.is_file():
                raise SvcError(
                    "VOICE_REF_INVALID",
                    f"音色卡不存在或缺少 ref.wav: {request.voice_ref_id}",
                    details={"engine": self.id, "voice_ref_id": request.voice_ref_id},
                )
            return resolved

        if request.reference_audio_path:
            ref_root = _reference_root(settings).resolve()
            try:
                resolved = resolve_project_path(request.reference_audio_path).resolve()
            except (OSError, RuntimeError) as exc:
                raise SvcError(
                    "VOICE_REF_INVALID",
                    f"参考音频路径无效: {request.reference_audio_path}: {exc}",
                    details={"engine": self.id},
                ) from exc
            if not resolved.is_relative_to(ref_root) or not resolved.is_file():
                raise SvcError(
                    "VOICE_REF_INVALID",
                    f"参考音频必须位于 {ref_root} 内且文件存在: {resolved}",
                    details={"engine": self.id, "reference_audio_path": str(resolved)},
                )
            return resolved

        raise SvcError(
            "VOICE_REF_INVALID",
            "Seed-VC 零样本推理必须提供 voice_ref_id 或 reference_audio_path",
            details={"engine": self.id},
        )

    def _build_command(
        self,
        *,
        python_path: Path,
        entry: Path,
        checkpoint: Path,
        source: Path,
        target: Path,
        output: Path,
        transpose: int,
        engine_params: dict[str, Any],
        device: str,
    ) -> list[str]:
        """构建 Seed-VC CLI 参数（顺序与 spec §3.2 冻结值一致）。"""
        try:
            diffusion_steps = int(
                engine_params.get("diffusion_steps", _DEFAULT_DIFFUSION_STEPS)
            )
        except (TypeError, ValueError):
            diffusion_steps = _DEFAULT_DIFFUSION_STEPS
        if diffusion_steps <= 0:
            diffusion_steps = _DEFAULT_DIFFUSION_STEPS

        f0_condition = _as_bool(
            engine_params.get("f0_condition", _DEFAULT_F0_CONDITION),
            _DEFAULT_F0_CONDITION,
        )
        fp16 = (
            _as_bool(engine_params["fp16"], _gpu_available(device))
            if "fp16" in engine_params
            else _gpu_available(device)
        )

        args = [
            str(python_path),
            str(entry),
            "--source",
            str(source),
            "--target",
            str(target),
            "--output",
            str(output),
            "--diffusion-steps",
            str(diffusion_steps),
            "--f0-condition",
            "True" if f0_condition else "False",
            "--semi-tone-shift",
            str(int(transpose)),
            "--checkpoint",
            str(checkpoint),
        ]
        # 显式传 checkpoint 时，inference.py 不再从 HF 拉配置，必须同时传 --config
        config_path = checkpoint.parent / "config_dit_mel_seed_uvit_whisper_base_f0_44k.yml"
        if config_path.is_file():
            args.extend(["--config", str(config_path)])
        if fp16:
            args.append("--fp16")
        return args

    def _subprocess_env(self, checkpoint: Path) -> dict[str, str]:
        """辅助模型已缓存到引擎目录时强制离线，避免推理阶段联网校验挂起。"""
        env = dict(os.environ)
        if (checkpoint.parent / "config_dit_mel_seed_uvit_whisper_base_f0_44k.yml").is_file():
            env.setdefault("HF_HUB_OFFLINE", "1")
            env.setdefault("TRANSFORMERS_OFFLINE", "1")
            env.setdefault("HF_HUB_DISABLE_XET", "1")
        return env

    def _write_log(
        self,
        settings: Any,
        output: Path,
        *,
        command: list[str],
        returncode: int | None,
        stdout: bytes = b"",
        stderr: bytes = b"",
        note: str = "",
    ) -> Path | None:
        """把命令与子进程输出落到 ``<data_root>/logs/svc/<stem>.log``（best-effort）。"""
        try:
            log_dir = _data_root(settings) / "logs" / "svc"
            log_dir.mkdir(parents=True, exist_ok=True)
            log_path = log_dir / f"{output.stem}.log"
            lines = [
                "command: " + subprocess.list2cmdline(command),
                f"returncode: {returncode}",
            ]
            if note:
                lines.append(f"note: {note}")
            if stdout:
                lines.append("stdout:\n" + stdout.decode("utf-8", errors="replace"))
            if stderr:
                lines.append("stderr:\n" + stderr.decode("utf-8", errors="replace"))
            log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            return log_path
        except OSError as exc:  # 日志失败不得影响推理结果
            logger.error("Seed-VC 日志写入失败: %s", exc)
            return None

    @staticmethod
    def _cleanup(path: Path) -> None:
        """删除失败残留产物（best-effort）。"""
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass

    async def infer(self, request: SvcRequest) -> SvcResult:
        """执行 Seed-VC 推理；超时 504，失败 502，参数问题 400。"""
        readiness = await self.probe()
        if not readiness.ready:
            raise SvcError(
                "SVC_ENGINE_NOT_READY",
                "Seed-VC 引擎未就绪: " + "; ".join(readiness.reasons),
                details={"engine": self.id, "reasons": readiness.reasons},
            )

        settings = self._settings_or_default()
        data = self._manifest()
        python_path = _venv_python(settings, data)
        entry = _entry_path(data)
        checkpoint = _checkpoint_path(data)
        if python_path is None or entry is None or checkpoint is None:
            raise SvcError(
                "SVC_ENGINE_NOT_READY",
                "Seed-VC 清单缺少 runtime/checkpoint 信息",
                details={"engine": self.id},
            )

        source = self._validate_audio_path(settings, request.audio_path)
        target = self._resolve_voice_ref(settings, request)

        output_dir = _output_dir(settings)
        output_dir.mkdir(parents=True, exist_ok=True)
        output = output_dir / f"{_OUTPUT_PREFIX}_{uuid.uuid4().hex[:8]}.wav"
        # 上游 inference.py 的 --output 是目录（内部按 vc_*.wav 命名），这里用临时目录承接后归一为单文件
        work_dir = output_dir / f".{output.stem}.seedvc"
        shutil.rmtree(work_dir, ignore_errors=True)
        work_dir.mkdir(parents=True, exist_ok=True)

        engine_params = request.engine_params or {}
        options = engine_settings(self.id, settings)
        device = str(options.get("device") or "auto")
        timeout = _timeout_seconds(engine_params, options)

        command = self._build_command(
            python_path=python_path,
            entry=entry,
            checkpoint=checkpoint,
            source=source,
            target=target,
            output=work_dir,
            transpose=request.transpose,
            engine_params=engine_params,
            device=device,
        )

        logger.info(
            "Seed-VC inference: audio=%s, target=%s, transpose=%s, timeout=%.0fs",
            source,
            target,
            request.transpose,
            timeout,
        )

        try:
            process = await self._runner(
                *command,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=str(entry.parent),
                env=self._subprocess_env(checkpoint),
                creationflags=(
                    subprocess.CREATE_NEW_PROCESS_GROUP if sys.platform == "win32" else 0
                ),
            )
            stdout, stderr = await _communicate_with_timeout(process, timeout)
        except asyncio.TimeoutError as exc:
            self._cleanup(output)
            shutil.rmtree(work_dir, ignore_errors=True)
            log_path = self._write_log(
                settings,
                output,
                command=command,
                returncode=None,
                note=f"timeout after {timeout:.0f}s",
            )
            raise SvcError(
                "SVC_INFER_TIMEOUT",
                f"Seed-VC 推理超时（{timeout:.0f}s）",
                details={
                    "engine": self.id,
                    "timeout_seconds": timeout,
                    "log": str(log_path) if log_path else "",
                },
            ) from exc
        except SvcError:
            raise
        except Exception as exc:  # noqa: BLE001 - 统一映射为领域错误
            self._cleanup(output)
            shutil.rmtree(work_dir, ignore_errors=True)
            logger.error("Seed-VC inference failed: %s", exc)
            raise SvcError(
                "SVC_INFER_FAILED",
                f"Seed-VC 推理失败: {exc}",
                details={"engine": self.id},
            ) from exc

        log_path = self._write_log(
            settings,
            output,
            command=command,
            returncode=process.returncode,
            stdout=stdout,
            stderr=stderr,
        )
        log_ref = str(log_path) if log_path else ""

        if process.returncode != 0:
            self._cleanup(output)
            shutil.rmtree(work_dir, ignore_errors=True)
            error_text = (stderr or b"").decode("utf-8", errors="replace").strip()
            if not error_text:
                error_text = (stdout or b"").decode("utf-8", errors="replace").strip()
            tail = error_text[-500:]
            raise SvcError(
                "SVC_INFER_FAILED",
                f"Seed-VC 推理失败（退出码 {process.returncode}）: {tail}",
                details={"engine": self.id, "returncode": process.returncode, "log": log_ref},
            )

        # 从临时输出目录取最新 wav 归一为约定的单文件
        generated = sorted(
            work_dir.glob("*.wav"),
            key=lambda item: item.stat().st_mtime,
            reverse=True,
        )
        if generated:
            try:
                shutil.move(str(generated[0]), output)
            except OSError:
                pass
        shutil.rmtree(work_dir, ignore_errors=True)

        if not output.is_file():
            self._cleanup(output)
            raise SvcError(
                "SVC_INFER_FAILED",
                f"Seed-VC 推理完成但未生成产物: {output}",
                details={"engine": self.id, "log": log_ref},
            )

        return SvcResult(
            status="success",
            output_filename=output.name,
            audio_url=f"/api/audio-files/svc-results/{output.name}",
            engine=self.id,
        )


def create_engine(
    settings: Any | None = None,
    runner: ProcessRunner | None = None,
) -> SeedVCEngine:
    """工厂函数（registry 统一入口）。"""
    return SeedVCEngine(settings, runner)
