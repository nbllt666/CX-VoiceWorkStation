"""协议状态与配置文件服务端点。

对应契约：contracts/voicews_protocols.pyi（@version 1.0.0）与
contracts/workstation-config.schema.json（@version 1.0.0）。

提供三个只读端点（由 main.py 以 prefix="/api" 挂载）：
- GET /api/protocols/status ：CXFC 注册状态（plugin_id/running/server_url）+
                              MCP 配置（enabled/endpoint/protocol_version/tools_count）
- GET /api/settings/status  ：服务器监听参数（单 worker、CORS）+ 外部路径可达布尔 +
                              能力开关（singing_engine / separation / cxfc / mcp），不含任何密钥
- GET /api/audio-files/{category}：受控音频目录列表（songs/svc-results/duet/projects/voice_refs），
                              返回 name/size/mtime/url；未知类别 404，路径均服务端生成（防穿越）

本模块同时向工具注册表（workstation/protocols/tool_registry.py）提供
audio_category_dirs() / list_audio_files() 两个复用函数，避免 category 白名单两处漂移。
"""
from __future__ import annotations

import logging
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException

from workstation.config import get_settings
from workstation.services.duet_pipeline import DUET_DIR
from workstation.services.uploads import DECODABLE_AUDIO_SUFFIXES

logger = logging.getLogger(__name__)
router = APIRouter()

# 受控音频类别 → 目录；与 api/audio_files.py 的类别口径保持一致（duet 目录锚点由
# duet_pipeline 模块常量提供，config 禁改）。
# `voice_refs` 为**播放侧附加类别**：仅用于 /api/audio-files 提供音色库 A/B 产物
# （data/voice_refs/ab/<job>/{A,B}.wav）的可播放 URL，不进协议层 13#5 目录清单。
_AUDIO_CATEGORIES = ("songs", "svc-results", "duet", "projects", "voice_refs")
# 可播放/可解码扩展名（唯一真相源：services/uploads.DECODABLE_AUDIO_SUFFIXES，
# 与 api/audio_files.py 的媒体类型表同源，避免"列表有 URL、请求必 404"的死链）
_AUDIO_EXTENSIONS = DECODABLE_AUDIO_SUFFIXES
# 单次列表上限（防止超大目录一次性扫描/序列化拖垮请求）
_MAX_LISTED_FILES = 500


def audio_category_dirs() -> dict[str, Path]:
    """受控音频类别 → 目录（每次取最新配置）。

    13#5 口径：与 ``workstation/protocols/tool_registry._audio_category_dirs()``
    逐类别一致，由 ``tests/test_tool_registry.py`` 的 parity 用例守护；
    **不得**在此加入仅在文件服务侧生效的类别（见 ``media_category_dirs()``）。
    """
    settings = get_settings()
    return {
        "songs": Path(settings.music.songs_dir),
        "svc-results": Path(settings.sovits_svc.infer_output_dir),
        "duet": DUET_DIR,
        "projects": Path(settings.projects.data_dir),
    }


def media_category_dirs() -> dict[str, Path]:
    """文件服务白名单：受控音频类别 + 播放侧附加类别（`voice_refs`）。

    `voice_refs` 指向音色库数据根 ``settings.voice_library.data_dir``
    （默认 ``data/voice_refs``，与 ``services.voice_refs.store.ab_dir()`` 同根），
    使 A/B 试听产物 ``ab/<job>/{A,B}.wav`` 可经 ``/api/audio-files`` 播放。
    路径安全仍由 ``api/audio_files.py`` 的 ``resolve() + is_relative_to()`` 校验，
    本函数只决定「白名单根的集合」，不放开任意路径。
    """
    settings = get_settings()
    dirs = dict(audio_category_dirs())
    dirs["voice_refs"] = Path(settings.voice_library.data_dir)
    return dirs


def _iso_mtime(stat_result) -> str:
    """文件 mtime → 本地时区 ISO8601（秒级）。"""
    return datetime.fromtimestamp(stat_result.st_mtime).astimezone().isoformat(timespec="seconds")


def _list_one_category(category: str, base_dir: Path) -> list[dict]:
    """扫描单个类别目录下的音频文件（相对路径/大小/mtime/URL 均由服务端生成）。"""
    if not base_dir.exists():
        return []
    base_resolved = base_dir.resolve()
    files: list[dict] = []
    try:
        candidates = sorted(base_resolved.rglob("*"))
    except OSError as exc:
        logger.warning("音频目录扫描失败: %s (%s)", base_resolved, exc)
        return []
    for path in candidates:
        if len(files) >= _MAX_LISTED_FILES:
            break
        if not path.is_file() or path.suffix.lower() not in _AUDIO_EXTENSIONS:
            continue
        try:
            relative = path.relative_to(base_resolved).as_posix()
        except ValueError:
            # rglob 结果理论上都在根内；越界条目直接丢弃（防穿越兜底）
            continue
        if not path.resolve().is_relative_to(base_resolved):
            continue
        stat = path.stat()
        files.append(
            {
                "category": category,
                "name": relative,
                "size": stat.st_size,
                "mtime": _iso_mtime(stat),
                "url": f"/api/audio-files/{category}/{relative}",
            }
        )
    return files


