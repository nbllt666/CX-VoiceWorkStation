"""音频工程域：项目存储、素材登记与时间线混音（对外门面）。"""
from __future__ import annotations

from typing import Any


def execute_project_command(project_id: str, operation: str, payload: dict[str, Any] | None = None) -> Any:
    """统一工程编辑入口（供 MCP/CXFC 工具面调用）。

    支持 operation：create/list/get/update/delete/add_asset/import_song。
    抛出的 ProjectError 子类由调用方转为结构化错误。
    """
    from . import store

    payload = payload or {}
    if operation == "create":
        project = payload.get("project")
        if isinstance(project, dict):
            return store.create_project(
                title=str(project.get("title") or "未命名工程"),
                sample_rate=int(project.get("sample_rate") or 44100),
                tracks=project.get("tracks"),
                assets=project.get("assets"),
                project_id=project.get("id") or (project_id if project_id not in ("", "new") else None),
            )
        return store.create_project(
            title=str(payload.get("title") or "未命名工程"),
            sample_rate=int(payload.get("sample_rate") or 44100),
            tracks=payload.get("tracks"),
            assets=payload.get("assets"),
            project_id=project_id if project_id not in ("", "new") else None,
        )
    if operation == "list":
        return store.list_projects()
    if operation in ("get", "read"):
        return store.get_project(project_id)
    if operation == "update":
        patch = payload.get("patch") if isinstance(payload.get("patch"), dict) else payload
        return store.update_project(project_id, patch)
    if operation == "delete":
        store.delete_project(project_id)
        return {"deleted": True, "project_id": project_id}
    if operation == "add_asset":
        asset = payload.get("asset")
        if not isinstance(asset, dict):
            raise ValueError("add_asset 需要 payload.asset 对象")
        return store.add_asset(project_id, asset)
    if operation == "import_song":
        song_id = str(payload.get("song_id") or "")
        if not song_id:
            raise ValueError("import_song 需要 payload.song_id")
        return store.import_song_asset(project_id, song_id)
    raise ValueError(f"未知工程操作: {operation}")


async def mixdown_project(project_id: str, output_filename: str = "") -> dict[str, Any]:
    """提交工程混音导出任务（复用 REST 实现，返回 {status, task_id}）。"""
    from workstation.api.projects import MixdownRequest, create_mixdown

    request = MixdownRequest(output_filename=output_filename or None)
    return await create_mixdown(project_id, request)
