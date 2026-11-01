"""测试辅助：后台线程启动真实 uvicorn 服务（SSE 流式与 stdio 子进程测试专用）。

`httpx.ASGITransport` 会缓冲完整响应体（不支持流式），因此 SSE 类断言必须走真实
HTTP；stdio 子进程测试也需要一个真实的 `POST /call` 后端。

注意：`lifespan="off"` 显式关闭启动钩子——避免测试触发真实 `data/music/drafts`
的草稿水合/TTL 清扫（测试目录已由调用方 monkeypatch 隔离）。
"""
from __future__ import annotations

import socket
import threading
import time
from typing import Optional

import uvicorn


def pick_free_port() -> int:
    """申请一个空闲回环端口。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


class LiveServer:
    """uvicorn 后台线程服务（`start()` 返回基址，`stop()` 优雅关闭）。"""

    def __init__(self, app, host: str = "127.0.0.1"):
        self._app = app
        self._host = host
        self._port = pick_free_port()
        self._server: Optional[uvicorn.Server] = None
        self._thread: Optional[threading.Thread] = None

    @property
    def base_url(self) -> str:
        return f"http://{self._host}:{self._port}"

    def start(self, timeout: float = 10.0) -> str:
        config = uvicorn.Config(
            self._app,
            host=self._host,
            port=self._port,
            log_level="warning",
            lifespan="off",
        )
        self._server = uvicorn.Server(config)
        self._thread = threading.Thread(target=self._server.run, daemon=True)
        self._thread.start()
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if getattr(self._server, "started", False):
                return self.base_url
            if not self._thread.is_alive():
                break
            time.sleep(0.05)
        raise RuntimeError("测试用 uvicorn 服务启动超时")

    def stop(self, timeout: float = 10.0) -> None:
        if self._server is not None:
            self._server.should_exit = True
        if self._thread is not None:
            self._thread.join(timeout=timeout)
        self._server = None
        self._thread = None
