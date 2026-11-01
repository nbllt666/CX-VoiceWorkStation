"""MCP JSON-RPC 2.0 核心（不依赖官方 SDK，可被 stdio / HTTP 两种传输复用）。

契约：`contracts/voicews_protocols.pyi`（`handle_mcp_request` 入口）。
方法集合：
- `initialize`（协议版本协商：2025-06-18 / 2025-03-26 / 2024-11-05，集合外回退 2025-06-18）
- `notifications/initialized` / `notifications/cancelled`（通知，无响应）
- `ping` / `tools/list` / `tools/call` / `prompts/list` / `prompts/get`
- `resources/list` / `resources/templates/list` / `resources/read`

错误码：-32700 解析错误 / -32601 未知方法 / -32602 参数非法 / -32603 内部错误。
工具业务失败不升级为 JSON-RPC 错误，而是 `isError=true`（协议约定）。

设计要点：
- 工具定义/prompts/resources 全部来自 `workstation/protocols/tool_registry.py`（唯一真相源）；
- 工具调用经注入的 `tool_caller`（stdio 为 HTTP 桥，HTTP 为进程内注册表），
  从而两种传输共享同一分发语义，不产生第二套注册表。
"""
from __future__ import annotations

import json
import logging
from typing import Any, Awaitable, Callable, Optional

from workstation.config import get_settings
from workstation.contracts import contract_path
from workstation.protocols.tool_registry import (
    call_tool,
    get_prompt_definitions,
    get_resource_definitions,
    get_tool_definitions,
)

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# 协议常量
# ---------------------------------------------------------------------------

SUPPORTED_PROTOCOL_VERSIONS: tuple[str, ...] = ("2025-06-18", "2025-03-26", "2024-11-05")
DEFAULT_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]

PARSE_ERROR = -32700
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603

SERVER_NAME = "CX-O-VoiceWorkStation"
SERVER_VERSION = "1.0.0"

_AUDIO_CATEGORIES = ("songs", "svc-results", "duet", "projects")

ToolCaller = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]


# ---------------------------------------------------------------------------
# 响应构造
# ---------------------------------------------------------------------------


class JsonRpcError(Exception):
    """分发层受控错误：转为 JSON-RPC error 响应（不中断循环）。"""

    def __init__(self, code: int, message: str, data: Optional[Any] = None):
        self.code = code
        self.message = message
        self.data = data
        super().__init__(message)


def error_response(
    request_id: Any, code: int, message: str, data: Optional[Any] = None
) -> dict[str, Any]:
    """构造 JSON-RPC 2.0 错误响应。"""
    error: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        error["data"] = data
    return {"jsonrpc": "2.0", "id": request_id, "error": error}


def success_response(request_id: Any, result: Any) -> dict[str, Any]:
    """构造 JSON-RPC 2.0 成功响应。"""
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def parse_error_response(detail: str) -> dict[str, Any]:
    """解析错误响应（-32700，id 置 null）。"""
    return error_response(None, PARSE_ERROR, f"JSON 解析失败: {detail}")


# ---------------------------------------------------------------------------
# 默认工具调用（进程内注册表全量分发）
# ---------------------------------------------------------------------------


