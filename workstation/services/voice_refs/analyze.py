"""音色卡参考音频归一化与分析（Task 4）。

职责边界：
- 归一化：任意可解码音频 → 16-bit PCM mono 44.1k WAV（8–60s，越界拒绝）；
  优先 soundfile 解码 + librosa 重采样，解码失败回退 tools/ffmpeg。
- 画像：复用 ``services/vocal_analysis.analyze_pitch``（pyin F0 统计），
  额外给出时长、削波率、静音比与跨段 F0 稳定性；
- 试听：从归一化音频截取 3–5s 能量最高窗口写入 ``preview.wav``。

所有阈值来自 ``config.voice_library``（时长/采样率）与 ``cover_analysis``
（F0 置信度），本模块不硬编码业务配置。
"""
from __future__ import annotations

import logging
import os
import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Optional

import numpy as np
import soundfile as sf

from workstation.config import get_settings
from workstation.services.vocal_analysis import (
    VoiceAnalysisError,
    analyze_pitch,
    hz_to_midi,
)

logger = logging.getLogger(__name__)

# 归一化目标（契约 voice-ref.schema.json 1.0.0 固定值）
TARGET_SAMPLE_RATE = 44100
TARGET_CHANNELS = 1
TARGET_BIT_DEPTH = 16
TARGET_SUBTYPE = "PCM_16"

# 静音判定：20ms 帧 RMS 低于 -50 dBFS 视为静音帧
_SILENCE_FRAME_SECONDS = 0.02
_SILENCE_RMS_THRESHOLD = 10.0 ** (-50.0 / 20.0)
# 削波判定：|sample| >= 0.999（16-bit 满量程附近）
_CLIP_THRESHOLD = 0.999

# 跨段稳定性：3s 一段，最多 6 段（均匀取样）
_SEGMENT_SECONDS = 3.0
_MAX_SEGMENTS = 6

# 试听片段目标长度（契约要求 3–5s）
PREVIEW_SECONDS = 4.0


class AudioValidationError(ValueError):
    """参考音频不合法（不可解码、时长越界、无声等）→ API 层 400。"""


@dataclass
class AudioAnalysis:
    """归一化参考音频的分析结果（pitch 字段直接落 meta.json）。"""

    duration_seconds: float
    clip_ratio: float
    silence_ratio: float
    pitch: dict
    f0_segment_std: float

    def to_dict(self) -> dict:
        """转为普通 dict（quality/recommend 的纯函数入参）。"""
        return asdict(self)


def _duration_bounds(cfg: Any) -> tuple[float, float]:
    """从 voice_library 配置取时长上下限（缺省回退契约默认 8/60s）。"""
    minimum = float(getattr(cfg, "min_duration_seconds", 8.0) or 8.0)
    maximum = float(getattr(cfg, "max_duration_seconds", 60.0) or 60.0)
    return minimum, maximum


def _check_duration(duration: float, min_seconds: float, max_seconds: float) -> None:
    """时长越界 → AudioValidationError（可读中文原因）。"""
    if not np.isfinite(duration) or duration <= 0:
        raise AudioValidationError("参考音频为空或时长无效")
    if duration + 1e-6 < min_seconds:
        raise AudioValidationError(
            f"参考音频过短: {duration:.2f}s，要求 {min_seconds:g}–{max_seconds:g}s"
        )
    if duration > max_seconds + 1e-6:
        raise AudioValidationError(
            f"参考音频过长: {duration:.2f}s，要求 {min_seconds:g}–{max_seconds:g}s"
        )


def _decode_with_ffmpeg(source: Path, destination: Path, sample_rate: int) -> None:
    """ffmpeg 兜底解码并直接输出 16-bit mono WAV（不联网、不读外部资源）。"""
    settings = get_settings()
    ffmpeg = Path(settings.audio_edit.ffmpeg_path)
    if not ffmpeg.is_file():
        raise AudioValidationError(
            f"无法解码参考音频（soundfile 不支持且 ffmpeg 不可用: {ffmpeg}）"
        )
    command = [
        str(ffmpeg),
        "-hide_banner",
        "-nostdin",
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(source),
        "-ac",
        str(TARGET_CHANNELS),
        "-ar",
        str(int(sample_rate)),
        "-c:a",
        "pcm_s16le",
        str(destination),
    ]
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=float(getattr(settings.audio_edit, "mixdown_timeout_seconds", 600.0)),
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise AudioValidationError(f"参考音频解码超时: {source.name}") from exc
    if result.returncode != 0 or not destination.is_file():
        tail = (result.stderr or "").strip().splitlines()
        detail = " | ".join(tail[-2:]) if tail else f"exit={result.returncode}"
        raise AudioValidationError(f"参考音频解码失败: {detail}")


