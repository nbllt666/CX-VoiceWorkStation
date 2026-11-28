"""时间线混音器（Task 10）：按工程 tracks/clips 渲染 WAV。

工程契约：``contracts/audio-project.schema.json`` @version 1.0.0。

时间线语义（与前端时间线一致）：
- 每个 clip 取自 ``asset.path``（工程内相对路径）的 ``[trim_in, trim_out)`` 片段；
- 片段放到时间线 ``start`` 处，实际长度 = ``trim_out - trim_in``；
- 有效增益 = ``track.gain × clip.gain``，淡入/淡出作用于片段内部（超出片段长度时截断）；
- 静音轨（``muted=true``）不参与；存在任一 ``solo=true`` 轨道时仅混 solo 轨；
- 输出长度 = 所有有效片段 ``start + 时长`` 的最大值（无片段则报错）；
- 音频轨（audio）与谱面轨（score）采用同一 clip 语义：谱面轨的素材应是已合成歌曲的
  ``final.wav``（经 ``store.import_song_asset`` 登记进工程 assets/），本模块只消费成品。

渲染策略：
1. 优先 ffmpeg ``filter_complex``（atrim/asetpts/aresample/aformat/volume/afade/adelay/amix），
   失败或 ffmpeg 不可用时自动回退；
2. 回退 numpy + soundfile：逐片段线性插值重采样、增益/淡入淡出、按样本位置叠加，
   统一输出 16bit PCM 立体声 WAV。
"""
from __future__ import annotations

import logging
import math
import subprocess
import wave
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

DEFAULT_SAMPLE_RATE = 44100
_PCM16_MAX = 32767
_PCM16_MIN = -32768
# 混音时长硬上限（秒）：numpy 回退按 duration × sample_rate 一次性分配，
# clip.start 无上限时单请求可 OOM（2026-11-28 审查 P1 #6）。
# 可由 settings.audio_edit 上的可选属性 max_mixdown_seconds 覆盖（缺省用本常量；
# 契约未定义该字段，故用 getattr 读取而不是新增配置契约）。
MAX_MIXDOWN_SECONDS = 3600.0


class MixdownError(Exception):
    """混音失败（工程无有效片段 / 素材缺失 / 时长超限 / 渲染引擎失败），消息含可读原因。"""


def max_mixdown_seconds() -> float:
    """读取混音时长上限（配置可选覆盖，非法值回落常量）。"""
    try:
        from workstation.config import get_settings

        value = getattr(get_settings().audio_edit, "max_mixdown_seconds", None)
    except Exception:  # noqa: BLE001 - 配置不可用时用常量兜底，不阻断混音
        value = None
    if (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(float(value))
        and float(value) > 0
    ):
        return float(value)
    return MAX_MIXDOWN_SECONDS


def _ensure_duration_within_limit(duration: float) -> None:
    """校验混音时长不超过上限。

    Raises:
        MixdownError: 超限（API 层映射为 400），信息含实际时长与上限。
    """
    limit = max_mixdown_seconds()
    if float(duration) > limit:
        raise MixdownError(
            f"混音时长 {float(duration):.1f}s 超过上限 {limit:.0f}s"
            f"（可调整工程片段的 start/trim，或由部署方配置 audio_edit.max_mixdown_seconds）"
        )


def _now_safe_float(value: object) -> Optional[float]:
    """把契约中的数值字段转为有限 float；非法返回 None。"""
    if isinstance(value, bool):
        return None
    if not isinstance(value, (int, float)):
        return None
    if not math.isfinite(float(value)):
        return None
    return float(value)


def _resolve_asset_path(project_dir: Path, relative: str) -> Path:
    """解析 asset.path（项目内相对路径）并做穿越防护。"""
    normalized = str(relative).replace("\\", "/")
    if normalized.startswith("/") or Path(normalized).is_absolute() or ".." in Path(normalized).parts:
        raise MixdownError(f"素材路径非法（禁止绝对路径与 ..）: {relative!r}")
    base = Path(project_dir).resolve()
    candidate = (base / normalized).resolve()
    if not candidate.is_relative_to(base):
        raise MixdownError(f"素材路径越界: {relative!r}")
    if not candidate.is_file():
        raise MixdownError(f"素材文件不存在: {relative}")
    return candidate