async def default_tool_caller(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    """进程内工具调用（HTTP 传输与进程内测试使用；stdio 侧注入 HTTP 桥）。"""
    return await call_tool(name, arguments)


# ---------------------------------------------------------------------------
# McpServer
# ---------------------------------------------------------------------------


class McpServer:
    """MCP 方法分发器（传输无关）。

    Args:
        tool_caller: 工具调用桥（缺省进程内注册表）；stdio 传输注入 HTTP `/call` 桥。
        tool_scope: 工具发现面（"full" 18 / "core" 6）；缺省读 `settings.mcp.tool_scope`。
        server_name / server_version: initialize 的 serverInfo。
    """

    def __init__(
        self,
        tool_caller: Optional[ToolCaller] = None,
        tool_scope: Optional[str] = None,
        server_name: str = SERVER_NAME,
        server_version: str = SERVER_VERSION,
    ):
        self._tool_caller: ToolCaller = tool_caller or default_tool_caller
        self._tool_scope = tool_scope
        self._server_name = server_name
        self._server_version = server_version

    # -- 公开入口 ------------------------------------------------------------

    async def handle_payload(self, payload: Any) -> Any:
        """处理单条或批量 JSON-RPC 载荷；通知/全通知批量返回 None。"""
        if isinstance(payload, list):
            if not payload:
                return error_response(None, INVALID_PARAMS, "JSON-RPC 批量请求不得为空")
            responses = [await self._handle_one(item) for item in payload]
            responses = [item for item in responses if item is not None]
            return responses if responses else None
        return await self._handle_one(payload)

    # -- 单条请求 ------------------------------------------------------------

    async def _handle_one(self, payload: Any) -> Optional[dict[str, Any]]:
        if not isinstance(payload, dict):
            return error_response(
                None, INVALID_PARAMS, "JSON-RPC 请求必须是对象（不支持非对象载荷）"
            )
        request_id = payload.get("id")
        method = payload.get("method")
        if not isinstance(method, str) or not method:
            return error_response(request_id, INVALID_PARAMS, "JSON-RPC 请求缺少 method")
        params = payload.get("params")
        if params is None:
            params = {}
        if not isinstance(params, dict):
            return error_response(request_id, INVALID_PARAMS, "params 必须是 JSON 对象")

        try:
            result = await self._dispatch(method, params)
        except JsonRpcError as exc:
            return error_response(request_id, exc.code, exc.message, exc.data)
        except Exception as exc:  # 分发内部异常统一收敛，保持循环可用
            logger.exception("MCP 方法执行异常: method=%s", method)
            return error_response(
                request_id,
                INTERNAL_ERROR,
                f"内部错误: {type(exc).__name__}: {exc}",
            )
        if result is _NO_RESPONSE:
            return None
        return success_response(request_id, result)

    # -- 方法分发 ------------------------------------------------------------

    async def _dispatch(self, method: str, params: dict[str, Any]) -> Any:
        if method == "initialize":
            return self._initialize(params)
        if method in ("notifications/initialized", "notifications/cancelled"):
            return _NO_RESPONSE
        if method == "ping":
            return {}
        if method == "tools/list":
            return {"tools": self._list_tools()}
        if method == "tools/call":
            return await self._call_tool(params)
        if method == "prompts/list":
            return {"prompts": self._list_prompts()}
        if method == "prompts/get":
            return self._get_prompt(params)
        if method == "resources/list":
            return {"resources": self._list_resources()}
        if method == "resources/templates/list":
            return {"resourceTemplates": self._list_resource_templates()}
        if method == "resources/read":
            return await self._read_resource(params)
        raise JsonRpcError(METHOD_NOT_FOUND, f"未知方法: {method}")

    # -- initialize ----------------------------------------------------------

    def _initialize(self, params: dict[str, Any]) -> dict[str, Any]:
        requested = params.get("protocolVersion")
        negotiated = (
            requested if requested in SUPPORTED_PROTOCOL_VERSIONS else DEFAULT_PROTOCOL_VERSION
        )
        return {
            "protocolVersion": negotiated,
            "capabilities": {
                "tools": {"listChanged": False},
                "prompts": {"listChanged": False},
                "resources": {"subscribe": False, "listChanged": False},
            },
            "serverInfo": {"name": self._server_name, "version": self._server_version},
            "instructions": (
                "CX-O VoiceWorkStation 作曲/翻唱工具面：draft 命令总线（music_edit_score）、"
                "歌曲合成（music_sing）、任务查询（music_get_task）、导出/波形/翻唱/合唱。"
                "工具业务失败以 isError=true + content[0].text 返回。"
            ),
        }

    # -- tools ---------------------------------------------------------------

    def _scope(self) -> str:
        if self._tool_scope is not None:
            return self._tool_scope
        return get_settings().mcp.tool_scope

    def _list_tools(self) -> list[dict[str, Any]]:
        tools = []
        for definition in get_tool_definitions(self._scope()):
            tools.append(
                {
                    "name": definition["name"],
                    "description": definition.get("description", ""),
                    "inputSchema": definition.get("parameters", {"type": "object"}),
                }
            )
        return tools

    async def _call_tool(self, params: dict[str, Any]) -> dict[str, Any]:
        name = params.get("name")
        if not isinstance(name, str) or not name:
            raise JsonRpcError(INVALID_PARAMS, "tools/call 需要非空字符串参数 name")
        arguments = params.get("arguments")
        if arguments is None:
            arguments = {}
        if not isinstance(arguments, dict):
            raise JsonRpcError(INVALID_PARAMS, "tools/call 的 arguments 必须是 JSON 对象")

        try:
            raw = await self._tool_caller(name, arguments)
        except Exception as exc:
            logger.error("MCP tools/call 桥接失败: tool=%s error=%s", name, exc)
            raw = {"success": False, "error": f"工具调用失败: {type(exc).__name__}: {exc}"}
        if not isinstance(raw, dict):
            raw = {"success": True, "result": raw}

        text = json.dumps(raw, ensure_ascii=False, default=str)
        result: dict[str, Any] = {
            "content": [{"type": "text", "text": text}],
            "isError": not bool(raw.get("success", True)),
        }
        if isinstance(raw.get("result"), dict):
            result["structuredContent"] = raw["result"]
        return result

    # -- prompts -------------------------------------------------------------

    def _list_prompts(self) -> list[dict[str, Any]]:
        prompts = []
        for definition in get_prompt_definitions():
            arguments = [
                {
                    "name": item.get("name", ""),
                    "description": item.get("description", ""),
                    "required": bool(item.get("required", False)),
                }
                for item in definition.get("arguments", [])
            ]
            prompts.append(
                {
                    "name": definition["name"],
                    "description": definition.get("description", ""),
                    "arguments": arguments,
                }
            )
        return prompts

    def _get_prompt(self, params: dict[str, Any]) -> dict[str, Any]:
        name = params.get("name")
        if not isinstance(name, str) or not name:
            raise JsonRpcError(INVALID_PARAMS, "prompts/get 需要非空字符串参数 name")
        definition = next(
            (item for item in get_prompt_definitions() if item.get("name") == name), None
        )
        if definition is None:
            raise JsonRpcError(INVALID_PARAMS, f"未知 prompt: {name}")
        arguments = params.get("arguments")
        if arguments is None:
            arguments = {}
        if not isinstance(arguments, dict):
            raise JsonRpcError(INVALID_PARAMS, "prompts/get 的 arguments 必须是 JSON 对象")

        text = definition.get("prompt_template", "")
        if arguments:
            text += "\n\n【调用参数】\n" + json.dumps(arguments, ensure_ascii=False, default=str)
        return {
            "description": definition.get("description", ""),
            "messages": [{"role": "user", "content": {"type": "text", "text": text}}],
        }

    # -- resources -----------------------------------------------------------

    def _list_resources(self) -> list[dict[str, Any]]:
        resources = []
        for definition in get_resource_definitions():
            if definition.get("template"):
                continue
            resources.append(
                {
                    "uri": definition["uri"],
                    "name": definition.get("name", ""),
                    "description": definition.get("description", ""),
                    "mimeType": definition.get("mimeType", "application/json"),
                }
            )
        return resources

    def _list_resource_templates(self) -> list[dict[str, Any]]:
        templates = []
        for definition in get_resource_definitions():
            if not definition.get("template"):
                continue
            templates.append(
                {
                    "uriTemplate": definition["uri"],
                    "name": definition.get("name", ""),
                    "description": definition.get("description", ""),
                    "mimeType": definition.get("mimeType", "application/json"),
                }
            )
        return templates

    async def _read_resource(self, params: dict[str, Any]) -> dict[str, Any]:
        uri = params.get("uri")
        if not isinstance(uri, str) or not uri:
            raise JsonRpcError(INVALID_PARAMS, "resources/read 需要非空字符串参数 uri")

        if uri == "score://schema-v2":
            schema_path = contract_path("score-v2.schema.json")
            try:
                with open(schema_path, "r", encoding="utf-8") as fp:
                    text = fp.read()
            except OSError as exc:
                raise JsonRpcError(
                    INTERNAL_ERROR, f"歌谱契约不可读: {schema_path} ({exc})"
                ) from exc
            return {
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/schema+json",
                        "text": text,
                    }
                ]
            }

        if uri.startswith("draft://"):
            draft_id = uri[len("draft://") :].strip()
            if not draft_id:
                raise JsonRpcError(INVALID_PARAMS, "draft:// 资源需要草稿 id（draft://{id}）")
            payload = await self._tool_caller("music_get_draft", {"draft_id": draft_id})
            if not payload.get("success"):
                raise JsonRpcError(
                    INVALID_PARAMS,
                    f"草稿不可读: {_error_text(payload)}",
                    {"uri": uri},
                )
            return {
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": json.dumps(payload.get("result", payload), ensure_ascii=False, default=str),
                    }
                ]
            }

        if uri.startswith("audio://"):
            category = uri[len("audio://") :].strip()
            if category not in _AUDIO_CATEGORIES:
                raise JsonRpcError(
                    INVALID_PARAMS,
                    f"audio:// 类别必须是 {', '.join(_AUDIO_CATEGORIES)} 之一",
                    {"uri": uri},
                )
            payload = await self._tool_caller("music_list_audio_files", {"category": category})
            if not payload.get("success"):
                raise JsonRpcError(INVALID_PARAMS, f"音频列表不可读: {_error_text(payload)}")
            return {
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": json.dumps(payload.get("result", payload), ensure_ascii=False, default=str),
                    }
                ]
            }

        raise JsonRpcError(INVALID_PARAMS, f"未知资源 URI: {uri}")


