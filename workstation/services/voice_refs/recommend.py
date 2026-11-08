"""音色卡跨引擎/移调建议（纯函数，Task 4）。

首版不做说话人向量：以「音域区间距离 + 移调成本」给出建议，默认仅作提示。
- 区间距离：音色卡 P10–P90 与目标音域的空白半音数（有重叠即 0）；
- 移调：把音色卡音域中心对齐到目标音域中心的半音数（夹在 ±max_transpose）；
- 成本：区间距离 + |移调| × 0.5 + 对齐残差（越小越推荐）。
"""
from __future__ import annotations

from typing import Any, Mapping, Sequence

from workstation.services.vocal_analysis import hz_to_midi

ENGINE_IDS: tuple[str, ...] = ("sovits_svc", "seedvc", "yingmusic")

ENGINE_LABELS: dict[str, str] = {
    "sovits_svc": "So-VITS-SVC",
    "seedvc": "Seed-VC",
    "yingmusic": "YingMusic-SVC",
}

# 移调成本权重（半音）
_TRANSPOSE_COST_WEIGHT = 0.5


def range_distance(
    source_low: float,
    source_high: float,
    target_low: float,
    target_high: float,
) -> float:
    """两个 MIDI 音域区间的距离（半音，重叠为 0）。纯函数。"""
    low = max(float(source_low), float(target_low))
    high = min(float(source_high), float(target_high))
    if high >= low:
        return 0.0
    return float(low - high)


def recommend(
    pitch: Mapping[str, Any],
    target_low_midi: float,
    target_high_midi: float,
    *,
    engines: Sequence[str] | None = None,
    max_transpose: int = 12,
) -> dict:
    """按音域距离与移调成本给出引擎/移调建议。

    Args:
        pitch: 音色卡契约 pitch 字典（median_hz / p10_hz / p90_hz）
        target_low_midi / target_high_midi: 目标音域（MIDI 音高号）
        engines: 可选引擎列表（通常取卡片的 compatible_engines），缺省三引擎
        max_transpose: 允许的最大移调半音数（正负）

    Returns:
        ``{"target": {...}, "suggestions": [...], "best": {...}|None}``；
        suggestions 按成本升序，同成本按固定引擎顺序。
    """
    target_low = float(target_low_midi)
    target_high = float(target_high_midi)
    if target_high < target_low:
        target_low, target_high = target_high, target_low

    source_median = hz_to_midi(float(pitch["median_hz"]))
    source_low = hz_to_midi(float(pitch["p10_hz"]))
    source_high = hz_to_midi(float(pitch["p90_hz"]))
    source_center = (source_low + source_high) / 2.0
    target_center = (target_low + target_high) / 2.0

    raw_transpose = int(round(target_center - source_center))
    limit = max(0, int(max_transpose))
    transpose = max(-limit, min(limit, raw_transpose))
    residual = abs(target_center - (source_center + transpose))
    distance = range_distance(source_low, source_high, target_low, target_high)

    requested = list(engines) if engines else list(ENGINE_IDS)
    ordered = [engine for engine in ENGINE_IDS if engine in requested]
    # 保留调用方传入但不在固定顺序中的 id（仍给出建议，便于未来扩展）
    ordered.extend(engine for engine in requested if engine not in ENGINE_IDS)

    suggestions: list[dict] = []
    for engine in ordered:
        cost = distance + abs(transpose) * _TRANSPOSE_COST_WEIGHT + residual
        suggestions.append(
            {
                "engine": engine,
                "label": ENGINE_LABELS.get(engine, engine),
                "transpose": transpose,
                "range_distance_semitones": round(distance, 2),
                "cost": round(cost, 2),
            }
        )
    suggestions.sort(
        key=lambda item: (
            item["cost"],
            ENGINE_IDS.index(item["engine"]) if item["engine"] in ENGINE_IDS else 99,
        )
    )
    return {
        "target": {
            "low_midi": round(target_low, 2),
            "high_midi": round(target_high, 2),
        },
        "source": {
            "low_midi": round(source_low, 2),
            "median_midi": round(source_median, 2),
            "high_midi": round(source_high, 2),
        },
        "suggestions": suggestions,
        "best": suggestions[0] if suggestions else None,
    }


__all__ = ["ENGINE_IDS", "ENGINE_LABELS", "range_distance", "recommend"]
