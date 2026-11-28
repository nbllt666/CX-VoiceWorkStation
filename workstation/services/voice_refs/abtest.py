"""音色卡 A/B 试听（Task 4）。

同一输入音频 + 同一音色卡，分别交给两个**已就绪**的 SVC 引擎推理，
产物落盘 ``data/voice_refs/ab/<job>/{A,B}.wav``，并把人工评分回写音色卡。

约束：
- 只经 ``services/svc/registry`` 调用引擎，不直接 import 适配器；
- 两个引擎必须不同、属于 ``ENGINE_IDS`` 且 ``ready=true``；未就绪返回可读 503
  （T2/T3 适配器未落地时即走此分支）；
- 输入音频限定在受控目录（data/input、data/voice_refs、data/music/songs）内。
"""
from __future__ import annotations

import logging
import shutil
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

from workstation.config import get_settings
from workstation.services.svc import registry
from workstation.services.svc.base import ENGINE_IDS, SvcError, SvcRequest
from workstation.services.voice_refs import store

logger = logging.getLogger(__name__)


class AbTestError(Exception):
    """A/B 领域错误：status_code 供 API 层直接映射。"""

    def __init__(self, message: str, *, status_code: int = 400, details: Optional[dict] = None):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.details = dict(details or {})


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _allowed_input_roots() -> list[Path]:
    settings = get_settings()
    return [
        Path(settings.audio_upload.input_dir).resolve(),
        Path(settings.voice_library.data_dir).resolve(),
        Path(settings.music.songs_dir).resolve(),
    ]


def _allowed_root_for(path: Path) -> Path | None:
    """返回覆盖 ``path`` 的受控输入根（按白名单顺序首个命中）；无命中返回 None。

    sovits 适配器把 ``SvcRequest.allowed_audio_root`` 透传给 ``SoVITSSVCInferer``，
    其默认白名单只有 ``data/input``；A/B 的输入可能位于 ``data/voice_refs`` 或
    ``data/music/songs``，故必须显式注入命中的根，否则必然被拒（502）。
    这里只放宽到该音频实际所属的根，不放大到 ``data/`` 公共祖先。
    """
    for root in _allowed_input_roots():
        if path.is_relative_to(root):
            return root
    return None


def _validate_input_audio(audio_path: str | Path) -> Path:
    """输入音频必须存在且位于受控目录内（防任意路径读取）。"""
    try:
        resolved = Path(audio_path).resolve()
    except (OSError, ValueError) as exc:
        raise AbTestError(f"输入音频路径不可解析: {exc}") from exc
    if not resolved.is_file():
        raise AbTestError(f"输入音频不存在: {audio_path}", status_code=404)
    if not any(resolved.is_relative_to(root) for root in _allowed_input_roots()):
        raise AbTestError(
            "输入音频必须位于受控目录（data/input、data/voice_refs、data/music/songs）内"
        )
    return resolved


def _clean_ratings(ratings: Any) -> dict[str, int]:
    """A/B 评分清洗：{"A": 0–5, "B": 0–5}，至少一项。"""
    if not isinstance(ratings, dict):
        raise AbTestError("ratings 必须是 {A,B} 评分对象")
    cleaned: dict[str, int] = {}
    for label in ("A", "B"):
        if label not in ratings:
            continue
        try:
            value = int(ratings[label])
        except (TypeError, ValueError) as exc:
            raise AbTestError(f"评分 {label} 必须是 0–5 的整数") from exc
        if value < 0 or value > 5:
            raise AbTestError(f"评分 {label} 必须是 0–5 的整数")
        cleaned[label] = value
    if not cleaned:
        raise AbTestError("ratings 至少包含 A 或 B 评分")
    return cleaned