_NO_RESPONSE = object()


def _error_text(payload: Any) -> str:
    """从 success=false 载荷里取可读错误文本。"""
    if isinstance(payload, dict):
        error = payload.get("error")
        if isinstance(error, dict):
            message = error.get("message")
            if isinstance(message, str) and message:
                return message
            return json.dumps(error, ensure_ascii=False, default=str)
        if isinstance(error, str) and error:
            return error
    return str(payload)


# ---------------------------------------------------------------------------
# 进程内默认单例（HTTP 传输 / 进程内调用）
# ---------------------------------------------------------------------------

_default_server: Optional[McpServer] = None


def get_server() -> McpServer:
    """进程内默认 McpServer（工具调用走注册表全量分发）。"""
    global _default_server
    if _default_server is None:
        _default_server = McpServer()
    return _default_server


def reset_server() -> None:
    """测试辅助：丢弃默认单例。"""
    global _default_server
    _default_server = None


async def handle_mcp_request(payload: dict[str, Any]) -> Any:
    """MCP JSON-RPC 请求统一入口（`contracts/voicews_protocols.pyi` 声明）。

    Args:
        payload: JSON-RPC 请求对象（或批量数组）

    Returns:
        JSON-RPC 响应对象/数组；通知返回 None

    Raises:
        无（错误统一转为 JSON-RPC error 响应）
    """
    return await get_server().handle_payload(payload)
