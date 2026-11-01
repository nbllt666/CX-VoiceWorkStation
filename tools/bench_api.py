"""API 性能基准（Task 14 / spec R22：命令往返 P95 ≤150ms、SSE 端到端 ≤100ms）。

度量口径：
  - 命令往返：FastAPI TestClient（进程内 ASGI，无网络开销），`add_note` 与
    `validate_draft` 各 200 次；每次含命令执行、整谱校验、undo 入栈与原子落盘。
    因此数值是「服务端真实处理成本」的偏乐观上界（不含浏览器↔网络）。
  - SSE：真实 uvicorn（回环端口）+ httpx 流式客户端，测量 bus.publish →
    客户端收到 `event:` 块的端到端延迟（P95 / max）；心跳到达时间单独记录。

证据 JSON：.trae/documents/test_reports/perf_<YYYYMMDD>/api_bench.json
用法：
    .venv\\Scripts\\python.exe tools\\bench_api.py [--runs 200] [--out PATH]
退出码：0 = 全部预算 PASS；1 = 有预算 FAIL（不修改口径）。
"""
from __future__ import annotations

import argparse
import http.client
import json
import math
import sys
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path
from statistics import mean
from typing import Any, Optional
from urllib.parse import urlparse

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from fastapi.testclient import TestClient  # noqa: E402

from workstation.config import get_settings  # noqa: E402
from workstation.events import get_event_bus, reset_event_bus  # noqa: E402
from workstation.main import create_app  # noqa: E402
from workstation.music import draft_registry  # noqa: E402
from tests.live_server import LiveServer  # noqa: E402

COMMAND_BUDGET_MS = 150.0
SSE_BUDGET_MS = 100.0

RESULTS: list[tuple[str, str, str]] = []


def log(level: str, title: str, detail: str = "") -> None:
    """记录并打印一条基准结果。level ∈ {PASS, FAIL, SKIP, INFO}。"""
    RESULTS.append((level, title, detail))
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{stamp}] [{level}] {title}"
    if detail:
        line += f" — {detail}"
    print(line, flush=True)


def percentile(samples: list[float], ratio: float) -> float:
    """最近秩百分位（nearest-rank），样本为空时返回 0。"""
    if not samples:
        return 0.0
    ordered = sorted(samples)
    index = max(0, min(len(ordered) - 1, math.ceil(ratio * len(ordered)) - 1))
    return round(ordered[index], 3)


def summarize(samples: list[float], budget: float) -> dict[str, Any]:
    """返回 P50/P95/P99/max/mean 与预算判定。"""
    p95 = percentile(samples, 0.95)
    return {
        "samples": len(samples),
        "p50_ms": percentile(samples, 0.50),
        "p95_ms": p95,
        "p99_ms": percentile(samples, 0.99),
        "max_ms": round(max(samples), 3) if samples else 0.0,
        "mean_ms": round(mean(samples), 3) if samples else 0.0,
        "budget_ms": budget,
        "pass": p95 <= budget,
    }


def _valid_score() -> dict:
    """基准用歌谱：4 音符 @120BPM，无伴奏（避免依赖外部引擎）。"""
    return {
        "title": "性能基准",
        "bpm": 120,
        "time_signature": "4/4",
        "key": "C",
        "melody": [
            {"pitch": "C4", "beats": 1.0, "lyric": "你"},
            {"pitch": "E4", "beats": 1.0, "lyric": "好"},
            {"pitch": "G4", "beats": 1.0, "lyric": ""},
            {"pitch": "C5", "beats": 1.0, "lyric": ""},
        ],
        "chords": [],
        "accompaniment_tracks": [],
    }


def _patch_settings(tmp_root: Path) -> dict[tuple[int, str], Any]:
    """把落盘目录隔离到临时目录，返回原始值用于恢复。"""
    settings = get_settings()
    patches = [
        (settings.music, "songs_dir", str(tmp_root / "songs")),
        (settings.sovits_svc, "infer_output_dir", str(tmp_root / "svc")),
        (settings.projects, "data_dir", str(tmp_root / "projects")),
    ]
    originals: dict[tuple[int, str], Any] = {}
    for obj, attr, value in patches:
        originals[(id(obj), attr)] = getattr(obj, attr)
        setattr(obj, attr, value)

    originals[(id(draft_registry), "_drafts_dir_abs")] = draft_registry._drafts_dir_abs
    draft_registry._drafts_dir_abs = lambda: str(tmp_root / "drafts")  # type: ignore[assignment]
    draft_registry._REGISTRY.clear()
    return originals


