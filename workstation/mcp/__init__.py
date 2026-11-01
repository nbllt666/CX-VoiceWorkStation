"""workstation.mcp —— MCP 协议层（JSON-RPC 核心 / stdio 传输 / HTTP 传输）。

对外入口：
- `server.McpServer`：JSON-RPC 2.0 方法分发（tools/prompts/resources/initialize/ping）
- `server.handle_mcp_request`：进程内默认分发入口（`contracts/voicews_protocols.pyi` 声明）
- `stdio_server.main`：stdio 传输（官方 SDK 主 / 手写 JSON-RPC 兜底，桥接本机 HTTP `/call`）
- `http_router.router`：Streamable HTTP `POST/GET/DELETE /mcp`（`Mcp-Session-Id` + SSE）
"""
from __future__ import annotations

__all__ = ["server", "stdio_server", "http_router"]
