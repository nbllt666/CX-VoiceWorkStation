"""Host / Origin 二次校验（P0-4 残余）用例。

覆盖：
  1. 回环 Host / 测试框架默认 Host 放行；非白名单 Host → 400（不进路由）
  2. 非白名单 Origin → 403；同机不同端口 Origin 放行；`null` Origin → 403
  3. 写接口缺本地 token **只记录不阻断**（人类裁决 C）
  4. `CXO_VWS_ALLOWED_HOSTS` 环境变量可显式放行（反代 / LAN 部署）
"""
from __future__ import annotations

import logging
import os
import sys

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

import workstation.main as main_module  # noqa: E402
from workstation.main import create_app  # noqa: E402


def _client(base_url: str = "http://127.0.0.1:8200") -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=create_app()), base_url=base_url)


@pytest_asyncio.fixture(autouse=True)
def _clear_token_dedup():
    """每个用例重置「缺 token 已记录」去重集合，避免用例间互相吞日志。"""
    main_module._reported_missing_token.clear()
    yield
    main_module._reported_missing_token.clear()


@pytest.mark.asyncio
async def test_loopback_host_allowed():
    async with _client() as client:
        resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "healthy"


@pytest.mark.asyncio
async def test_testclient_default_host_allowed():
    async with _client("http://test") as client:
        resp = await client.get("/health")
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_foreign_host_rejected_before_route():
    """DNS 重绑定：Host 为攻击者域名 → 400，且不进入路由（响应体是守卫文案）。"""
    async with _client() as client:
        resp = await client.get("/health", headers={"host": "evil.example:8200"})
    assert resp.status_code == 400
    assert "Host" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_foreign_origin_rejected():
    async with _client() as client:
        resp = await client.get("/health", headers={"origin": "https://evil.example"})
    assert resp.status_code == 403
    assert "Origin" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_null_origin_rejected():
    """`file://` 页面的 Origin 是字符串 `null`，与 P0-4 移除 `"null"` 的口径一致。"""
    async with _client() as client:
        resp = await client.get("/health", headers={"origin": "null"})
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_same_origin_other_port_rejected():
    """桌面壳同源（Origin == 本次请求的 http://<Host>）放行；同机其它端口不放行。

    只比主机名会放行本机任意端口的页面（其它本地 HTTP 服务可跨源触发写副作用），
    故收紧为「同源或已在 CORS 白名单」。
    """
    async with _client() as client:
        resp = await client.get("/health", headers={"origin": "http://127.0.0.1:9999"})
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_same_origin_allowed():
    async with _client() as client:
        resp = await client.get(
            "/health", headers={"origin": "http://127.0.0.1:8200"}
        )
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_configured_cors_origin_allowed():
    async with _client() as client:
        resp = await client.get(
            "/health", headers={"origin": "http://localhost:5173"}
        )
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_missing_token_logged_but_not_blocked(caplog):
    """裁决 C：写接口缺 token 只记录，请求照常进入业务层（此处 422 是参数校验）。"""
    with caplog.at_level(logging.WARNING, logger="workstation.main"):
        async with _client() as client:
            resp = await client.post("/api/svc/infer", json={})
    assert resp.status_code == 422
    assert any("未携带本地 token" in record.getMessage() for record in caplog.records)


@pytest.mark.asyncio
async def test_env_allowed_hosts(monkeypatch):
    monkeypatch.setenv("CXO_VWS_ALLOWED_HOSTS", "vws.internal, 192.168.1.9")
    async with _client() as client:
        resp = await client.get("/health", headers={"host": "vws.internal:8200"})
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_ipv6_host_allowed():
    async with _client() as client:
        resp = await client.get("/health", headers={"host": "[::1]:8200"})
    assert resp.status_code == 200
