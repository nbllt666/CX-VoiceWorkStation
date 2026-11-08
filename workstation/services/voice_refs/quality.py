"""音色卡质量评分（0–100 + issues[]）。

纯函数：输入 ``analyze.AudioAnalysis`` 的 dict，不触碰 IO，便于单测。
扣分项（每项只记一次，按可读原因写入 issues）：
- 过短：时长 < min_duration + 4s（参考音色覆盖不足）
- 削波：削波率 > 0.1%
- 静音过多：静音比 > 40%
- 音域过窄：P10–P90 跨度 < 4 半音
- F0 不稳：有声帧占比 < 35% 或 跨段中位数标准差 > 3 半音
"""
from __future__ import annotations

import math
from typing import Any, Mapping

from workstation.services.vocal_analysis import hz_to_midi

# 阈值（集中在此，便于单测与后续调整；均属于质量口径而非业务配置）
SHORT_MARGIN_SECONDS = 4.0
CLIP_RATIO_LIMIT = 0.001
SILENCE_RATIO_LIMIT = 0.40
MIN_PITCH_SPAN_SEMITONES = 4.0
MIN_VOICED_RATIO = 0.35
MAX_SEGMENT_STD_SEMITONES = 3.0

# 单项扣分
_PENALTY_SHORT = 20
_PENALTY_CLIP = 25
_PENALTY_SILENCE = 20
_PENALTY_NARROW = 15
_PENALTY_UNSTABLE = 15


def _pitch_span(pitch: Mapping[str, Any]) -> float:
    """P10–P90 的半音跨度（Hz → MIDI）。"""
    try:
        low = hz_to_midi(float(pitch["p10_hz"]))
        high = hz_to_midi(float(pitch["p90_hz"]))
    except (KeyError, TypeError, ValueError):
        return 0.0
    return max(0.0, high - low)


def evaluate(
    analysis: Mapping[str, Any],
    *,
    min_duration_seconds: float = 8.0,
    max_duration_seconds: float = 60.0,
) -> dict:
    """计算质量分与问题清单。

    Args:
        analysis: 含 duration_seconds / clip_ratio / silence_ratio / pitch /
            f0_segment_std 的映射（``AudioAnalysis.to_dict()``）
        min_duration_seconds / max_duration_seconds: 参考音频时长口径

    Returns:
        ``{"score": float(0–100), "issues": [str, ...]}``，与契约 quality 字段同形。
    """
    try:
        duration = float(analysis.get("duration_seconds", 0.0) or 0.0)
    except (TypeError, ValueError):
        duration = 0.0
    try:
        clip_ratio = float(analysis.get("clip_ratio", 0.0) or 0.0)
    except (TypeError, ValueError):
        clip_ratio = 0.0
    try:
        silence_ratio = float(analysis.get("silence_ratio", 0.0) or 0.0)
    except (TypeError, ValueError):
        silence_ratio = 0.0
    try:
        segment_std = float(analysis.get("f0_segment_std", 0.0) or 0.0)
    except (TypeError, ValueError):
        segment_std = 0.0
    pitch = analysis.get("pitch") or {}
    try:
        voiced_ratio = float(pitch.get("voiced_ratio", 0.0) or 0.0)
    except (TypeError, ValueError):
        voiced_ratio = 0.0

    score = 100.0
    issues: list[str] = []

    short_threshold = float(min_duration_seconds) + SHORT_MARGIN_SECONDS
    if duration < short_threshold:
        score -= _PENALTY_SHORT
        issues.append(
            f"参考音频过短（{duration:.1f}s < {short_threshold:.1f}s），音色覆盖不足"
        )
    if clip_ratio > CLIP_RATIO_LIMIT:
        score -= _PENALTY_CLIP
        issues.append(f"削波明显（削波率 {clip_ratio * 100:.2f}%），建议降低录音增益")
    if silence_ratio > SILENCE_RATIO_LIMIT:
        score -= _PENALTY_SILENCE
        issues.append(f"静音过多（静音比 {silence_ratio * 100:.0f}%），建议裁剪空白段")

    span = _pitch_span(pitch)
    if span < MIN_PITCH_SPAN_SEMITONES:
        score -= _PENALTY_NARROW
        issues.append(f"音域过窄（{span:.1f} 半音），建议补充高低音素材")

    unstable_reasons: list[str] = []
    if voiced_ratio < MIN_VOICED_RATIO:
        unstable_reasons.append(f"有声帧占比偏低 {voiced_ratio * 100:.0f}%")
    if segment_std > MAX_SEGMENT_STD_SEMITONES:
        unstable_reasons.append(f"跨段音高漂移 {segment_std:.1f} 半音")
    if unstable_reasons:
        score -= _PENALTY_UNSTABLE
        issues.append("F0 不稳（" + "；".join(unstable_reasons) + "）")

    # 浮点误差兜底：分数量化到 0.1，并夹在契约区间内
    rounded = round(max(0.0, min(100.0, score)), 1)
    if not math.isfinite(rounded):
        rounded = 0.0
    return {"score": rounded, "issues": issues}


__all__ = [
    "CLIP_RATIO_LIMIT",
    "MAX_SEGMENT_STD_SEMITONES",
    "MIN_PITCH_SPAN_SEMITONES",
    "MIN_VOICED_RATIO",
    "SHORT_MARGIN_SECONDS",
    "SILENCE_RATIO_LIMIT",
    "evaluate",
]