def normalize_reference(
    source: str | Path,
    destination: str | Path,
    *,
    min_duration_seconds: float = 8.0,
    max_duration_seconds: float = 60.0,
    sample_rate: int = TARGET_SAMPLE_RATE,
) -> float:
    """把任意音频归一化为 16-bit PCM mono WAV 并校验时长。

    Args:
        source: 原始音频路径（wav/mp3/flac/ogg/m4a 等）
        destination: 归一化输出路径（父目录必须存在）
        min_duration_seconds / max_duration_seconds: 允许时长区间
        sample_rate: 目标采样率（契约固定 44100）

    Returns:
        归一化后的时长（秒）

    Raises:
        AudioValidationError: 文件缺失 / 解码失败 / 空音频 / 时长越界。
    """
    src = Path(source)
    dest = Path(destination)
    if not src.is_file():
        raise AudioValidationError(f"参考音频不存在: {src}")
    dest.parent.mkdir(parents=True, exist_ok=True)

    try:
        data, sr = sf.read(str(src), dtype="float32", always_2d=True)
    except Exception as exc:  # noqa: BLE001 - 解码失败统一走 ffmpeg 兜底
        logger.info("soundfile 解码失败，回退 ffmpeg: %s (%s)", src, exc)
        temporary = dest.with_name(f".{dest.name}.ffmpeg.wav")
        try:
            _decode_with_ffmpeg(src, temporary, sample_rate)
            info = sf.info(str(temporary))
            duration = float(info.frames) / float(info.samplerate)
            _check_duration(duration, min_duration_seconds, max_duration_seconds)
            os.replace(temporary, dest)
            return duration
        finally:
            temporary.unlink(missing_ok=True)

    if data.size == 0:
        raise AudioValidationError("参考音频为空")

    # 先校验源时长（避免对越界音频做无谓重采样）
    _check_duration(
        float(data.shape[0]) / float(sr), min_duration_seconds, max_duration_seconds
    )

    mono = data.mean(axis=1) if data.ndim == 2 else data
    if int(sr) != int(sample_rate):
        import librosa  # 延迟导入：仅重采样路径拉起

        mono = librosa.resample(mono, orig_sr=int(sr), target_sr=int(sample_rate))
    duration = float(mono.shape[0]) / float(sample_rate)
    _check_duration(duration, min_duration_seconds, max_duration_seconds)

    np.clip(mono, -1.0, 1.0, out=mono)
    sf.write(str(dest), mono, int(sample_rate), subtype=TARGET_SUBTYPE, format="WAV")
    return duration


def _silence_ratio(y: np.ndarray, sample_rate: int) -> float:
    """静音帧占比：20ms 帧 RMS 低于 -50 dBFS 的比例。"""
    frame = max(1, int(_SILENCE_FRAME_SECONDS * sample_rate))
    frames = y.shape[0] // frame
    if frames == 0:
        return 1.0 if float(np.max(np.abs(y), initial=0.0)) < _SILENCE_RMS_THRESHOLD else 0.0
    trimmed = y[: frames * frame].reshape(frames, frame)
    rms = np.sqrt(np.mean(np.square(trimmed), axis=1))
    return float(np.count_nonzero(rms < _SILENCE_RMS_THRESHOLD)) / float(frames)


def _clip_ratio(y: np.ndarray) -> float:
    """削波样本占比（|sample| >= 0.999）。"""
    if y.size == 0:
        return 0.0
    return float(np.count_nonzero(np.abs(y) >= _CLIP_THRESHOLD)) / float(y.size)