def plan_timeline(project: dict, project_dir: str | Path) -> dict:
    """计算混音计划（不渲染）。

    Returns:
        {"sample_rate": int, "duration": float, "clips": [entry...], "skipped": [...]}

    Raises:
        MixdownError: 无有效片段 / 素材引用缺失 / 素材路径非法或文件缺失。
    """
    if not isinstance(project, dict):
        raise MixdownError("工程对象必须为 JSON 对象")

    tracks = project.get("tracks") or []
    assets = {asset.get("id"): asset for asset in project.get("assets") or []}
    solo_active = any(bool(track.get("solo")) for track in tracks)

    entries: list[dict] = []
    skipped: list[str] = []

    for track in tracks:
        if bool(track.get("muted")):
            skipped.append(f"轨道 {track.get('id')} 静音")
            continue
        if solo_active and not bool(track.get("solo")):
            skipped.append(f"轨道 {track.get('id')} 非独奏")
            continue

        track_gain = _now_safe_float(track.get("gain", 1.0))
        if track_gain is None or track_gain < 0:
            raise MixdownError(f"轨道 {track.get('id')} 的 gain 非法: {track.get('gain')!r}")

        for clip in track.get("clips") or []:
            asset = assets.get(clip.get("asset_id"))
            if asset is None:
                raise MixdownError(
                    f"片段 {clip.get('id')} 引用了不存在的素材: {clip.get('asset_id')!r}"
                )
            start = _now_safe_float(clip.get("start"))
            trim_in = _now_safe_float(clip.get("trim_in"))
            trim_out = _now_safe_float(clip.get("trim_out"))
            clip_gain = _now_safe_float(clip.get("gain", 1.0))
            fade_in = _now_safe_float(clip.get("fade_in", 0.0))
            fade_out = _now_safe_float(clip.get("fade_out", 0.0))
            for name, value in (
                ("start", start),
                ("trim_in", trim_in),
                ("trim_out", trim_out),
                ("gain", clip_gain),
                ("fade_in", fade_in),
                ("fade_out", fade_out),
            ):
                if value is None:
                    raise MixdownError(f"片段 {clip.get('id')} 的 {name} 非法: {clip.get(name)!r}")
            if trim_out < trim_in:
                raise MixdownError(f"片段 {clip.get('id')} 的 trim_out 必须 ≥ trim_in")

            duration = trim_out - trim_in
            if duration <= 0:
                skipped.append(f"片段 {clip.get('id')} 时长为 0")
                continue

            asset_path = _resolve_asset_path(Path(project_dir), asset["path"])
            entries.append(
                {
                    "clip_id": clip.get("id"),
                    "track_id": track.get("id"),
                    "track_type": track.get("type", "audio"),
                    "asset_id": asset.get("id"),
                    "path": str(asset_path),
                    "start": start,
                    "trim_in": trim_in,
                    "trim_out": trim_out,
                    "duration": duration,
                    "gain": track_gain * clip_gain,
                    "fade_in": min(fade_in, duration),
                    "fade_out": min(fade_out, duration),
                }
            )

    entries.sort(key=lambda item: (item["start"], str(item["clip_id"])))

    if not entries:
        raise MixdownError("工程没有可混音的有效片段（全部静音/非独奏/时长为 0 或轨道为空）")

    sample_rate = _now_safe_float(project.get("sample_rate", DEFAULT_SAMPLE_RATE))
    if sample_rate is None or sample_rate < 8000:
        raise MixdownError(f"工程 sample_rate 非法: {project.get('sample_rate')!r}")

    duration = max(entry["start"] + entry["duration"] for entry in entries)
    # 硬上限：先判时长再返回计划（调用方据此在分配内存前拒绝请求）
    _ensure_duration_within_limit(duration)
    return {
        "sample_rate": int(sample_rate),
        "duration": round(duration, 6),
        "clips": entries,
        "skipped": skipped,
    }


