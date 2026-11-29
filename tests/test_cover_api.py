"""
翻唱音域分析异步任务端点单测（14#D-1：进度上报与取消）

覆盖：
- POST /api/cover/analyze?async=1 → 202 {status:"accepted", task_id}
- GET  /api/cover/analyze/{task_id} → 轮询到 success，且 result 与同步响应同形
- DELETE /api/cover/analyze/{task_id} → cancelled 且不返回 result（幂等返回现状）
- 并发上限 2：第 3 个任务 → 429 可读错误
- 未知/非法 task_id → 404（GET 与 DELETE）
- 异步失败态：错误文案与同步分支同口径（分离引擎 503 文案含 setup 指引）
- 同步契约反证：不传 async 时响应体无 task_id/status=accepted（异步标志被忽略必失败）
"""
from __future__ import annotations

import asyncio

import numpy as np
import pytest
import pytest_asyncio
import soundfile as sf
from httpx import ASGITransport, AsyncClient

import workstation.api.cover as cover_api
from workstation.config import get_settings
from workstation.main import create_app
from workstation.services.vocal_analysis import VoiceProfile
from workstation.services.vocal_separator import SeparationError

_POLL_TIMEOUT_SECONDS = 30.0
_POLL_INTERVAL_SECONDS = 0.05


@pytest_asyncio.fixture
async def client(tmp_path, monkeypatch):
    """隔离 API 测试环境：input/训练数据/缓存目录 + 任务注册表均重置。"""
    settings = get_settings()
    input_dir = tmp_path / "input"
    input_dir.mkdir(parents=True)
    training_dir = tmp_path / "training"
    (training_dir / "raw").mkdir(parents=True)
    monkeypatch.setattr(settings.audio_upload, "input_dir", str(input_dir))
    monkeypatch.setattr(settings.cover_analysis, "training_data_dir", str(training_dir))
    monkeypatch.setattr(
        settings.cover_analysis, "voice_profiles_dir", str(tmp_path / "voice_profiles")
    )
    # 注册表隔离：模块级共享，用例之间不得互相看到任务
    monkeypatch.setattr(cover_api, "_ANALYZE_TASKS", {})

    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c, input_dir
    # 收尾：取消仍在跑的后台任务，避免 pending task 告警泄漏到下一个用例
    for record in cover_api._ANALYZE_TASKS.values():
        if record.handle is not None and not record.handle.done():
            record.handle.cancel()
    await asyncio.sleep(0)


def _write_sine(path, freq_hz: float = 440.0, seconds: float = 2.0, sr: int = 22050) -> str:
    t = np.arange(int(seconds * sr)) / sr
    sf.write(str(path), (0.4 * np.sin(2.0 * np.pi * freq_hz * t)).astype(np.float32), sr)
    return str(path)


def _write_silence(path, seconds: float = 1.0, sr: int = 22050) -> str:
    sf.write(str(path), np.zeros(int(seconds * sr), dtype=np.float32), sr)
    return str(path)


def _fake_profile() -> VoiceProfile:
    return VoiceProfile(
        f0_median_hz=440.0,
        f0_median_midi=69.0,
        range_low_midi=67.0,
        range_high_midi=71.0,
        range_span_semitones=4.0,
        voiced_ratio=0.9,
    )


async def _poll_until_terminal(c: AsyncClient, task_id: str) -> dict:
    """轮询任务直到终态（success/failed/cancelled），返回最后一次响应体。"""
    deadline = asyncio.get_running_loop().time() + _POLL_TIMEOUT_SECONDS
    last: dict = {}
    while asyncio.get_running_loop().time() < deadline:
        resp = await c.get(f"/api/cover/analyze/{task_id}")
        assert resp.status_code == 200, resp.text
        last = resp.json()
        if last["status"] in ("success", "failed", "cancelled"):
            return last
        await asyncio.sleep(_POLL_INTERVAL_SECONDS)
    raise AssertionError(f"任务未在 {_POLL_TIMEOUT_SECONDS}s 内进入终态: {last}")


