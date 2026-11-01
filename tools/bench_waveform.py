"""波形峰值性能基准（Task 14 / spec R22：3 分钟音频 ≤2s cache miss、≤100ms cache hit）。

被测实现：`workstation.api.audio_files.get_cached_peaks`（soundfile 读取 + numpy 分桶
最大值 + (路径, mtime_ns, size, points) 内存缓存）。与 `/api/audio-files/.../peaks`
端点共用同一函数，因此数值等价于服务端处理成本（不含 HTTP 传输）。

证据 JSON：.trae/documents/test_reports/perf_<YYYYMMDD>/waveform_bench.json
用法：
    .venv\\Scripts\\python.exe tools\\bench_waveform.py [--duration 180] [--points 1000] [--out PATH]
退出码：0 = 全部预算 PASS；1 = 有预算 FAIL（不修改口径）。
"""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

from workstation.api import audio_files  # noqa: E402

SAMPLE_RATE = 44100
MISS_BUDGET_MS = 2000.0
HIT_BUDGET_MS = 100.0

RESULTS: list[tuple[str, str, str]] = []


def log(level: str, title: str, detail: str = "") -> None:
    """记录并打印一条基准结果。level ∈ {PASS, FAIL, SKIP, INFO}。"""
    RESULTS.append((level, title, detail))
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{stamp}] [{level}] {title}"
    if detail:
        line += f" — {detail}"
    print(line, flush=True)


def write_sine_wav(path: Path, duration_seconds: float, frequency: float = 440.0) -> dict[str, Any]:
    """分块写入 44.1kHz 正弦 WAV（int16），返回文件统计信息。"""
    total_frames = int(SAMPLE_RATE * duration_seconds)
    block_frames = SAMPLE_RATE  # 每次 1 秒，控制峰值内存
    path.parent.mkdir(parents=True, exist_ok=True)

    started = time.perf_counter()
    with sf.SoundFile(
        str(path),
        mode="w",
        samplerate=SAMPLE_RATE,
        channels=1,
        subtype="PCM_16",
    ) as handle:
        written = 0
        while written < total_frames:
            frames = min(block_frames, total_frames - written)
            t = np.arange(written, written + frames, dtype=np.float64) / SAMPLE_RATE
            samples = (0.8 * np.sin(2 * np.pi * frequency * t)).astype(np.float32)
            handle.write(samples)
            written += frames
    elapsed_ms = (time.perf_counter() - started) * 1000
    stat = path.stat()
    return {
        "path": str(path),
        "sample_rate": SAMPLE_RATE,
        "channels": 1,
        "duration_seconds": duration_seconds,
        "frames": total_frames,
        "bytes": stat.st_size,
        "generate_ms": round(elapsed_ms, 1),
    }


def timed_peaks(path: Path, points: int) -> tuple[dict[str, Any], float]:
    """调用一次 get_cached_peaks，返回 (结果摘要, 耗时 ms)。"""
    started = time.perf_counter()
    result = audio_files.get_cached_peaks(path, points)
    elapsed_ms = (time.perf_counter() - started) * 1000
    summary = {
        "sample_rate": result["sample_rate"],
        "frames": result["frames"],
        "duration": result["duration"],
        "points": result["points"],
        "peak_max": round(max(result["peaks"]), 4) if result["peaks"] else 0.0,
    }
    return summary, elapsed_ms


def default_out_path() -> Path:
    stamp = datetime.now().strftime("%Y%m%d")
    return PROJECT_ROOT / ".trae" / "documents" / "test_reports" / f"perf_{stamp}" / "waveform_bench.json"