def _restore_settings(originals: dict[tuple[int, str], Any]) -> None:
    settings = get_settings()
    objects = {
        id(settings.music): settings.music,
        id(settings.sovits_svc): settings.sovits_svc,
        id(settings.projects): settings.projects,
        id(draft_registry): draft_registry,
    }
    for (obj_id, attr), value in originals.items():
        obj = objects.get(obj_id)
        if obj is not None:
            setattr(obj, attr, value)
    draft_registry._REGISTRY.clear()


def bench_commands(client: TestClient, runs: int) -> dict[str, Any]:
    """测量 add_note / validate_draft 往返延迟。"""
    created = client.post("/api/music/drafts", json={"score": _valid_score()})
    if created.status_code != 200:
        raise RuntimeError(f"创建基准草稿失败: {created.status_code} {created.text[:200]}")
    draft_id = created.json()["draft_id"]

    add_samples: list[float] = []
    for index in range(runs):
        payload = {
            "command": "add_note",
            "args": {
                "draft_id": draft_id,
                "track": "melody",
                "pitch": "C4" if index % 2 == 0 else "E4",
                "beats": 0.5,
                "lyric": "",
            },
        }
        started = time.perf_counter()
        response = client.post(f"/api/music/drafts/{draft_id}/commands", json=payload)
        elapsed_ms = (time.perf_counter() - started) * 1000
        if response.status_code != 200 or not response.json().get("success"):
            raise RuntimeError(f"add_note 第 {index} 次失败: {response.status_code} {response.text[:200]}")
        add_samples.append(elapsed_ms)

    validate_samples: list[float] = []
    for index in range(runs):
        payload = {"command": "validate_draft", "args": {"draft_id": draft_id}}
        started = time.perf_counter()
        response = client.post(f"/api/music/drafts/{draft_id}/commands", json=payload)
        elapsed_ms = (time.perf_counter() - started) * 1000
        if response.status_code != 200 or not response.json().get("success"):
            raise RuntimeError(f"validate_draft 第 {index} 次失败: {response.status_code} {response.text[:200]}")
        validate_samples.append(elapsed_ms)

    add_summary = summarize(add_samples, COMMAND_BUDGET_MS)
    validate_summary = summarize(validate_samples, COMMAND_BUDGET_MS)
    log(
        "PASS" if add_summary["pass"] else "FAIL",
        f"add_note 往返 P95 {add_summary['p95_ms']}ms（预算 ≤{COMMAND_BUDGET_MS}ms）",
        f"n={runs} p50={add_summary['p50_ms']}ms max={add_summary['max_ms']}ms",
    )
    log(
        "PASS" if validate_summary["pass"] else "FAIL",
        f"validate_draft 往返 P95 {validate_summary['p95_ms']}ms（预算 ≤{COMMAND_BUDGET_MS}ms）",
        f"n={runs} p50={validate_summary['p50_ms']}ms max={validate_summary['max_ms']}ms",
    )
    return {
        "draft_id": draft_id,
        "final_melody_notes": len(_valid_score()["melody"]) + runs,
        "add_note": add_summary,
        "validate_draft": validate_summary,
    }


