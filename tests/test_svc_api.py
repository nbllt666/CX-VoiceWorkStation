"""Task 5「统一 SVC API」测试（/api/svc/* 与旧 /api/sovits-svc/* 兼容别名）。

覆盖：
- GET  /api/svc/engines：三引擎固定顺序、ready/reasons/install_hint/sdk_version
- GET  /api/svc/engines/{id}/models：模型列表；未知引擎 400
- POST /api/svc/infer：缺省默认引擎、显式引擎、错误码映射（400/502/503/504）
- GET  /api/svc/diagnostics：进程内环形缓冲（容量 20，含 engine/耗时/退出码/时间）
- 旧别名 /api/sovits-svc/{infer,models}：路径与响应形状不变（infer 不含 engine）
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.config import get_settings  # noqa: E402
from workstation.main import create_app  # noqa: E402
from workstation.services.svc import registry  # noqa: E402
from workstation.services.svc.base import (  # noqa: E402
    ENGINE_IDS,
    SvcError,
    SvcReadiness,
    SvcResult,
)

_MODEL = {
    "name": "speaker_a",
    "path": "models/speaker_a",
    "created": 1700000000.0,
    "g_model": "models/speaker_a/G_1000.pth",
    "d_model": "models/speaker_a/D_1000.pth",
}


class _FakeEngine:
    """最小引擎替身：满足 registry.infer 的调用面。"""

    kind = "trained"

    def __init__(self, engine_id: str = "sovits_svc", *, error: SvcError | None = None):
        self.id = engine_id
        self.display_name = engine_id
        self._error = error

    async def probe(self) -> SvcReadiness:
        return SvcReadiness(
            id=self.id, name=self.display_name, kind=self.kind, ready=True, models_count=1
        )

    async def list_models(self) -> list[dict]:
        return [dict(_MODEL)]

    async def infer(self, request):
        if self._error is not None:
            raise self._error
        return SvcResult(
            status="success",
            output_filename="converted_demo.wav",
            audio_url="/api/audio-files/svc-results/converted_demo.wav",
            engine=self.id,
        )


def _patch_resolve(monkeypatch, *, errors: dict[str, SvcError] | None = None):
    """桩替 resolve_engine：未知 id 抛 400，其余返回可指定错误的替身。"""
    errors = errors or {}

    def fake_resolve(engine_id=None, *, settings=None):
        resolved = (engine_id or "").strip() or "sovits_svc"
        if resolved not in ENGINE_IDS:
            raise SvcError(
                "SVC_ENGINE_UNKNOWN",
                f"未知 SVC 引擎: {resolved}",
                details={"engine": resolved, "available": list(ENGINE_IDS)},
            )
        return _FakeEngine(resolved, error=errors.get(resolved))

    monkeypatch.setattr(registry, "resolve_engine", fake_resolve)


@pytest.fixture(autouse=True)
def _clear_diagnostics():
    registry.clear_diagnostics()
    yield
    registry.clear_diagnostics()


@pytest.fixture(autouse=True)
def _isolated_audio_root(tmp_path, monkeypatch):
    """输入白名单根隔离到 tmp（data 根 = tmp_path/input 的父目录）。

    N-2 收口后 `/api/svc/infer` 在入口做 fail-closed 校验（文件必须存在），
    因此测试不得再传「不存在的 data/input/a.wav」字样路径。
    """
    input_dir = tmp_path / "input"
    input_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(get_settings().audio_upload, "input_dir", str(input_dir))
    return input_dir


def _audio_file(name: str = "a.wav") -> str:
    """在当前白名单根内写一个真实音频文件，返回其路径。"""
    input_dir = Path(get_settings().audio_upload.input_dir)
    input_dir.mkdir(parents=True, exist_ok=True)
    target = input_dir / name
    target.write_bytes(b"RIFFfake")
    return str(target)


@pytest_asyncio.fixture
async def client():
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac


@pytest.mark.asyncio
async def test_engines_returns_three_in_fixed_order(client, monkeypatch):
    items = [
        SvcReadiness(
            id="sovits_svc",
            name="So-VITS-SVC",
            kind="trained",
            ready=True,
            models_count=2,
            sdk_version="1.0",
        ),
        SvcReadiness(
            id="seedvc",
            name="Seed-VC",
            kind="zero_shot",
            ready=False,
            reasons=["未找到引擎清单"],
            install_hint="python tools/install_svc_engine.py --engine seedvc",
        ),
        SvcReadiness(id="yingmusic", name="YingMusic-SVC", kind="zero_shot", ready=False),
    ]

    async def fake_list(*, settings=None):
        return items

    monkeypatch.setattr(registry, "list_engines", fake_list)

    resp = await client.get("/api/svc/engines")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "success"
    assert body["default_engine"] == "sovits_svc"
    assert [item["id"] for item in body["engines"]] == list(ENGINE_IDS)
    assert body["engines"][0]["ready"] is True
    assert body["engines"][0]["sdk_version"] == "1.0"
    assert body["engines"][1]["ready"] is False
    assert body["engines"][1]["reasons"] == ["未找到引擎清单"]
    assert "install_svc_engine.py" in body["engines"][1]["install_hint"]
    assert set(body["engines"][2]) == {
        "id",
        "name",
        "kind",
        "ready",
        "reasons",
        "models_count",
        "install_hint",
        "sdk_version",
    }


@pytest.mark.asyncio
async def test_engine_models_success_and_unknown_engine_400(client, monkeypatch):
    _patch_resolve(monkeypatch)

    resp = await client.get("/api/svc/engines/sovits_svc/models")
    assert resp.status_code == 200
    body = resp.json()
    assert body["engine"] == "sovits_svc"
    assert body["models"] == [_MODEL]

    resp = await client.get("/api/svc/engines/nope/models")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "SVC_ENGINE_UNKNOWN"


@pytest.mark.asyncio
async def test_infer_uses_default_and_selected_engine(client, monkeypatch):
    _patch_resolve(monkeypatch)

    resp = await client.post("/api/svc/infer", json={"audio_path": _audio_file()})
    assert resp.status_code == 200
    body = resp.json()
    assert body == {
        "status": "success",
        "output_filename": "converted_demo.wav",
        "audio_url": "/api/audio-files/svc-results/converted_demo.wav",
        "engine": "sovits_svc",
    }

    resp = await client.post(
        "/api/svc/infer",
        json={
            "engine": "seedvc",
            "audio_path": _audio_file(),
            "voice_ref_id": "vr_1",
            "engine_params": {"diffusion_steps": 10},
        },
    )
    assert resp.status_code == 200
    assert resp.json()["engine"] == "seedvc"


@pytest.mark.asyncio
async def test_infer_rejects_audio_path_outside_whitelist(client, monkeypatch):
    """N-2：白名单外 audio_path → 400 + SVC_AUDIO_PATH_INVALID（不进入引擎）。"""
    _patch_resolve(monkeypatch)
    # 白名单根 = input_dir 的父目录（fixture 下即 tmp_path）；用标准库文件构造确定越界
    outside = Path(os.__file__).resolve()
    assert outside.is_file()

    resp = await client.post("/api/svc/infer", json={"audio_path": str(outside)})
    assert resp.status_code == 400
    detail = resp.json()["detail"]
    assert detail["code"] == "SVC_AUDIO_PATH_INVALID"
    assert "白名单" in detail["message"]


@pytest.mark.asyncio
async def test_infer_injects_allowed_audio_root_and_absolute_path(client, monkeypatch):
    """N-2：合法请求必须携带 allowed_audio_root（data 根）与 resolve 后的绝对路径。"""
    captured: list = []

    class _CapturingEngine(_FakeEngine):
        async def infer(self, request):
            captured.append(request)
            return await super().infer(request)

    def fake_resolve(engine_id=None, *, settings=None):
        return _CapturingEngine((engine_id or "").strip() or "sovits_svc")

    monkeypatch.setattr(registry, "resolve_engine", fake_resolve)

    audio = _audio_file("inject.wav")
    resp = await client.post("/api/svc/infer", json={"audio_path": audio})
    assert resp.status_code == 200

    request = captured[-1]
    expected_root = Path(get_settings().audio_upload.input_dir).resolve().parent
    assert request.allowed_audio_root == str(expected_root)
    assert request.audio_path == str(Path(audio).resolve())
    assert Path(request.audio_path).is_relative_to(expected_root)


@pytest.mark.asyncio
async def test_infer_unknown_engine_400(client):
    resp = await client.post(
        "/api/svc/infer", json={"engine": "nope", "audio_path": _audio_file()}
    )
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "SVC_ENGINE_UNKNOWN"


@pytest.mark.asyncio
async def test_infer_error_status_mapping(client, monkeypatch):
    _patch_resolve(
        monkeypatch,
        errors={
            "seedvc": SvcError("SVC_ENGINE_NOT_READY", "Seed-VC 引擎未就绪", details={"engine": "seedvc"}),
            "yingmusic": SvcError("SVC_INFER_TIMEOUT", "推理超时", details={"engine": "yingmusic"}),
        },
    )

    resp = await client.post(
        "/api/svc/infer", json={"engine": "seedvc", "audio_path": _audio_file()}
    )
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "SVC_ENGINE_NOT_READY"

    resp = await client.post(
        "/api/svc/infer", json={"engine": "yingmusic", "audio_path": _audio_file()}
    )
    assert resp.status_code == 504
    assert resp.json()["detail"]["code"] == "SVC_INFER_TIMEOUT"

    # 未预期异常由注册表收敛为 502
    class _BoomEngine(_FakeEngine):
        async def infer(self, request):
            raise RuntimeError("引擎进程崩溃")

    def fake_resolve(engine_id=None, *, settings=None):
        return _BoomEngine("sovits_svc")

    monkeypatch.setattr(registry, "resolve_engine", fake_resolve)
    resp = await client.post("/api/svc/infer", json={"audio_path": _audio_file()})
    assert resp.status_code == 502
    assert resp.json()["detail"]["code"] == "SVC_INFER_FAILED"


@pytest.mark.asyncio
async def test_diagnostics_ring_buffer_capacity_and_fields(client, monkeypatch):
    _patch_resolve(monkeypatch)

    for index in range(25):
        resp = await client.post(
            "/api/svc/infer",
            json={"audio_path": _audio_file(f"{index}.wav")},
        )
        assert resp.status_code == 200

    resp = await client.get("/api/svc/diagnostics")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "success"
    assert body["capacity"] == 20
    assert body["count"] == 20
    assert len(body["items"]) == 20
    item = body["items"][-1]
    assert set(item) == {
        "engine",
        "status",
        "elapsed_ms",
        "returncode",
        "error_code",
        "output_filename",
        "finished_at",
    }
    assert item["engine"] == "sovits_svc"
    assert item["status"] == "success"
    assert item["returncode"] == 0
    assert item["output_filename"] == "converted_demo.wav"
    assert item["finished_at"]


@pytest.mark.asyncio
async def test_diagnostics_records_failure_code(client, monkeypatch):
    _patch_resolve(
        monkeypatch,
        errors={"seedvc": SvcError("SVC_ENGINE_NOT_READY", "未就绪", details={"engine": "seedvc"})},
    )
    resp = await client.post(
        "/api/svc/infer", json={"engine": "seedvc", "audio_path": _audio_file()}
    )
    assert resp.status_code == 503

    item = (await client.get("/api/svc/diagnostics")).json()["items"][-1]
    assert item["engine"] == "seedvc"
    assert item["status"] == "failed"
    assert item["error_code"] == "SVC_ENGINE_NOT_READY"


@pytest.mark.asyncio
async def test_legacy_alias_paths_keep_response_shape(client, monkeypatch):
    _patch_resolve(monkeypatch, errors={"sovits_svc": None})

    resp = await client.post(
        "/api/sovits-svc/infer",
        json={"audio_path": "data/input/a.wav", "speaker_id": 0, "transpose": 1},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body == {
        "status": "success",
        "output_filename": "converted_demo.wav",
        "audio_url": "/api/audio-files/svc-results/converted_demo.wav",
    }
    assert "engine" not in body

    resp = await client.get("/api/sovits-svc/models")
    assert resp.status_code == 200
    payload = resp.json()
    assert payload["status"] == "success"
    assert payload["models"] == [_MODEL]
    assert set(payload["models"][0]) == {"name", "path", "created", "g_model", "d_model"}


@pytest.mark.asyncio
async def test_legacy_infer_engine_not_ready_uses_mapped_status(client, monkeypatch):
    """旧端点错误也按统一错误码映射（兼容别名等价 engine=sovits_svc）。"""
    _patch_resolve(
        monkeypatch,
        errors={"sovits_svc": SvcError("SVC_ENGINE_NOT_READY", "So-VITS-SVC 引擎未就绪")},
    )
    resp = await client.post(
        "/api/sovits-svc/infer", json={"audio_path": "data/input/a.wav"}
    )
    assert resp.status_code == 503
    assert "未就绪" in resp.json()["detail"]
