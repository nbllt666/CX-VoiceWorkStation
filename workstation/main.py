"""
CX-O-VoiceWorkStation 作曲/翻唱CXFC 服务

瘦身后职责（spec：split-audio-workstation-cxfc-modelstation）：
- 作曲/歌曲合成：/api/music/*（score/validate、import-musicxml、synthesize、tasks、songs、drafts）
- 翻唱变声：/api/sovits-svc/infer（推理，引擎 sovits_svc 兼容别名）与 /api/sovits-svc/models
- 多引擎 SVC：/api/svc/engines、/api/svc/engines/{id}/models、/api/svc/infer、/api/svc/diagnostics
- 受控上传：POST /api/audio-uploads（翻唱音频入口，落盘 infer 白名单根）
- 音频文件服务：/api/audio-files/*（songs + svc-results）
- 音色库：/api/voice-refs/*（音色卡 CRUD、导入导出、A/B）
- CXFC 插件：/tools /skills /call（面向 agent 的作曲演唱工具面）
- 翻唱增强（enhance-cover-pitch-analysis-duet）：/api/cover/*（音域分析 + 双人合唱）

训练全链路（preprocess/train/stop/status）、数据集、批量语料与 workflow API
已迁至 CXO-ModelStation（端口 8300）。
"""
from __future__ import annotations

import logging
import os
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from workstation.config import get_settings

logger = logging.getLogger(__name__)

# 进程实例标记：桌面壳通过 CXO_VWS_DESKTOP_INSTANCE_ID 注入，
# 用于“复用自己拉起的后端”与“端口被其他服务占用”的区分。
_INSTANCE_ID = os.environ.get("CXO_VWS_DESKTOP_INSTANCE_ID") or uuid.uuid4().hex


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Starting CX-O-VoiceWorkStation (作曲/翻唱CXFC)...")
    # CXFC 插件注册与心跳（cxfc.enabled=false 时内部空转，零副作用；失败不影响自身服务）
    try:
        from workstation.services import cxfc_registration
        await cxfc_registration.start_registration()
    except Exception as e:
        logger.warning(f"Startup: CXFC 注册服务启动失败（不影响 VoiceWorkStation 自身服务）: {e}")
    # 草稿水合 + TTL 清扫：重启后磁盘草稿在 list/get 中立即可见（失败不影响服务启动）
    try:
        from workstation.music import draft_registry
        loaded = draft_registry.hydrate_drafts()
        swept = draft_registry.sweep_expired_drafts_from_config()
        logger.info("Startup: 草稿水合 %d 个，TTL 清扫 %d 个", loaded, swept)
    except Exception as e:
        logger.warning(f"Startup: 草稿水合/清扫失败（不影响 VoiceWorkStation 自身服务）: {e}")
    logger.info("CX-O-VoiceWorkStation started successfully")
    yield
    logger.info("Shutting down CX-O-VoiceWorkStation...")
    await _shutdown_resources()
    logger.info("CX-O-VoiceWorkStation shutdown complete")


async def _shutdown_resources():
    """关闭后台 HTTP 客户端单例等资源。每个清理步骤独立 try/except，
    确保单点失败不阻塞后续清理。（训练子进程清理已随训练域迁出）"""
    # 停止 CXFC 心跳并向 CX-O-SERVER 注销插件
    try:
        from workstation.services import cxfc_registration
        await cxfc_registration.stop_registration()
    except Exception as e:
        logger.warning(f"Shutdown: failed to stop CXFC registration: {e}")

    # 终止残留的引擎安装子进程并清空任务表（尽力清理，不阻塞关闭）
    try:
        from workstation.services.svc import install_manager
        await install_manager.shutdown_install_manager()
    except Exception as e:
        logger.warning(f"Shutdown: failed to stop SVC install tasks: {e}")

    # 取消在跑的混音任务并把记录标记 failed（同步函数，见 api/projects.py）
    try:
        from workstation.api import projects
        projects.shutdown_mixdowns()
    except Exception as e:
        logger.warning(f"Shutdown: failed to stop mixdown tasks: {e}")