def mix_project(
    project: dict,
    output_path: str | Path,
    *,
    project_dir: str | Path,
    sample_rate: Optional[int] = None,
    ffmpeg_path: Optional[str] = None,
    timeout_seconds: Optional[float] = None,
) -> dict:
    """按工程时间线渲染 WAV（优先 ffmpeg，失败回退 numpy/soundfile）。

    Args:
        project: 工程对象（契约 audio-project.schema.json）
        output_path: 输出 WAV 路径（父目录自动创建）
        project_dir: 工程目录（asset.path 的解析根）
        sample_rate: 输出采样率（缺省取 project.sample_rate）
        ffmpeg_path: ffmpeg 可执行文件路径（缺省不传，由调用方配置）
        timeout_seconds: ffmpeg 单次渲染超时（秒）

    Returns:
        {"engine": "ffmpeg"|"numpy", "duration": float, "sample_rate": int,
         "clip_count": int, "output": str, "skipped": [str]}

    Raises:
        MixdownError: 无有效片段 / 素材非法 / 两种渲染均失败。
    """
    plan = plan_timeline(project, project_dir)
    rate = int(sample_rate or plan["sample_rate"])
    duration = float(plan["duration"])
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)

    ffmpeg_error: Optional[str] = None
    if ffmpeg_path and Path(ffmpeg_path).is_file():
        try:
            _render_with_ffmpeg(
                plan["clips"],
                out,
                sample_rate=rate,
                duration=duration,
                ffmpeg_path=ffmpeg_path,
                timeout_seconds=timeout_seconds,
            )
            logger.info(
                "时间线混音完成（ffmpeg）: clips=%d duration=%.3fs output=%s",
                len(plan["clips"]),
                duration,
                out,
            )
            return {
                "engine": "ffmpeg",
                "duration": duration,
                "sample_rate": rate,
                "clip_count": len(plan["clips"]),
                "output": str(out),
                "skipped": plan["skipped"],
            }
        except Exception as exc:  # noqa: BLE001 - ffmpeg 失败按契约回退 numpy
            ffmpeg_error = str(exc)
            logger.warning("ffmpeg 混音失败，回退 numpy/soundfile: %s", exc)

    # numpy 回退前按计划时长预检（直接调用 mix_project 时同样受硬上限约束）
    _ensure_duration_within_limit(duration)
    try:
        _render_with_numpy(plan["clips"], out, sample_rate=rate, duration=duration)
    except Exception as exc:  # noqa: BLE001 - 统一转为可读 MixdownError
        message = f"混音失败（ffmpeg 与 numpy 均失败）: ffmpeg={ffmpeg_error or '不可用'}; numpy={exc}"
        raise MixdownError(message) from exc

    logger.info(
        "时间线混音完成（numpy）: clips=%d duration=%.3fs output=%s",
        len(plan["clips"]),
        duration,
        out,
    )
    return {
        "engine": "numpy",
        "duration": duration,
        "sample_rate": rate,
        "clip_count": len(plan["clips"]),
        "output": str(out),
        "skipped": plan["skipped"],
    }


# ---------------------------------------------------------------------------
# ffmpeg filter_complex 渲染
# ---------------------------------------------------------------------------


def _fmt(value: float) -> str:
    """ffmpeg 数值格式化（避免科学计数法）。"""
    return f"{value:.6f}".rstrip("0").rstrip(".") or "0"


def _build_filter_graph(entries: list[dict], sample_rate: int, duration: float) -> str:
    chains: list[str] = []
    labels: list[str] = []
    for index, entry in enumerate(entries):
        trim_in = entry["trim_in"]
        trim_out = entry["trim_out"]
        fade_in = entry["fade_in"]
        fade_out = entry["fade_out"]
        gain = entry["gain"]
        start_ms = max(0, int(round(entry["start"] * 1000)))

        steps = [
            f"atrim=start={_fmt(trim_in)}:end={_fmt(trim_out)}",
            "asetpts=PTS-STARTPTS",
            f"aresample={sample_rate}",
            "aformat=channel_layouts=stereo",
            f"volume={_fmt(gain)}",
        ]
        if fade_in > 0:
            steps.append(f"afade=t=in:st=0:d={_fmt(fade_in)}")
        if fade_out > 0:
            fade_start = max(0.0, entry["duration"] - fade_out)
            steps.append(f"afade=t=out:st={_fmt(fade_start)}:d={_fmt(fade_out)}")
        if start_ms > 0:
            steps.append(f"adelay={start_ms}:all=1")

        label = f"c{index}"
        chains.append(f"[{index}:a]" + ",".join(steps) + f"[{label}]")
        labels.append(f"[{label}]")

    tail_steps = []
    if len(labels) > 1:
        tail_steps.append(f"amix=inputs={len(labels)}:duration=longest:normalize=0")
    tail_steps.append(f"apad=whole_dur={_fmt(duration)}")
    tail_steps.append(f"atrim=0:{_fmt(duration)}")
    chains.append("".join(labels) + ",".join(tail_steps) + "[mixout]")
    return ";".join(chains)