def list_audio_files(category: Optional[str] = None) -> list[dict]:
    """列出受控音频文件（category 缺省时聚合「可写入」类别）。

    默认聚合只遍历 ``audio_category_dirs()``（songs / svc-results / duet /
    projects）；``voice_refs`` 是**播放侧附加类别**（A/B 产物读取），不进默认
    聚合——否则协议层 `_list_audio_files()` 的 parity 会因多出一类而漂移（GN-004 B2）。

    Raises:
        ValueError: category 不在白名单内。
    """
    dirs = media_category_dirs()
    if category is None:
        results: list[dict] = []
        for name in audio_category_dirs():
            results.extend(_list_one_category(name, dirs[name]))
        return results
    if category not in dirs:
        raise ValueError(f"未知音频类别: {category}（可用: {', '.join(_AUDIO_CATEGORIES)}）")
    return _list_one_category(category, dirs[category])


def _path_status(path_value: str) -> dict:
    """外部路径可达状态（仅本地文件系统存在性，不做网络探测/耗时生成）。"""
    path = Path(path_value)
    exists = path.exists()
    return {"path": str(path), "exists": exists}


@router.get("/protocols/status")
async def protocols_status():
    """协议层状态：CXFC 插件注册态 + MCP 配置与工具数量。"""
    settings = get_settings()
    from workstation.protocols import tool_registry
    from workstation.services import cxfc_registration

    service = cxfc_registration.get_cxfc_registration()
    mcp_tools = tool_registry.get_tool_definitions(settings.mcp.tool_scope)
    return {
        "status": "success",
        "cxfc": {
            "enabled": bool(settings.cxfc.enabled),
            "plugin_id": service.plugin_id,
            "running": service.running,
            "server_url": settings.cxfc.server_url,
            "plugin_name": settings.cxfc.plugin_name,
            "tool_scope": settings.cxfc.tool_scope,
        },
        "mcp": {
            "enabled": bool(settings.mcp.enabled),
            "endpoint": settings.mcp.http_path,
            "protocol_version": settings.mcp.protocol_version,
            "tool_scope": settings.mcp.tool_scope,
            "tools_count": len(mcp_tools),
        },
    }


@router.get("/settings/status")
async def settings_status():
    """运行配置状态：监听参数、外部路径可达布尔、能力开关（不含密钥）。"""
    settings = get_settings()
    external_paths = {
        "models_dir": _path_status(settings.sovits_svc.models_dir),
        "so_vits_svc_dir": _path_status(settings.sovits_svc.so_vits_svc_dir),
        "diffsinger_dir": _path_status(settings.music.diffsinger_dir),
        "training_data_dir": _path_status(settings.cover_analysis.training_data_dir),
        "ffmpeg_path": _path_status(settings.audio_edit.ffmpeg_path),
        "demucs_engine_dir": _path_status(settings.separation.demucs_engine_dir),
        "audiosep_engine_dir": _path_status(settings.separation.audiosep_engine_dir),
    }
    return {
        "status": "success",
        "server": {
            "host": settings.server.host,
            "port": settings.server.port,
            "workers": 1,
            "debug": bool(settings.server.debug),
            "cors_origins": list(settings.server.cors_origins),
        },
        "external_paths": external_paths,
        "features": {
            "singing_engine": settings.music.singing_engine,
            "separation_enabled": bool(settings.separation.enabled),
            "cxfc_enabled": bool(settings.cxfc.enabled),
            "mcp_enabled": bool(settings.mcp.enabled),
            "projects_enabled": bool(settings.projects.enabled),
            "audio_edit_enabled": bool(settings.audio_edit.enabled),
        },
    }


@router.get("/audio-files/{category}")
async def list_audio_category(category: str):
    """受控音频目录列表（未知类别 404；文件路径由服务端扫描生成，防穿越）。"""
    if category not in _AUDIO_CATEGORIES:
        raise HTTPException(
            status_code=404,
            detail=f"未知音频类别: {category}（可用: {', '.join(_AUDIO_CATEGORIES)}）",
        )
    files = list_audio_files(category)
    return {"status": "success", "category": category, "files": files}