def _segment_stability(
    y: np.ndarray,
    sample_rate: int,
    work_dir: Path,
    f0_confidence: float,
) -> float:
    """跨段 F0 中位数标准差（半音）：把音频切成 3s 片段逐段复用 analyze_pitch。

    片段过少（<2 段可分析）时返回 0.0（不误报不稳）。
    """
    total = y.shape[0] / float(sample_rate)
    if total < _SEGMENT_SECONDS * 2:
        return 0.0

    count = min(_MAX_SEGMENTS, int(total // _SEGMENT_SECONDS))
    starts = np.linspace(0.0, total - _SEGMENT_SECONDS, count)
    medians: list[float] = []
    for index, start in enumerate(starts):
        begin = int(start * sample_rate)
        segment = y[begin : begin + int(_SEGMENT_SECONDS * sample_rate)]
        if segment.size == 0:
            continue
        temporary = work_dir / f".f0seg_{index}.wav"
        try:
            sf.write(
                str(temporary), segment, sample_rate, subtype=TARGET_SUBTYPE, format="WAV"
            )
            medians.append(analyze_pitch(temporary, f0_confidence).f0_median_midi)
        except (VoiceAnalysisError, OSError) as exc:
            logger.debug("跳过不可分析片段 %d: %s", index, exc)
        finally:
            temporary.unlink(missing_ok=True)
    if len(medians) < 2:
        return 0.0
    return float(np.std(np.asarray(medians, dtype=float)))


def analyze_reference(
    path: str | Path,
    *,
    f0_confidence: float = 0.6,
) -> AudioAnalysis:
    """分析归一化参考音频（时长/削波/静音/音域/稳定性）。

    Raises:
        AudioValidationError: 文件不可读、空音频或无声帧过多（pyin 无法给出画像）。
    """
    audio_path = Path(path)
    try:
        y, sr = sf.read(str(audio_path), dtype="float32", always_2d=False)
    except Exception as exc:  # noqa: BLE001 - 统一转可读错误
        raise AudioValidationError(f"参考音频不可读: {exc}") from exc
    if y.size == 0:
        raise AudioValidationError("参考音频为空")
    if y.ndim == 2:
        y = y.mean(axis=1)

    try:
        profile = analyze_pitch(audio_path, f0_confidence)
    except VoiceAnalysisError as exc:
        raise AudioValidationError(f"音高分析失败（有声帧过少或音频不可分析）: {exc}") from exc

    pitch = {
        "median_hz": round(float(profile.f0_median_hz), 3),
        "p10_hz": round(midi_to_hz(profile.range_low_midi), 3),
        "p90_hz": round(midi_to_hz(profile.range_high_midi), 3),
        "voiced_ratio": round(float(profile.voiced_ratio), 4),
    }
    return AudioAnalysis(
        duration_seconds=round(float(y.shape[0]) / float(sr), 3),
        clip_ratio=round(_clip_ratio(y), 6),
        silence_ratio=round(_silence_ratio(y, int(sr)), 6),
        pitch=pitch,
        f0_segment_std=round(
            _segment_stability(y, int(sr), audio_path.parent, f0_confidence), 3
        ),
    )


def _best_window_start(y: np.ndarray, sample_rate: int, window_seconds: float) -> int:
    """能量最高窗口起点（0.25s 帧 RMS 滑动求和；无有效能量回退 0）。"""
    total = y.shape[0] / float(sample_rate)
    if total <= window_seconds:
        return 0
    frame = max(1, int(0.25 * sample_rate))
    frames = y[: (y.shape[0] // frame) * frame].reshape(-1, frame)
    if frames.shape[0] == 0:
        return 0
    rms = np.sqrt(np.mean(np.square(frames), axis=1))
    span = max(1, int(round(window_seconds / 0.25)))
    if rms.shape[0] <= span:
        return 0
    cumulative = np.concatenate(([0.0], np.cumsum(rms)))
    scores = cumulative[span:] - cumulative[:-span]
    best = int(np.argmax(scores))
    return min(int(best * frame), max(0, y.shape[0] - int(window_seconds * sample_rate)))


def write_preview(
    reference_path: str | Path,
    destination: str | Path,
    *,
    seconds: float = PREVIEW_SECONDS,
) -> float:
    """截取 3–5s 能量最高片段作为试听（输出 16-bit PCM WAV）。

    Returns:
        片段实际时长（秒）。
    """
    y, sr = sf.read(str(reference_path), dtype="float32", always_2d=False)
    if y.size == 0:
        raise AudioValidationError("参考音频为空，无法生成试听片段")
    if y.ndim == 2:
        y = y.mean(axis=1)
    duration = float(y.shape[0]) / float(sr)
    window = min(float(seconds), duration)
    start = _best_window_start(y, int(sr), window)
    segment = y[start : start + int(window * float(sr))]
    sf.write(
        str(destination), segment, int(sr), subtype=TARGET_SUBTYPE, format="WAV"
    )
    return float(segment.shape[0]) / float(sr)


def prepare_reference(source: str | Path, card_dir: str | Path, cfg: Any) -> AudioAnalysis:
    """建卡主流程：归一化 → 分析 → 生成 preview（全部落在 card_dir 内）。

    Args:
        source: 用户上传的原始音频路径
        card_dir: 音色卡目录（staging 或最终目录）
        cfg: ``settings.voice_library`` 配置段

    Raises:
        AudioValidationError: 归一化或分析失败。
    """
    directory = Path(card_dir)
    minimum, maximum = _duration_bounds(cfg)
    sample_rate = int(getattr(cfg, "sample_rate", TARGET_SAMPLE_RATE) or TARGET_SAMPLE_RATE)
    reference = directory / "ref.wav"
    preview = directory / "preview.wav"
    normalize_reference(
        source,
        reference,
        min_duration_seconds=minimum,
        max_duration_seconds=maximum,
        sample_rate=sample_rate,
    )
    f0_confidence = float(
        getattr(get_settings().cover_analysis, "f0_confidence", 0.6) or 0.6
    )
    analysis = analyze_reference(reference, f0_confidence=f0_confidence)
    write_preview(reference, preview)
    logger.info(
        "参考音频已归一化: %s (%.2fs, %.1fHz, preview=%.2fs)",
        reference.name,
        analysis.duration_seconds,
        analysis.pitch["median_hz"],
        sf.info(str(preview)).duration,
    )
    return analysis


def midi_to_hz(value: float) -> float:
    """MIDI 音高号 → Hz（recommend/测试用，纯函数）。"""
    return float(440.0 * 2.0 ** ((float(value) - 69.0) / 12.0))


def pitch_range_midi(pitch: dict) -> tuple[float, float, float]:
    """由契约 pitch 字典（Hz）返回 (low_midi, median_midi, high_midi)。"""
    return (
        hz_to_midi(float(pitch["p10_hz"])),
        hz_to_midi(float(pitch["median_hz"])),
        hz_to_midi(float(pitch["p90_hz"])),
    )


def probe_conformance(
    path: str | Path,
    *,
    min_duration_seconds: float,
    max_duration_seconds: float,
) -> Optional[float]:
    """检查音频是否已符合契约规格（44.1k/mono/16-bit 且时长在界）。

    Returns:
        合规时返回时长（秒）；不合规返回 None（导入路径据此决定是否重新归一化）。
    """
    try:
        info = sf.info(str(path))
    except Exception:  # noqa: BLE001 - 无法探测按不合规处理
        return None
    duration = float(info.frames) / float(info.samplerate or 1)
    conforming = (
        int(info.samplerate) == TARGET_SAMPLE_RATE
        and int(info.channels) == TARGET_CHANNELS
        and (info.subtype or "") == TARGET_SUBTYPE
        and min_duration_seconds - 1e-6 <= duration <= max_duration_seconds + 1e-6
    )
    return duration if conforming else None


__all__ = [
    "AudioAnalysis",
    "AudioValidationError",
    "PREVIEW_SECONDS",
    "TARGET_BIT_DEPTH",
    "TARGET_CHANNELS",
    "TARGET_SAMPLE_RATE",
    "TARGET_SUBTYPE",
    "analyze_reference",
    "midi_to_hz",
    "normalize_reference",
    "pitch_range_midi",
    "prepare_reference",
    "probe_conformance",
    "write_preview",
]