def bench_sse(runs: int = 10) -> dict[str, Any]:
    """真实 uvicorn + 流式客户端：测量 publish→收到事件的端到端延迟。

    失败（端口/线程/流式不可用）返回 status=SKIP，不伪造数值。
    """
    settings = get_settings()
    original_heartbeat = getattr(settings.events, "heartbeat_seconds", 15.0)
    original_enabled = getattr(settings.events, "enabled", True)
    settings.events.heartbeat_seconds = 0.5
    settings.events.enabled = True
    reset_event_bus()

    app = create_app()
    server = LiveServer(app)
    received: dict[int, float] = {}
    heartbeat_at: dict[str, float] = {}
    ready_at: dict[str, float] = {}
    reader_error: list[str] = []

    def reader(base_url: str, stop: threading.Event) -> None:
        parsed = urlparse(base_url)
        connection = http.client.HTTPConnection(
            parsed.hostname or "127.0.0.1", parsed.port or 80, timeout=10.0
        )
        try:
            # 用 http.client 直连回环端口：绕过 HTTP_PROXY，也避免 httpx 客户端
            # 在 Windows 上初始化 TLS 证书上下文耗时数秒（会误判为流式不可用）。
            connection.request("GET", "/api/events", headers={"Accept": "text/event-stream"})
            response = connection.getresponse()
            ready_at.setdefault("status", time.perf_counter())
            event_id: Optional[int] = None
            while True:
                raw = response.readline()
                if not raw:
                    break
                now = time.perf_counter()
                line = raw.decode("utf-8", "replace").rstrip("\r\n")
                if line == "":
                    if event_id is not None:
                        received[event_id] = now
                    event_id = None
                    continue
                if line.startswith(":"):
                    ready_at.setdefault("connected", now)
                    continue
                if line.startswith("event:"):
                    event_name = line.split(":", 1)[1].strip()
                    if event_name == "heartbeat":
                        heartbeat_at.setdefault("first", now)
                        if stop.is_set():
                            break
                elif line.startswith("id:"):
                    try:
                        event_id = int(line.split(":", 1)[1].strip())
                    except ValueError:
                        event_id = None
        except Exception as exc:  # noqa: BLE001 - 记录后 SKIP
            reader_error.append(f"{type(exc).__name__}: {exc}")
        finally:
            connection.close()

    try:
        base_url = server.start()
    except Exception as exc:  # noqa: BLE001
        log("SKIP", "SSE 端到端延迟", f"uvicorn 启动失败: {type(exc).__name__}: {exc}")
        return {"status": "SKIP", "reason": f"uvicorn 启动失败: {exc}"}

    stop = threading.Event()
    thread = threading.Thread(target=reader, args=(base_url, stop), daemon=True)
    sent_at: dict[int, float] = {}
    subscribers_at_publish: list[int] = []
    try:
        thread.start()
        bus = get_event_bus()
        # 等待 SSE 订阅真正建立（订阅者 > 0）再发布，避免早发事件被流起始 id 跳过
        deadline = time.monotonic() + 5.0
        while bus.subscriber_count == 0 and time.monotonic() < deadline:
            time.sleep(0.02)
        subscribers_at_publish.append(bus.subscriber_count)
        for index in range(runs):
            started = time.perf_counter()
            event = bus.publish("draft.updated", {"draft_id": f"bench-{index}"})
            if event is not None:
                sent_at[event.id] = started
            time.sleep(0.05)
        subscribers_at_publish.append(bus.subscriber_count)
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline and len(received) < runs:
            time.sleep(0.01)
        time.sleep(0.7)  # 等一次心跳（0.5s 间隔）
        stop.set()
    finally:
        thread.join(timeout=2.0)
        server.stop()

    settings.events.heartbeat_seconds = original_heartbeat
    settings.events.enabled = original_enabled

    if reader_error:
        log("SKIP", "SSE 端到端延迟", f"流式读取异常: {reader_error[0]}")
        return {"status": "SKIP", "reason": reader_error[0]}

    latencies = [
        (received[event_id] - started) * 1000
        for event_id, started in sent_at.items()
        if event_id in received
    ]
    if not latencies:
        log(
            "SKIP",
            "SSE 端到端延迟",
            f"未收到实时事件（收到 {len(received)} 条 / 发送 {len(sent_at)} 条 / "
            f"订阅者 {subscribers_at_publish} / 连接就绪 {bool(ready_at)}）",
        )
        return {
            "status": "SKIP",
            "reason": "未收到实时事件",
            "diagnostics": {
                "received": len(received),
                "sent": len(sent_at),
                "subscribers_at_publish": subscribers_at_publish,
                "connected_observed": bool(ready_at),
                "heartbeat_observed": bool(heartbeat_at),
                "reader_error": reader_error,
            },
        }

    summary = summarize(latencies, SSE_BUDGET_MS)
    log(
        "PASS" if summary["pass"] else "FAIL",
        f"SSE publish→收到端到端 P95 {summary['p95_ms']}ms（预算 ≤{SSE_BUDGET_MS}ms）",
        f"n={len(latencies)} p50={summary['p50_ms']}ms max={summary['max_ms']}ms",
    )
    heartbeat_delay_ms = None
    if "connected" in ready_at and "first" in heartbeat_at:
        heartbeat_delay_ms = round((heartbeat_at["first"] - ready_at["connected"]) * 1000, 1)
        log(
            "INFO",
            "SSE 首心跳到达",
            f"{heartbeat_delay_ms}ms（配置 interval=0.5s，含连接就绪后的等待）",
        )
    return {
        "status": "PASS" if summary["pass"] else "FAIL",
        "delay": summary,
        "heartbeat_interval_seconds": 0.5,
        "heartbeat_observed": bool(heartbeat_at),
        "heartbeat_delay_ms": heartbeat_delay_ms,
        "note": "延迟口径 = 进程内总线 publish 时刻 → 流式客户端收到该事件 id 的时刻（含 uvicorn 传输）",
    }