def _locate_output(result: Any) -> Path:
    """定位引擎推理产物（优先 SvcResult 自带路径，其次按已知输出目录查找）。"""
    direct = getattr(result, "output_path", None) or getattr(result, "path", None)
    if direct:
        candidate = Path(str(direct))
        if candidate.is_file():
            return candidate
    filename = str(getattr(result, "output_filename", "") or "")
    if not filename:
        raise AbTestError("引擎未返回产物文件名", status_code=502)
    settings = get_settings()
    candidates = [
        Path(settings.sovits_svc.infer_output_dir) / filename,
        Path(settings.svc.data_root) / "svc-results" / filename,
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise AbTestError(
        f"引擎推理产物未找到: {filename}（请检查引擎输出目录配置）",
        status_code=502,
    )


def _apply_ratings(voice_ref_id: str, ratings: dict[str, int]) -> None:
    """人工评分回写音色卡：取 A/B 均值（四舍五入）写入 rating。"""
    if not ratings:
        return
    values = list(ratings.values())
    average = int(sum(values) / len(values) + 0.5)
    store.update_card(voice_ref_id, rating=max(0, min(5, average)))
    logger.info("A/B 评分已回写: %s ratings=%s → rating=%d", voice_ref_id, ratings, average)


async def _check_engines(engine_a: str, engine_b: str) -> None:
    """校验两个引擎不同、已登记且均已就绪；未就绪聚合可读原因。"""
    if engine_a == engine_b:
        raise AbTestError("A/B 需要两个不同的引擎")
    for engine_id in (engine_a, engine_b):
        if engine_id not in ENGINE_IDS:
            raise AbTestError(
                f"未知 SVC 引擎: {engine_id}；可用引擎: {', '.join(ENGINE_IDS)}"
            )

    problems: list[str] = []
    for engine_id in (engine_a, engine_b):
        try:
            readiness = await registry.get_readiness(engine_id)
        except SvcError as exc:
            raise AbTestError(exc.message, status_code=exc.status_code) from exc
        if not readiness.ready:
            reason = "；".join(readiness.reasons) or "未就绪"
            problems.append(f"{readiness.name}({engine_id}): {reason}")
    if problems:
        raise AbTestError(
            "A/B 需要两个已就绪引擎；当前未就绪：" + " | ".join(problems),
            status_code=503,
            details={"not_ready": problems},
        )


async def run_ab(
    audio_path: str | Path,
    voice_ref_id: str,
    engine_a: str,
    engine_b: str,
    *,
    ratings: Optional[dict[str, int]] = None,
) -> dict:
    """执行 A/B：两引擎各自推理一次，产物落盘，可选评分回写。

    Args:
        audio_path: 待转换的输入音频（受控目录内）
        voice_ref_id: 音色卡 id（两路共用参考音频）
        engine_a / engine_b: 两个不同的已就绪引擎 id
        ratings: 可选人工评分 ``{"A": 0–5, "B": 0–5}``，回写音色卡 rating

    Returns:
        A/B 任务记录（含 id/engines/files/ratings/status）。

    Raises:
        AbTestError: 参数非法（400）、引擎未就绪（503）、推理失败（502）。
        store.VoiceRefError: 音色卡不存在/非法。
    """
    audio = _validate_input_audio(audio_path)
    reference = store.resolve_path(voice_ref_id)
    await _check_engines(engine_a, engine_b)
    cleaned_ratings = _clean_ratings(ratings) if ratings is not None else None
    # 输入音频实际所属的受控根：注入 sovits 的输入白名单（参考音频不经该字段校验）
    allowed_root = _allowed_root_for(audio)

    job_id = uuid.uuid4().hex[:12]
    job_dir = store.ab_dir() / job_id
    job_dir.mkdir(parents=False, exist_ok=False)
    files: dict[str, str] = {}
    try:
        for label, engine_id in (("A", engine_a), ("B", engine_b)):
            engine = registry.resolve_engine(engine_id)
            request = SvcRequest(
                engine=engine_id,
                audio_path=str(audio),
                reference_audio_path=str(reference),
                voice_ref_id=voice_ref_id,
                transpose=0,
                allowed_audio_root=str(allowed_root) if allowed_root is not None else None,
            )
            try:
                result = await engine.infer(request)
            except SvcError as exc:
                raise AbTestError(
                    f"{engine_id} 推理失败: {exc.message}",
                    status_code=exc.status_code,
                    details=exc.details,
                ) from exc
            except Exception as exc:  # noqa: BLE001 - 统一为可读 502
                raise AbTestError(
                    f"{engine_id} 推理失败: {exc}", status_code=502
                ) from exc
            produced = _locate_output(result)
            destination = job_dir / f"{label}.wav"
            shutil.copy2(produced, destination)
            files[label] = str(destination)
    except Exception:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise

    job = {
        "id": job_id,
        "status": "completed",
        "voice_ref_id": voice_ref_id,
        "audio_path": str(audio),
        "reference_audio_path": str(reference),
        "engines": {"A": engine_a, "B": engine_b},
        "files": files,
        "ratings": cleaned_ratings,
        "created_at": _now_iso(),
    }
    store.write_json_atomic(job_dir / "job.json", job)
    if cleaned_ratings:
        _apply_ratings(voice_ref_id, cleaned_ratings)
    logger.info(
        "A/B 完成: job=%s ref=%s engines=%s/%s", job_id, voice_ref_id, engine_a, engine_b
    )
    return job


__all__ = ["AbTestError", "run_ab"]