def create_app() -> FastAPI:
    settings = get_settings()

    app = FastAPI(
        title="CX-O-VoiceWorkStation 作曲/翻唱CXFC",
        description="CX-O 作曲/翻唱CXFC服务 - 歌谱编辑、歌曲合成、SVC 翻唱变声推理、CXFC 演唱工具",
        version="1.0.0",
        lifespan=lifespan,
    )

    # CORS 白名单从配置读取（默认前端管理界面来源 + file:// 源，可用
    # CXO_VWS_CORS_ORIGINS 覆盖）；不再放开 "*"——服务含文件/上传接口，
    # 任意源可读会造成跨站读取风险。
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.server.cors_origins,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    from workstation.api.sovits_svc import router as sovits_svc_router
    from workstation.api.svc import router as svc_router
    from workstation.api.audio_files import router as audio_files_router
    from workstation.api.audio_uploads import router as audio_uploads_router
    from workstation.api.music import router as music_router
    from workstation.api.cxfc_plugin import router as cxfc_plugin_router
    from workstation.api.cover import router as cover_router
    from workstation.api.duet import router as duet_router
    from workstation.api.protocol_status import router as protocol_status_router
    from workstation.api.exports import router as exports_router
    from workstation.events.sse import router as events_router
    from workstation.mcp.http_router import router as mcp_http_router
    from workstation.api.projects import router as projects_router
    from workstation.api.voice_refs import router as voice_refs_router

    app.include_router(sovits_svc_router, prefix="/api/sovits-svc", tags=["So-VITS-SVC 推理"])
    # 统一 SVC 引擎（spec R5/R6）：/api/svc/engines、/infer、/diagnostics
    app.include_router(svc_router, prefix="/api/svc", tags=["SVC 多引擎"])
    app.include_router(audio_files_router, prefix="/api/audio-files", tags=["音频文件服务"])
    app.include_router(audio_uploads_router, prefix="/api/audio-uploads", tags=["受控音频上传"])
    app.include_router(music_router, prefix="/api/music", tags=["音乐作曲与演唱"])
    # CXFC 插件端点挂在根路径（/tools、/skills、/call），CX-O-SERVER 按 host:port 直连抓取
    app.include_router(cxfc_plugin_router, tags=["CXFC 插件"])
    # 翻唱音域分析与双人合唱（enhance-cover-pitch-analysis-duet Task 1 骨架；
    # 最终 URL：/api/cover/status、/api/cover/analyze（Task 2）、/api/cover/duet*（Task 3））
    app.include_router(cover_router, prefix="/api/cover", tags=["翻唱音域分析"])
    app.include_router(duet_router, prefix="/api/cover", tags=["双人合唱"])
    # 协议状态与配置服务（/api/protocols/status、/api/settings/status、
    # /api/audio-files/{category} 列表；与既有 /api/audio-files/{category}/{filename} 并存）
    app.include_router(protocol_status_router, prefix="/api", tags=["协议状态与配置"])
    # 导出（spec R17）：/api/music/songs/{id}/export、/api/music/drafts/{id}/export
    app.include_router(exports_router, prefix="/api/music", tags=["音乐导出"])
    # 事件流（spec R18）：GET /api/events（SSE）
    app.include_router(events_router, prefix="/api", tags=["事件流"])
    # 音频工程（spec R19）：/api/projects CRUD、资产上传、mixdown
    app.include_router(projects_router, prefix="/api/projects", tags=["音频工程"])
    # 音色库（spec §3.5 / Task 4）：/api/voice-refs CRUD、导入导出、A/B
    app.include_router(voice_refs_router, prefix="/api/voice-refs", tags=["音色库"])
    # MCP Streamable HTTP（spec R6）：POST/GET/DELETE /mcp（prefix 由 settings.mcp.http_path 决定）
    app.include_router(
        mcp_http_router,
        prefix=settings.mcp.http_path or "/mcp",
        tags=["MCP HTTP"],
    )

    @app.get("/health")
    async def health_check():
        return {
            "status": "healthy",
            "service": "CX-VoiceWorkStation 作曲/翻唱CXFC",
            "name": settings.cxfc.plugin_name,
            "version": "1.0.0",
            # 桌面壳用实例标记避免误连其他本机服务
            "instance_id": _INSTANCE_ID,
            "pid": os.getpid(),
        }

    # 前端托管（spec R14）：/ui 挂载 dist，/ 重定向；未构建时给出可读指引。
    dist_dir = Path(__file__).resolve().parent.parent / "frontend" / "dist"
    if (dist_dir / "index.html").is_file():
        app.mount("/ui", StaticFiles(directory=str(dist_dir), html=True), name="ui")

        @app.get("/", include_in_schema=False)
        async def root_redirect():
            return RedirectResponse(url="/ui/")
    else:
        @app.get("/", include_in_schema=False)
        async def root_hint():
            return HTMLResponse(
                "<h1>CX-VoiceWorkStation</h1>"
                "<p>前端尚未构建。请运行 <code>cd frontend &amp;&amp; npm ci &amp;&amp; npm run build</code>，"
                "然后访问 <a href='/ui/'>/ui/</a>。</p>"
                f"<p>API 文档：<a href='/docs'>/docs</a>；健康检查：<a href='/health'>/health</a></p>",
                status_code=200,
            )

    return app


app = create_app()


def main():
    settings = get_settings()
    host = getattr(settings.server, 'host', '127.0.0.1')
    port = getattr(settings.server, 'port', 8200)
    log_level = getattr(settings.server, 'log_level', 'info').lower()

    uvicorn.run(
        "workstation.main:app",
        host=host,
        port=port,
        log_level=log_level,
        reload=False,
        workers=1,
    )


if __name__ == "__main__":
    main()