def main() -> int:
    parser = argparse.ArgumentParser(description="波形峰值性能基准（R22 3 分钟音频）")
    parser.add_argument("--duration", type=float, default=180.0, help="音频时长秒数（默认 180）")
    parser.add_argument("--points", type=int, default=1000, help="峰值点数（默认 1000）")
    parser.add_argument("--out", type=Path, default=None, help="证据 JSON 输出路径")
    args = parser.parse_args()

    out_path = args.out or default_out_path()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    payload: dict[str, Any] = {
        "task": "T14 性能预算与优化证据",
        "requirement": "R22",
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "runtime": {
            "python": sys.version.split()[0],
            "numpy": np.__version__,
            "soundfile": sf.__version__,
            "implementation": "workstation.api.audio_files.get_cached_peaks",
        },
        "budgets": {"miss_ms": MISS_BUDGET_MS, "hit_ms": HIT_BUDGET_MS},
    }

    with tempfile.TemporaryDirectory(prefix="vws-bench-waveform-") as tmp:
        wav_path = Path(tmp) / "sine_3min.wav"
        try:
            info = write_sine_wav(wav_path, args.duration)
            log("INFO", "生成测试 WAV", f"{args.duration}s / {SAMPLE_RATE}Hz / {info['bytes']} bytes / {info['generate_ms']}ms")
        except Exception as exc:  # noqa: BLE001
            log("FAIL", "生成测试 WAV", f"{type(exc).__name__}: {exc}")
            payload["status"] = "ERROR"
            payload["error"] = f"{type(exc).__name__}: {exc}"
            out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            return 1

        payload["audio"] = info
        audio_files._PEAKS_CACHE.clear()  # noqa: SLF001 - 基准开始前清空缓存

        try:
            miss_summary, miss_ms = timed_peaks(wav_path, args.points)
            hit_summary, hit_ms = timed_peaks(wav_path, args.points)
        except Exception as exc:  # noqa: BLE001
            log("FAIL", "波形峰值计算", f"{type(exc).__name__}: {exc}")
            payload["status"] = "ERROR"
            payload["error"] = f"{type(exc).__name__}: {exc}"
            out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            return 1

        # 重复采样：清缓存再算一次 miss，命中再测 3 次取中位数
        audio_files._PEAKS_CACHE.clear()  # noqa: SLF001
        _, miss_second_ms = timed_peaks(wav_path, args.points)
        hit_samples = [hit_ms]
        for _ in range(3):
            _, value = timed_peaks(wav_path, args.points)
            hit_samples.append(value)
        hit_samples.sort()
        hit_median = round(hit_samples[len(hit_samples) // 2], 3)
        miss_values = [miss_ms, miss_second_ms] if miss_second_ms else [miss_ms]
        miss_median = round(sum(miss_values) / len(miss_values), 3)

        payload["peaks"] = miss_summary
        payload["miss"] = {
            "samples_ms": [round(value, 3) for value in [miss_ms, miss_second_ms] if value],
            "median_ms": miss_median,
            "budget_ms": MISS_BUDGET_MS,
            "pass": miss_median <= MISS_BUDGET_MS,
        }
        payload["hit"] = {
            "samples_ms": [round(value, 3) for value in hit_samples],
            "median_ms": hit_median,
            "budget_ms": HIT_BUDGET_MS,
            "pass": hit_median <= HIT_BUDGET_MS,
        }
        payload["status"] = "PASS" if (payload["miss"]["pass"] and payload["hit"]["pass"]) else "FAIL"
        payload["all_budgeted_pass"] = bool(payload["miss"]["pass"] and payload["hit"]["pass"])

    log(
        "PASS" if payload["miss"]["pass"] else "FAIL",
        f"波形 peaks cache miss 中位数 {payload['miss']['median_ms']}ms（预算 ≤{MISS_BUDGET_MS}ms）",
        f"samples={payload['miss']['samples_ms']} frames={payload['peaks']['frames']}",
    )
    log(
        "PASS" if payload["hit"]["pass"] else "FAIL",
        f"波形 peaks cache hit 中位数 {payload['hit']['median_ms']}ms（预算 ≤{HIT_BUDGET_MS}ms）",
        f"samples={payload['hit']['samples_ms']}",
    )

    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    log("INFO", "证据已落盘", str(out_path))
    return 0 if payload["all_budgeted_pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
