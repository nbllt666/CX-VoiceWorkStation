"""MCP stdio 传输（官方 `mcp` SDK 主路径 / 手写 JSON-RPC 兜底）。

使用方式（stdio 客户端把它作为 command 启动即可）：
    .venv\\Scripts\\python.exe -u -m workstation.mcp.stdio_server

要点：
- 优先使用官方 `mcp` SDK（`import mcp.server.stdio` 成功才走 SDK）；
  SDK 缺失或装配失败 → 自动降级为手写逐行 JSON-RPC 兜底（本环境实测 SDK 未安装）。
- 业务调用桥接本机 `POST http://127.0.0.1:8200/call`（`/call` 为注册表全量分发，
  因此 stdio 可达全部 18 工具；独立进程与 HTTP 服务共享同一份草稿/流水线状态）。
- 启动时做一次轻量健康检查（GET /health）；后端不可达时 `tools/call` 返回可读错误
  （isError=true，而非静默失败）。
- stdout 只输出协议消息（每行一个 JSON-RPC 对象）；日志全部写 stderr。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
import urllib.error
import urllib.request
from typing import Any, Optional, TextIO

from workstation.config import get_settings
from workstation.mcp.server import (
    McpServer,
    parse_error_response,
)

logger = logging.getLogger(__name__)

_ENV_BASE_URL = "CXO_VWS_BASE_URL"
_DEFAULT_TIMEOUT = 300.0  # 重任务（合成/推理）与 api_timeout 300s 对齐

# 回环地址不走系统代理（桥接本机服务，代理会导致 502/连接失败）
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

_SDK_IMPORT_ERROR: Optional[BaseException] = None


def sdk_available() -> bool:
    """官方 mcp SDK 是否可用（import 成功即视为可用，结果缓存）。"""
    global _SDK_IMPORT_ERROR
    try:
        import mcp.server.stdio  # noqa: F401 - 仅探测可用性
        import mcp.server.lowlevel  # noqa: F401
    except BaseException as exc:  # ImportError 或 SDK 自身依赖错误
        _SDK_IMPORT_ERROR = exc
        return False
    return True


def select_transport(prefer_sdk: bool = True) -> str:
    """选择传输实现："sdk" 或 "fallback"（SDK 可用性可被注入替换，便于测试）。"""
    if prefer_sdk and sdk_available():
        return "sdk"
    return "fallback"


def resolve_base_url() -> str:
    """本机后端基址：CXO_VWS_BASE_URL 优先，否则按配置 host/port 推导。"""
    env_value = os.environ.get(_ENV_BASE_URL, "").strip()
    if env_value:
        return env_value.rstrip("/")
    settings = get_settings()
    host = getattr(settings.server, "host", "127.0.0.1") or "127.0.0.1"
    port = getattr(settings.server, "port", 8200) or 8200
    return f"http://{host}:{port}"


# ---------------------------------------------------------------------------
# HTTP 桥（业务调用 → 本机 POST /call）
# ---------------------------------------------------------------------------


class HttpToolBridge:
    """把 MCP tools/call 桥接到本机 `POST /call`（全量分发，与 HTTP 服务共享状态）。

    Args:
        base_url: 后端基址（缺省经 env / config 解析）
        timeout: 单次调用超时（秒）
    """

    def __init__(self, base_url: Optional[str] = None, timeout: float = _DEFAULT_TIMEOUT):
        self.base_url = (base_url or resolve_base_url()).rstrip("/")
        self.timeout = timeout

    # -- 健康检查 ------------------------------------------------------------

    def health_check(self) -> tuple[bool, str]:
        """轻量连通性检查（GET /health）；返回 (可达, 可读说明)。"""
        url = f"{self.base_url}/health"
        try:
            with _OPENER.open(url, timeout=3.0) as response:
                payload = response.read().decode("utf-8", errors="replace")
            return True, payload
        except urllib.error.HTTPError as exc:
            # 端点存在但状态非 2xx：视为可达（服务在运行）
            return True, f"HTTP {exc.code}: {exc.reason}"
        except (urllib.error.URLError, OSError, ValueError) as exc:
            return False, _unreachable_message(self.base_url, exc)

    # -- 工具调用 ------------------------------------------------------------

    def _post_call(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        url = f"{self.base_url}/call"
        body = json.dumps({"tool": name, "arguments": arguments}, ensure_ascii=False).encode(
            "utf-8"
        )
        request = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with _OPENER.open(request, timeout=self.timeout) as response:
                raw = response.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            return {
                "success": False,
                "error": f"后端返回 HTTP {exc.code}: {exc.reason}（{url}）",
            }
        except (urllib.error.URLError, OSError, ValueError) as exc:
            logger.warning("stdio 桥接后端失败: %s (%s)", url, exc)
            return {"success": False, "error": _unreachable_message(self.base_url, exc)}
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as exc:
            return {"success": False, "error": f"后端响应不是合法 JSON: {exc}"}
        if not isinstance(payload, dict):
            return {"success": False, "error": "后端响应不是 JSON 对象"}
        return payload

    async def __call__(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        """异步桥接（urllib 同步请求放线程池，不阻塞 stdio 事件循环）。"""
        return await asyncio.to_thread(self._post_call, name, arguments)

    async def acall(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        """显式异步入口（等价 `await bridge(...)`）。"""
        return await self(name, arguments)


def _unreachable_message(base_url: str, exc: BaseException) -> str:
    return (
        f"VoiceWorkStation 后端未启动或不可达（{base_url}/call）：{type(exc).__name__}: {exc}；"
        "请先启动 8200 端口服务（start.bat），或设置 CXO_VWS_BASE_URL 指向已运行实例"
    )


# ---------------------------------------------------------------------------
# 手写 JSON-RPC 兜底
# ---------------------------------------------------------------------------


def _dump(response: Any) -> str:
    """序列化为单行 JSON-RPC 文本（stdout 只允许出现这种行）。"""
    return json.dumps(response, ensure_ascii=False, separators=(",", ":"), default=str)


async def handle_line(line: str, server: McpServer) -> Optional[str]:
    """处理一行 stdin 输入，返回应写回 stdout 的行（通知返回 None）。

    Args:
        line: 一行原始输入（可含行尾换行）
        server: MCP 分发器（工具调用经注入的桥）

    Returns:
        单行 JSON-RPC 响应字符串；空行/通知返回 None
    """
    text = line.strip()
    if not text:
        return None
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        return _dump(parse_error_response(str(exc)))

    response = await server.handle_payload(payload)
    if response is None:
        return None
    return _dump(response)


def run_fallback(
    server: Optional[McpServer] = None,
    stdin: Optional[TextIO] = None,
    stdout: Optional[TextIO] = None,
) -> int:
    """手写 JSON-RPC 兜底主循环（同步读 stdin，逐行处理；日志走 stderr）。"""
    server = server or McpServer(tool_caller=HttpToolBridge())
    stdin = stdin if stdin is not None else sys.stdin
    stdout = stdout if stdout is not None else sys.stdout
    loop = asyncio.new_event_loop()
    try:
        while True:
            line = stdin.readline()
            if not line:
                break
            response = loop.run_until_complete(handle_line(line, server))
            if response is None:
                continue
            try:
                stdout.write(response + "\n")
                stdout.flush()
            except (BrokenPipeError, OSError):
                logger.warning("stdout 已关闭，stdio 传输退出")
                break
    finally:
        loop.close()
    return 0


# ---------------------------------------------------------------------------
# 官方 SDK 主路径
# ---------------------------------------------------------------------------


async def _run_sdk_server(server: McpServer) -> None:
    """官方 mcp SDK 装配（low-level Server + stdio_server）。"""
    import mcp.types as types  # noqa: WPS433 - 延迟导入，缺失时由调用方降级
    from mcp.server.lowlevel import Server
    from mcp.server.stdio import stdio_server

    sdk_server = Server("cxo-voiceworkstation")

    @sdk_server.list_tools()
    async def list_tools() -> list[Any]:
        tools_payload = (await server.handle_payload({"id": 1, "method": "tools/list"})).get(
            "result", {}
        )
        return [
            types.Tool(
                name=tool["name"],
                description=tool.get("description", ""),
                inputSchema=tool.get("inputSchema", {"type": "object"}),
            )
            for tool in tools_payload.get("tools", [])
        ]

    @sdk_server.call_tool()
    async def call_tool(name: str, arguments: dict[str, Any] | None) -> list[Any]:
        arguments = arguments or {}
        response = await server.handle_payload(
            {"id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}}
        )
        result = response.get("result", {})
        text = result.get("content", [{}])[0].get("text", "")
        return [types.TextContent(type="text", text=text)]

    @sdk_server.list_prompts()
    async def list_prompts() -> list[Any]:
        payload = (await server.handle_payload({"id": 1, "method": "prompts/list"}))["result"]
        return [
            types.Prompt(
                name=prompt["name"],
                description=prompt.get("description", ""),
                arguments=[
                    types.PromptArgument(
                        name=arg["name"],
                        description=arg.get("description", ""),
                        required=bool(arg.get("required", False)),
                    )
                    for arg in prompt.get("arguments", [])
                ],
            )
            for prompt in payload.get("prompts", [])
        ]

    @sdk_server.get_prompt()
    async def get_prompt(name: str, arguments: dict[str, str] | None) -> Any:
        response = await server.handle_payload(
            {"id": 1, "method": "prompts/get", "params": {"name": name, "arguments": arguments or {}}}
        )
        text = response["result"]["messages"][0]["content"]["text"]
        return types.GetPromptResult(
            description=response["result"].get("description", ""),
            messages=[types.PromptMessage(role="user", content=types.TextContent(type="text", text=text))],
        )

    @sdk_server.list_resources()
    async def list_resources() -> list[Any]:
        payload = (await server.handle_payload({"id": 1, "method": "resources/list"}))["result"]
        return [
            types.Resource(
                uri=item["uri"],
                name=item.get("name", ""),
                description=item.get("description", ""),
                mimeType=item.get("mimeType", "application/json"),
            )
            for item in payload.get("resources", [])
        ]

    @sdk_server.read_resource()
    async def read_resource(uri: str) -> Any:
        response = await server.handle_payload(
            {"id": 1, "method": "resources/read", "params": {"uri": str(uri)}}
        )
        content = response["result"]["contents"][0]
        return content.get("text", "")

    async with stdio_server() as (read_stream, write_stream):
        await sdk_server.run(read_stream, write_stream, sdk_server.create_initialization_options())


def run_sdk(server: McpServer) -> int:
    """SDK 主路径入口；任何装配失败都降级为手写兜底（不向调用方抛错）。"""
    try:
        asyncio.run(_run_sdk_server(server))
        return 0
    except Exception as exc:
        logger.warning("官方 mcp SDK 装配/运行失败，降级为手写 JSON-RPC 兜底: %s", exc)
        return run_fallback(server)


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------


def _configure_logging() -> None:
    """日志一律 stderr（stdout 只允许协议消息）。"""
    logging.basicConfig(
        stream=sys.stderr,
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="CX-O VoiceWorkStation MCP stdio 服务器")
    parser.add_argument(
        "--no-sdk", action="store_true", help="强制使用手写 JSON-RPC 兜底（跳过官方 SDK）"
    )
    parser.add_argument(
        "--base-url", default=None, help="后端基址（缺省 CXO_VWS_BASE_URL / config host:port）"
    )
    args = parser.parse_args(argv)

    _configure_logging()
    settings = get_settings()
    if not settings.mcp.enabled:
        logger.warning("settings.mcp.enabled=false：stdio 仍会启动（仅提示，不阻断客户端）")

    bridge = HttpToolBridge(base_url=args.base_url)
    reachable, detail = bridge.health_check()
    if reachable:
        logger.info("后端可达: %s (%s)", bridge.base_url, detail.strip()[:200])
    else:
        logger.error("后端健康检查失败: %s", detail)

    server = McpServer(tool_caller=bridge)
    transport = select_transport(prefer_sdk=not args.no_sdk)
    logger.info("MCP stdio 传输: %s", transport)
    if transport == "sdk":
        return run_sdk(server)
    return run_fallback(server)


if __name__ == "__main__":
    sys.exit(main())