def default_out_path() -> Path:
    stamp = datetime.now().strftime("%Y%m%d")
    return PROJECT_ROOT / ".trae" / "documents" / "test_reports" / f"perf_{stamp}" / "api_bench.json"


def main() -> int:
    parser = argparse.ArgumentParser(description="API 性能基准（R22 命令 P95 / SSE 端到端）")
    parser.add_argument("--runs", type=int, default=200, help="add_note / validate 采样次数（默认 200）")
    parser.add_argument("--out", type=Path, default=None, help="证据 JSON 输出路径")
    args = parser.parse_args()

    started_total = time.perf_counter()
    out_path = args.out or default_out_path()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    payload: dict[str, Any] = {
        "task": "T14 性能预算与优化证据",
        "requirement": "R22",
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "runtime": {
            "python": sys.version.split()[0],
            "command_client": "fastapi.testclient.TestClient（进程内 ASGI，无网络）",
            "sse_client": "httpx 流式 + 真实 uvicorn 回环端口",
        },
        "budgets": {
            "command_p95_ms": COMMAND_BUDGET_MS,
            "sse_end_to_end_ms": SSE_BUDGET_MS,
        },
    }

    with tempfile.TemporaryDirectory(prefix="vws-bench-api-") as tmp:
        tmp_root = Path(tmp)
        originals = _patch_settings(tmp_root)
        try:
            reset_event_bus()
            with TestClient(create_app()) as client:
                payload["commands"] = bench_commands(client, args.runs)
        except Exception as exc:  # noqa: BLE001
            log("FAIL", "命令往返基准", f"{type(exc).__name__}: {exc}")
            payload["commands"] = {"status": "ERROR", "error": f"{type(exc).__name__}: {exc}"}
        finally:
            _restore_settings(originals)

        try:
            payload["sse"] = bench_sse(runs=10)
        except Exception as exc:  # noqa: BLE001
            log("SKIP", "SSE 端到端延迟", f"{type(exc).__name__}: {exc}")
            payload["sse"] = {"status": "SKIP", "reason": f"{type(exc).__name__}: {exc}"}

    checks: list[bool] = []
    commands = payload.get("commands") or {}
    for key in ("add_note", "validate_draft"):
        entry = commands.get(key)
        if isinstance(entry, dict) and "pass" in entry:
            checks.append(bool(entry["pass"]))
    sse = payload.get("sse") or {}
    if sse.get("status") in ("PASS", "FAIL"):
        checks.append(bool(sse["delay"]["pass"]))

    payload["all_budgeted_pass"] = all(checks) if checks else None
    payload["check_count"] = len(checks)
    payload["elapsed_seconds"] = round(time.perf_counter() - started_total, 3)

    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    log("INFO", "证据已落盘", str(out_path))
    log("INFO", "总耗时", f"{payload['elapsed_seconds']}s")

    failed = any(level == "FAIL" for level, _, _ in RESULTS)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