def _render_with_ffmpeg(
    entries: list[dict],
    output_path: Path,
    *,
    sample_rate: int,
    duration: float,
    ffmpeg_path: str,
    timeout_seconds: Optional[float],
) -> None:
    graph = _build_filter_graph(entries, sample_rate, duration)
    command: list[str] = [
        ffmpeg_path,
        "-hide_banner",
        "-nostdin",
        "-y",
        "-loglevel",
        "error",
    ]
    for entry in entries:
        command.extend(["-i", entry["path"]])
    command.extend(
        [
            "-filter_complex",
            graph,
            "-map",
            "[mixout]",
            "-ar",
            str(sample_rate),
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            "-t",
            _fmt(duration),
            str(output_path),
        ]
    )
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=timeout_seconds,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise MixdownError(f"ffmpeg 渲染超时（{timeout_seconds}s）") from exc
    if result.returncode != 0:
        detail = (result.stderr or "").strip().splitlines()
        tail = " | ".join(detail[-3:]) if detail else f"exit={result.returncode}"
        raise MixdownError(f"ffmpeg 渲染失败: {tail}")
    if not output_path.is_file() or output_path.stat().st_size <= 44:
        raise MixdownError("ffmpeg 渲染未产出有效 WAV")


# ---------------------------------------------------------------------------
# numpy + soundfile 回退渲染
# ---------------------------------------------------------------------------


def _resample_channel(data, in_rate: int, out_rate: int):
    """单声道线性插值重采样（numpy 数组）。"""
    import numpy as np

    if in_rate == out_rate or data.size == 0:
        return data
    target_len = max(1, int(round(data.size * out_rate / in_rate)))
    source_positions = np.arange(data.size, dtype=np.float64)
    target_positions = np.linspace(0, data.size - 1, target_len, dtype=np.float64)
    return np.interp(target_positions, source_positions, data)


def _fade_envelope(length: int, fade_in: float, fade_out: float, sample_rate: int):
    """片段内部淡入/淡出包络（线性），返回 numpy 数组。"""
    import numpy as np

    envelope = np.ones(length, dtype=np.float64)
    fade_in_samples = min(length, max(0, int(round(fade_in * sample_rate)))
                          )
    fade_out_samples = min(length, max(0, int(round(fade_out * sample_rate)))
                           )
    if fade_in_samples > 0:
        envelope[:fade_in_samples] = np.linspace(0.0, 1.0, fade_in_samples, endpoint=False)
    if fade_out_samples > 0:
        envelope[-fade_out_samples:] = np.minimum(
            envelope[-fade_out_samples:],
            np.linspace(1.0, 0.0, fade_out_samples),
        )
    return envelope


def _render_with_numpy(
    entries: list[dict],
    output_path: Path,
    *,
    sample_rate: int,
    duration: float,
) -> None:
    import numpy as np
    import soundfile as sf

    total_samples = max(1, int(round(duration * sample_rate)))
    accumulator = np.zeros((total_samples, 2), dtype=np.float64)
    max_end = 0

    for entry in entries:
        data, file_rate = sf.read(str(entry["path"]), dtype="float64", always_2d=True)
        channels = data.shape[1]
        if channels == 1:
            data = np.repeat(data, 2, axis=1)
        elif channels > 2:
            data = data[:, :2]

        data = np.stack(
            [_resample_channel(data[:, channel], int(file_rate), sample_rate) for channel in range(2)],
            axis=1,
        )

        trim_in_samples = max(0, int(round(entry["trim_in"] * sample_rate)))
        segment = data[trim_in_samples:]
        expected_samples = max(1, int(round(entry["duration"] * sample_rate)))
        segment = segment[:expected_samples]
        if segment.shape[0] == 0:
            continue

        envelope = _fade_envelope(segment.shape[0], entry["fade_in"], entry["fade_out"], sample_rate)
        segment = segment * entry["gain"] * envelope[:, None]

        start_sample = max(0, int(round(entry["start"] * sample_rate)))
        end_sample = min(total_samples, start_sample + segment.shape[0])
        if end_sample <= start_sample:
            continue
        accumulator[start_sample:end_sample] += segment[: end_sample - start_sample]
        max_end = max(max_end, end_sample)

    # 逐样本 clip 防削波后写 16bit PCM
    accumulator = np.clip(accumulator, -1.0, 1.0)
    sf.write(str(output_path), accumulator, sample_rate, subtype="PCM_16", format="WAV")
    if not output_path.is_file() or output_path.stat().st_size <= 44:
        raise MixdownError("numpy 渲染未产出有效 WAV")


def read_wav_duration(path: str | Path) -> float:
    """读取 WAV 时长（秒），供 API/测试核对导出结果。"""
    with wave.open(str(path), "rb") as wf:
        return wf.getnframes() / float(wf.getframerate())