# ---------------------------------------------------------------------------
# 202 提交 + success 轮询
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_async_submit_returns_202(client):
    """?async=1 → 202 + {status:accepted, task_id}（同步分支不会返回这两个字段）。"""
    c, input_dir = client
    audio = _write_sine(input_dir / "a4.wav")
    resp = await c.post("/api/cover/analyze?async=1", json={"audio_path": audio})
    assert resp.status_code == 202, resp.text
    body = resp.json()
    assert body["status"] == "accepted"
    assert len(body["task_id"]) == 32
    assert await _poll_until_terminal(c, body["task_id"]) is not None


@pytest.mark.asyncio
async def test_async_success_result_matches_sync_shape(client):
    """异步 success 的 result 与同步响应同形（键集合与 profile 数值一致）。"""
    c, input_dir = client
    audio = _write_sine(input_dir / "a4.wav", freq_hz=440.0)

    sync_resp = await c.post("/api/cover/analyze", json={"audio_path": audio})
    assert sync_resp.status_code == 200, sync_resp.text
    sync_body = sync_resp.json()

    submit = await c.post("/api/cover/analyze?async=1", json={"audio_path": audio})
    assert submit.status_code == 202, submit.text
    task = await _poll_until_terminal(c, submit.json()["task_id"])

    assert task["status"] == "success"
    assert task["stage"] == "done"
    assert task["progress"] == 100
    assert "error" not in task
    result = task["result"]
    assert set(result.keys()) == set(sync_body.keys())
    assert result["audio_path"] == sync_body["audio_path"]
    assert result["separation_used"] == sync_body["separation_used"]
    assert set(result["profile"].keys()) == set(sync_body["profile"].keys())
    assert abs(result["profile"]["f0_median_midi"] - 69.0) <= 0.5
    assert abs(result["profile"]["f0_median_midi"] - sync_body["profile"]["f0_median_midi"]) < 1e-9


@pytest.mark.asyncio
async def test_async_progress_only_real_boundaries(client):
    """轮询期间观察到的 progress 只能是真实边界值（10/55/85/95/100 子集）。"""
    c, input_dir = client
    audio = _write_sine(input_dir / "a4.wav")
    submit = await c.post("/api/cover/analyze?async=1", json={"audio_path": audio})
    task_id = submit.json()["task_id"]

    seen_progress: set[int] = set()
    seen_stages: set[str] = set()
    deadline = asyncio.get_running_loop().time() + _POLL_TIMEOUT_SECONDS
    while asyncio.get_running_loop().time() < deadline:
        body = (await c.get(f"/api/cover/analyze/{task_id}")).json()
        seen_progress.add(body["progress"])
        seen_stages.add(body["stage"])
        if body["status"] in ("success", "failed", "cancelled"):
            assert body["progress"] == 100
            break
        await asyncio.sleep(_POLL_INTERVAL_SECONDS)

    assert seen_progress <= {10, 55, 85, 95, 100}
    assert seen_stages <= {"validating", "separating", "analyzing", "advising", "done"}


# ---------------------------------------------------------------------------
# 取消
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_cancel_marks_cancelled_without_result(client, monkeypatch):
    """DELETE → cancelled；再 GET 仍为 cancelled 且不含 result（不交付结果）。"""
    c, input_dir = client
    audio = _write_sine(input_dir / "a4.wav")
    gate = asyncio.Event()

    async def slow_analyze(audio_path, separator, f0_confidence=0.6, on_stage=None):
        if on_stage is not None:
            on_stage("analyzing")
        await gate.wait()
        return _fake_profile(), False

    monkeypatch.setattr(cover_api, "analyze_with_separation", slow_analyze)

    submit = await c.post("/api/cover/analyze?async=1", json={"audio_path": audio})
    assert submit.status_code == 202, submit.text
    task_id = submit.json()["task_id"]

    cancel = await c.delete(f"/api/cover/analyze/{task_id}")
    assert cancel.status_code == 200, cancel.text
    cancelled = cancel.json()
    assert cancelled["status"] == "cancelled"
    assert "result" not in cancelled
    assert "error" not in cancelled

    state = (await c.get(f"/api/cover/analyze/{task_id}")).json()
    assert state["status"] == "cancelled"
    assert "result" not in state

    # 幂等：再次取消返回现状，不复活任务
    again = await c.delete(f"/api/cover/analyze/{task_id}")
    assert again.status_code == 200
    assert again.json()["status"] == "cancelled"

    gate.set()
    await asyncio.sleep(0)


