"""
VoiceWorkStation 协议层接口契约（tool_registry / MCP / HTTP 入口签名）

@version 1.1.0
@changelog 1.0.0：新增协议层契约——18 工具注册表（core 6 + 扩展 12）、
             3 prompts、3 resources 的公开函数签名，以及 MCP/HTTP 入口签名。
           1.1.0 MINOR（只增）：新增 SVC 多引擎与音色库入口声明
             （list_svc_engines / svc_infer / list_voice_refs / create_voice_ref）；
             既有声明保持不变。

本存根为「零实现声明」，唯一实现位于 workstation/protocols/tool_registry.py；
签名必须严格匹配，否则 tests/test_protocol_contract.py 契约测试不通过。

工具集合（18）：
- core 6：music_edit_score / music_list_instruments / music_validate_score /
          music_sing / music_get_task / music_list_songs
- 扩展 12：music_get_draft / music_list_drafts / music_delete_draft /
          music_import_musicxml / music_export / music_list_audio_files /
          music_waveform / cover / svc / project_edit / project_mixdown /
          music_upload_audio

返回形状约定（与 CXFC 既有协议一致）：
- call_tool() → {"success": bool, "result": Any | "error": Any}
  HTTP 恒 200；未知工具 / 参数非法 / 业务失败统一走 success=false。
"""
from typing import Any

# ---------------------------------------------------------------------------
# 注册表公开函数（workstation/protocols/tool_registry.py）
# ---------------------------------------------------------------------------


def get_tool_definitions(scope: str = "core") -> list[dict[str, Any]]:
    """返回工具定义清单（name/description/parameters JSON Schema）。

    Args:
        scope: "core" 返回 6 个核心工具；"full" 返回 18 个工具；
               其他取值按 "core" 处理。

    Raises:
        无
    """
    ...


def get_skill_definitions() -> list[dict[str, Any]]:
    """返回 CXFC 技能定义清单（SkillDefinition 形状，仅 virtual-singer-compose）。

    Raises:
        无
    """
    ...


def get_prompt_definitions() -> list[dict[str, Any]]:
    """返回 MCP prompts 定义清单（virtual-singer-compose / compose-from-lyrics /
    arrangement-suggestions）。

    Raises:
        无
    """
    ...


def get_resource_definitions() -> list[dict[str, Any]]:
    """返回 MCP resources 定义清单（score schema / draft://{id} / audio://{category}）。

    Raises:
        无
    """
    ...


async def call_tool(name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
    """统一工具分发入口：按 name 调用对应 async handler。

    Args:
        name: 工具名（见 get_tool_definitions("full")）
        arguments: 工具参数（缺省为空 dict）

    Returns:
        {"success": bool, "result": Any} 或 {"success": False, "error": Any}

    Raises:
        无（处理器内部异常统一转为 success=false）
    """
    ...


# ---------------------------------------------------------------------------
# SVC 多引擎与音色库入口（T5 在 tool_registry 中薄委托实现；本版本仅契约声明）
# ---------------------------------------------------------------------------


def list_svc_engines() -> list[dict[str, Any]]:
    """返回三引擎就绪列表（sovits_svc / seedvc / yingmusic）。

    Returns:
        [{"id", "name", "kind", "ready", "reasons", "models_count",
          "install_hint", "sdk_version"}, ...]

    Raises:
        无（未就绪引擎以 ready=false + reasons 表达）
    """
    ...


def svc_infer(request: dict[str, Any]) -> dict[str, Any]:
    """统一 SVC 推理入口（委托 workstation.services.svc.registry）。

    Args:
        request: {engine?, audio_path, model_path?, speaker_id?, transpose?,
                  reference_audio_path?, voice_ref_id?, engine_params?}

    Returns:
        {status, output_filename, audio_url, engine}

    Raises:
        SvcError: SVC_ENGINE_UNKNOWN(400) / SVC_ENGINE_NOT_READY(503) /
                  SVC_INFER_FAILED(502) / SVC_INFER_TIMEOUT(504)
    """
    ...


def list_voice_refs() -> list[dict[str, Any]]:
    """返回音色卡摘要列表（见 contracts/voice-ref.schema.json）。

    Raises:
        无
    """
    ...


def create_voice_ref(payload: dict[str, Any]) -> dict[str, Any]:
    """创建音色卡（归一化参考音频并生成画像/质量分）。

    Args:
        payload: {name, source, audio_path | upload_id, tags?, rating?}

    Returns:
        voice-ref 对象（见 contracts/voice-ref.schema.json）

    Raises:
        ValueError: 参考音频不符合规范（VOICE_REF_INVALID，400）
    """
    ...


# ---------------------------------------------------------------------------
# HTTP 入口（workstation/api/cxfc_plugin.py；路由由 FastAPI 挂载）
# ---------------------------------------------------------------------------


async def cxfc_list_tools() -> dict[str, Any]:
    """GET /tools：按 settings.cxfc.tool_scope 过滤后的发现面。

    Raises:
        无
    """
    ...


async def cxfc_list_skills() -> dict[str, Any]:
    """GET /skills：CXFC 技能定义（保持原 virtual-singer-compose 技能）。

    Raises:
        无
    """
    ...


async def cxfc_call(tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
    """POST /call：全量分发（不受 tool_scope 影响）。

    Raises:
        无（HTTP 恒 200，失败走 success=false）
    """
    ...


# ---------------------------------------------------------------------------
# MCP 入口（T3/T4 落地；本版本仅契约声明，不实现传输层）
# ---------------------------------------------------------------------------


async def handle_mcp_request(payload: dict[str, Any]) -> dict[str, Any]:
    """MCP JSON-RPC 请求统一入口（tools/prompts/resources 分发）。

    Raises:
        NotImplementedError: 本版本（1.0.0）不实现 MCP 传输（T3/T4 另做）
    """
    ...
