"""
CXFC 插件端点：GET /tools、GET /skills、POST /call

本模块为协议注册表（workstation/protocols/tool_registry.py）的 HTTP 消费层：
- GET  /tools   → {"tools": [...]}，按 settings.cxfc.tool_scope 过滤发现面
                  （core → 6 个核心工具；full → 18 个工具）
- GET  /skills  → {"skills": [...]}，CXFC 技能定义（保留原 virtual-singer-compose）
- POST /call    → 全量分发（不受 tool_scope 影响，未知工具/参数错误走 success=false）

协议形状（以 CX-O-SERVER server/core/cxfc/manager.py 与
server/api/routers/cxfc.py 的实际代码为准）：
- GET  /tools  → {"tools": [{name, description, parameters(JSON Schema)}]}
- GET  /skills → {"skills": [{name, description, prompt_template,
                 trigger_keywords, trigger_events, auto_inject}]}
- POST /call   → 请求 {"tool": <name>, "arguments": {...}}；
                 响应 {"success": bool, "result": ..., "error": ...}，HTTP 恒 200
- GET  /health → 由 main.py 既有路由提供，本模块不重复挂载

工具/技能定义唯一定义源位于协议注册表；注册服务（services/cxfc_registration.py）
复用同一份定义作为注册载荷，避免 /tools 响应与注册内容两处漂移。
"""
from __future__ import annotations

import logging

from fastapi import APIRouter
from pydantic import BaseModel, Field

# 保留模块级引用：既有测试与运行期接缝（draft_registry 草稿目录 monkeypatch、
# get_song_pipeline 流水线单例替换）依赖本模块属性。
from workstation.music import draft_registry  # noqa: F401 - 兼容接缝（测试 monkeypatch）
from workstation.protocols.tool_registry import (
    get_skill_definitions,
    get_tool_definitions,
)
from workstation.protocols.tool_registry import call_tool as registry_call_tool
from workstation.services.song_pipeline import get_song_pipeline  # noqa: F401 - 兼容接缝
from workstation.config import get_settings

logger = logging.getLogger(__name__)
router = APIRouter()


# ---------------------------------------------------------------------------
# /tools、/skills 端点
# ---------------------------------------------------------------------------


@router.get("/tools")
async def list_tools():
    """CXFC 工具发现面（按 cxfc.tool_scope 过滤；默认 core 6 工具）。"""
    scope = get_settings().cxfc.tool_scope
    return {"tools": get_tool_definitions(scope)}


@router.get("/skills")
async def list_skills():
    """CXFC 技能清单（响应包裹 {"skills": [...]}；保持原虚拟歌手技能）。"""
    return {"skills": get_skill_definitions()}


# ---------------------------------------------------------------------------
# /call 工具调用分发
# ---------------------------------------------------------------------------


class CXFCCallRequest(BaseModel):
    """CXFC 工具调用请求（与主系统 CXFCManager.call_tool 的 POST 体一致）"""

    tool: str = Field(..., description="工具名（见 GET /tools）")
    arguments: dict = Field(default_factory=dict, description="工具参数")


@router.post("/call")
async def call_tool(request: CXFCCallRequest):
    """全量工具调用入口（不受 tool_scope 影响）。

    响应形状 {"success", "result"|"error"}，HTTP 恒 200：
    未知工具 / 参数非法 / 任务不存在均走 success=false（协议约定，
    主系统 call_tool 原样透传本响应给调用方）。
    """
    return await registry_call_tool(request.tool, request.arguments or {})