# ---------------------------------------------------------------------------
# 资源上限
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_concurrency_limit_returns_429(client, monkeypatch):
    """并发上限 2：第 3 个任务 429（可读错误），并在释放后恢复受理。"""
    c, input_dir = client
    audio = _write_sine(input_dir / "a4.wav")
    gate = asyncio.Event()

    async def slow_analyze(audio_path, separator, f0_confidence=0.6, on_stage=None):
        await gate.wait()
        return _fake_profile(), False

    monkeypatch.setattr(cover_api, "analyze_with_separation", slow_analyze)

    first = await c.post("/api/cover/analyze?async=1", json={"audio_path": audio})
    second = await c.post("/api/cover/analyze?async=1", json={"audio_path": audio})
    assert first.status_code == 202 and second.status_code == 202

    third = await c.post("/api/cover/analyze?async=1", json={"audio_path": audio})
    assert third.status_code == 429, third.text
    assert "并发上限" in third.json()["detail"]

    # 放行两个任务 → 槽位释放后重新受理
    gate.set()
    await _poll_until_terminal(c, first.json()["task_id"])
    await _poll_until_terminal(c, second.json()["task_id"])
    fourth = await c.post("/api/cover/analyze?async=1", json={"audio_path": audio})
    assert fourth.status_code == 202, fourth.text
    await _poll_until_terminal(c, fourth.json()["task_id"])


# ---------------------------------------------------------------------------
# 404 / 失败态
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_unknown_task_returns_404(client):
    """未知或非法 task_id → 404（GET 与 DELETE 同口径）。"""
    c, _input_dir = client
    assert (await c.get("/api/cover/analyze/" + "0" * 32)).status_code == 404
    assert (await c.get("/api/cover/analyze/not-a-task")).status_code == 404
    assert (await c.delete("/api/cover/analyze/" + "0" * 32)).status_code == 404


@pytest.mark.asyncio
async def test_async_failure_reports_readable_error(client, monkeypatch):
    """分离引擎错误 → 任务 failed，error 与同步 503 文案同口径（含 setup 指引）。"""
    c, input_dir = client
    audio = _write_silence(input_dir / "silence.wav")

    class _StubSeparator:
        def __init__(self, config=None):
            pass

        async def separate_vocal_accompaniment(self, audio_path):
            raise SeparationError("demucs", "引擎目录不存在: engines/demucs")

    monkeypatch.setattr(cover_api, "VocalSeparator", _StubSeparator)

    submit = await c.post("/api/cover/analyze?async=1", json={"audio_path": audio})
    assert submit.status_code == 202, submit.text
    task = await _poll_until_terminal(c, submit.json()["task_id"])

    assert task["status"] == "failed"
    assert "setup_separation.py" in task["error"]
    assert "result" not in task


# ---------------------------------------------------------------------------
# 同步契约反证
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_sync_mode_still_returns_legacy_body(client):
    """不传 async → 200 且响应体无 task_id / accepted（异步分支若误触发必失败）。"""
    c, input_dir = client
    audio = _write_sine(input_dir / "a4.wav")
    resp = await c.post("/api/cover/analyze", json={"audio_path": audio})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "success"
    assert "task_id" not in body
    assert "progress" not in body
    assert set(body.keys()) == {"status", "audio_path", "separation_used", "profile"}
