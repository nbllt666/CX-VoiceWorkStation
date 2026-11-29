"""音频工程项目存储（Task 10）。

契约：``contracts/audio-project.schema.json`` @version 1.1.0（只读，禁改）。

1.1.0 增量（P1 #63 多窗口并发写保护）：工程对象带可选 ``revision``
（integer ≥1，缺省 1）。读盘时缺失按 1 补齐（不写回）；每次成功保存
``revision = 当前 + 1`` 并重新走契约校验；API 层据此提供 ETag / If-Match。

落盘结构::

    <settings.projects.data_dir>/<project_id>/
        project.json        # 工程元数据（原子写：.tmp + os.replace）
        assets/             # 受控素材（asset.path 为项目内相对路径）
        mixdowns/           # 混音导出产物（API 后台任务写入）

安全与一致性约束：
- project_id 仅允许 ``[A-Za-z0-9_-]``（1–64 字符），解析后的路径必须位于 data_dir 内
  （防路径穿越）；
- 每次读写均通过 jsonschema Draft7 严格校验（additionalProperties=false）；
- 额外完整性校验：track/asset id 唯一、clip id 轨内唯一、clip.asset_id 必须存在、
  trim_out ≥ trim_in、asset.path 禁止绝对路径与 ``..``；
- 写入采用同目录临时文件 + ``os.replace`` 原子替换，避免半写入。
"""
from __future__ import annotations

import copy
import json
import logging
import os
import re
import shutil
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Optional

from jsonschema import Draft7Validator, FormatChecker

from workstation.config import get_settings
from workstation.contracts import load_contract_json

logger = logging.getLogger(__name__)

SCHEMA_FILENAME = "audio-project.schema.json"

_PROJECT_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

_VALIDATOR = Draft7Validator(
    load_contract_json(SCHEMA_FILENAME),
    format_checker=FormatChecker(),
)

# 写操作串行化（单 worker 进程内；读走原子替换后的完整文件，无需加锁）
_WRITE_LOCK = threading.Lock()

# PUT 允许的顶层字段（完整工程对象与局部补丁均接受；id/created_at 仅作一致性校验）
_UPDATABLE_FIELDS = ("title", "sample_rate", "tracks", "assets")
_READONLY_FIELDS = ("id", "created_at", "updated_at", "revision")

# GET /assets 上传转换格式（webm/opus/m4a 依赖 ffmpeg 转 wav）
CONVERT_SUFFIXES = {".webm", ".opus", ".m4a", ".oga", ".aac"}


class ProjectError(Exception):
    """工程域错误基类（携带 HTTP 状态与错误码，供 API 层直接映射）。"""

    def __init__(self, message: str, *, code: str = "PROJECT_ERROR", status_code: int = 400):
        super().__init__(message)
        self.code = code
        self.status_code = status_code


class ProjectNotFound(ProjectError):
    """工程不存在（含非法 id 视为不可见，统一 404）。"""

    def __init__(self, message: str = "工程不存在"):
        super().__init__(message, code="PROJECT_NOT_FOUND", status_code=404)


class ProjectValidationError(ProjectError):
    """工程数据不符合契约或完整性约束。"""

    def __init__(self, message: str):
        super().__init__(message, code="PROJECT_INVALID", status_code=400)


class ProjectConflict(ProjectError):
    """工程 id 冲突。"""

    def __init__(self, message: str):
        super().__init__(message, code="PROJECT_EXISTS", status_code=409)


class ProjectRevisionConflict(ProjectError):
    """乐观并发冲突：调用方持有的 revision 已落后于磁盘（HTTP 412）。

    Attributes:
        current_revision: 服务端当前 revision（供前端提示/强制覆盖时回填）
        updated_at: 服务端当前的 updated_at（ISO8601，可为 None）
    """

    def __init__(self, current_revision: int, updated_at: Optional[str] = None):
        super().__init__(
            f"工程已被其他窗口修改（当前 revision={current_revision}）",
            code="PROJECT_CONFLICT",
            status_code=412,
        )
        self.current_revision = current_revision
        self.updated_at = updated_at


# ---------------------------------------------------------------------------
# revision（乐观并发控制令牌）
# ---------------------------------------------------------------------------


def revision_of(project: dict) -> int:
    """读取工程 revision；缺失/非法（非 int、<1）一律视为 1（兼容 1.0.0 旧文件）。

    只读、不改写传入对象——需要规范化落盘用 ``_normalize_revision``。
    """
    revision = project.get("revision") if isinstance(project, dict) else None
    if isinstance(revision, bool) or not isinstance(revision, int):
        return 1
    return revision if revision >= 1 else 1


def _normalize_revision(project: dict) -> dict:
    """把缺省/非法的 revision 就地补成 1（读盘时调用，不写回磁盘）。"""
    revision = project.get("revision")
    if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
        project["revision"] = 1
    return project


def _next_revision(base: int) -> int:
    """下一次写入的 revision（当前 + 1），并做 ≥1 防御性校验。"""
    revision = int(base) + 1
    if revision < 1:
        raise ProjectValidationError(f"revision 非法: {revision}（必须 ≥1）")
    return revision


def _now_iso() -> str:
    """本地时区 ISO8601（秒级），满足 schema format=date-time。"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def data_dir() -> Path:
    """工程根目录（每次取最新配置，测试可 monkeypatch settings）。"""
    return Path(get_settings().projects.data_dir)


def project_dir(project_id: str) -> Path:
    """解析工程目录并做路径穿越防护。

    Raises:
        ProjectNotFound: id 非法或解析后不在 data_dir 内。
    """
    if not isinstance(project_id, str) or not _PROJECT_ID_PATTERN.match(project_id):
        raise ProjectNotFound(f"非法工程 id: {project_id!r}")
    root = data_dir().resolve()
    candidate = (root / project_id).resolve()
    if not candidate.is_relative_to(root):
        raise ProjectNotFound(f"非法工程 id: {project_id!r}")
    return candidate


def assets_dir(project_id: str) -> Path:
    """工程素材目录（不存在时创建）。"""
    directory = project_dir(project_id) / "assets"
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def mixdowns_dir(project_id: str) -> Path:
    """工程混音导出目录（不存在时创建）。"""
    directory = project_dir(project_id) / "mixdowns"
    directory.mkdir(parents=True, exist_ok=True)
    return directory


# ---------------------------------------------------------------------------
# 校验
# ---------------------------------------------------------------------------


def _schema_errors(project: dict) -> list[str]:
    errors = sorted(_VALIDATOR.iter_errors(project), key=lambda e: list(e.path))
    messages = []
    for error in errors[:8]:
        location = "/".join(str(part) for part in error.path) or "<root>"
        messages.append(f"{location}: {error.message}")
    return messages


def _is_safe_project_relative(path_value: str) -> bool:
    """asset.path 必须为项目内相对路径：禁止绝对路径与 ``..`` 段。"""
    if not isinstance(path_value, str) or not path_value.strip():
        return False
    normalized = path_value.replace("\\", "/")
    if normalized.startswith("/"):
        return False
    if Path(normalized).is_absolute():
        return False
    return ".." not in Path(normalized).parts


def validate_project(project: dict) -> None:
    """严格校验工程对象（schema + 项目内完整性约束）。

    Raises:
        ProjectValidationError: 任一校验不通过（消息含可读原因）。
    """
    if not isinstance(project, dict):
        raise ProjectValidationError("工程对象必须为 JSON 对象")

    schema_messages = _schema_errors(project)
    if schema_messages:
        raise ProjectValidationError("工程不符合契约: " + "; ".join(schema_messages))

    track_ids: set[str] = set()
    asset_ids: set[str] = set()

    for track in project["tracks"]:
        if track["id"] in track_ids:
            raise ProjectValidationError(f"轨道 id 重复: {track['id']}")
        track_ids.add(track["id"])
        clip_ids: set[str] = set()
        for clip in track["clips"]:
            if clip["id"] in clip_ids:
                raise ProjectValidationError(f"片段 id 在轨 {track['id']} 内重复: {clip['id']}")
            clip_ids.add(clip["id"])
            if clip["trim_out"] < clip["trim_in"]:
                raise ProjectValidationError(
                    f"片段 {clip['id']} 的 trim_out 必须 ≥ trim_in"
                    f"（{clip['trim_out']} < {clip['trim_in']}）"
                )

    for asset in project["assets"]:
        if asset["id"] in asset_ids:
            raise ProjectValidationError(f"素材 id 重复: {asset['id']}")
        asset_ids.add(asset["id"])
        if not _is_safe_project_relative(asset["path"]):
            raise ProjectValidationError(
                f"素材 {asset['id']} 的 path 非法（必须为项目内相对路径）: {asset['path']!r}"
            )

    for track in project["tracks"]:
        for clip in track["clips"]:
            if clip["asset_id"] not in asset_ids:
                raise ProjectValidationError(
                    f"片段 {clip['id']} 引用了不存在的素材: {clip['asset_id']}"
                )


# ---------------------------------------------------------------------------
# 原子读写
# ---------------------------------------------------------------------------


def _write_project(directory: Path, project: dict) -> None:
    """原子写 project.json（同目录临时文件 + os.replace）。"""
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / "project.json"
    temporary = directory / f".project.json.{uuid.uuid4().hex}.tmp"
    try:
        with open(temporary, "w", encoding="utf-8") as fp:
            json.dump(project, fp, ensure_ascii=False, indent=2)
            fp.flush()
            os.fsync(fp.fileno())
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


def _read_project(directory: Path) -> Optional[dict]:
    """读取 project.json；不存在返回 None，损坏抛 ProjectValidationError。

    返回值始终带 ``revision``（1.0.0 旧文件缺字段时按 1 补齐，不写回磁盘）。
    """
    target = directory / "project.json"
    if not target.is_file():
        return None
    try:
        with open(target, "r", encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError) as exc:
        raise ProjectValidationError(f"工程元数据损坏: {target} ({exc})") from exc
    if not isinstance(data, dict):
        raise ProjectValidationError(f"工程元数据损坏: {target}（根节点必须为对象）")
    return _normalize_revision(data)


# ---------------------------------------------------------------------------
# CRUD
# ---------------------------------------------------------------------------


def create_project(
    title: str = "未命名工程",
    *,
    sample_rate: int = 44100,
    tracks: Optional[list] = None,
    assets: Optional[list] = None,
    project_id: Optional[str] = None,
) -> dict:
    """创建工程并落盘 project.json（assets/ 目录同步创建）。

    Args:
        title: 工程名称
        sample_rate: 采样率（Hz，契约最小 8000）
        tracks: 轨道列表（每项须为契约完整对象，不自动补默认值）
        assets: 素材登记列表
        project_id: 指定 id（缺省生成 uuid4 hex）；非法或已存在抛错

    Raises:
        ProjectValidationError: 数据不符合契约
        ProjectConflict: project_id 已存在
    """
    new_id = project_id or uuid.uuid4().hex
    if not isinstance(new_id, str) or not _PROJECT_ID_PATTERN.match(new_id):
        raise ProjectValidationError(f"非法工程 id: {new_id!r}")

    directory = project_dir(new_id)
    if (directory / "project.json").exists():
        raise ProjectConflict(f"工程已存在: {new_id}")

    now = _now_iso()
    project = {
        "id": new_id,
        "title": title,
        "sample_rate": sample_rate,
        "created_at": now,
        "updated_at": now,
        "revision": 1,
        "tracks": copy.deepcopy(tracks or []),
        "assets": copy.deepcopy(assets or []),
    }
    validate_project(project)

    with _WRITE_LOCK:
        if (directory / "project.json").exists():
            raise ProjectConflict(f"工程已存在: {new_id}")
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "assets").mkdir(parents=True, exist_ok=True)
        _write_project(directory, project)
    logger.info("工程已创建: id=%s title=%r", new_id, title)
    return project


def get_project(project_id: str) -> dict:
    """读取工程对象。

    Raises:
        ProjectNotFound: 工程不存在 / id 非法
        ProjectValidationError: 元数据损坏
    """
    directory = project_dir(project_id)
    project = _read_project(directory)
    if project is None:
        raise ProjectNotFound(f"工程不存在: {project_id}")
    return project


def list_projects() -> list[dict]:
    """列出工程摘要（id 升序；损坏/非法的工程目录跳过并告警）。"""
    root = data_dir()
    if not root.exists():
        return []
    summaries: list[dict] = []
    for entry in sorted(root.iterdir(), key=lambda item: item.name):
        if not entry.is_dir() or not _PROJECT_ID_PATTERN.match(entry.name):
            continue
        try:
            project = _read_project(entry)
        except ProjectValidationError as exc:
            logger.warning("跳过损坏的工程目录 %s: %s", entry, exc)
            continue
        if project is None:
            continue
        summaries.append(
            {
                "id": project.get("id", entry.name),
                "title": project.get("title", ""),
                "sample_rate": project.get("sample_rate"),
                "created_at": project.get("created_at"),
                "updated_at": project.get("updated_at"),
                "revision": revision_of(project),
                "track_count": len(project.get("tracks", [])),
                "asset_count": len(project.get("assets", [])),
            }
        )
    return summaries


def update_project(
    project_id: str,
    patch: dict,
    *,
    expected_revision: Optional[int] = None,
) -> dict:
    """更新工程元数据（局部补丁或完整工程对象）。

    - 允许字段：title / sample_rate / tracks / assets（整体替换）；
    - id/created_at 若出现在请求体，必须与现有工程一致；updated_at 由服务端重写；
    - ``revision`` 为只读：请求体若携带且与磁盘当前值不符，按并发冲突（412）拒绝；
    - ``expected_revision``（API 层 If-Match）与磁盘当前 ``revision`` 不符 → 冲突；
      读-改-写全程在同一把写锁内完成，避免校验与写入之间的 TOCTOU 窗口；
    - 未知字段一律拒绝（拦截前端误传）；
    - 每次成功保存 ``revision = 当前 + 1``，写盘前重跑契约校验（revision ≥1）。

    Raises:
        ProjectNotFound: 工程不存在
        ProjectValidationError: 补丁非法或更新后不符合契约
        ProjectRevisionConflict: expected_revision 与当前 revision 不符
    """
    if not isinstance(patch, dict):
        raise ProjectValidationError("更新请求体必须为 JSON 对象")

    directory = project_dir(project_id)
    with _WRITE_LOCK:
        current = _read_project(directory)
        if current is None:
            raise ProjectNotFound(f"工程不存在: {project_id}")

        current_revision = revision_of(current)
        unknown = sorted(set(patch) - set(_UPDATABLE_FIELDS) - set(_READONLY_FIELDS))
        if unknown:
            raise ProjectValidationError(f"更新包含未知字段: {', '.join(unknown)}")
        if "id" in patch and patch["id"] != current["id"]:
            raise ProjectValidationError("禁止修改工程 id")
        if "created_at" in patch and patch["created_at"] != current["created_at"]:
            raise ProjectValidationError("禁止修改 created_at")
        if "revision" in patch and patch["revision"] != current_revision:
            raise ProjectRevisionConflict(current_revision, current.get("updated_at"))
        if expected_revision is not None and int(expected_revision) != current_revision:
            raise ProjectRevisionConflict(current_revision, current.get("updated_at"))

        merged = copy.deepcopy(current)
        for field_name in _UPDATABLE_FIELDS:
            if field_name in patch:
                merged[field_name] = copy.deepcopy(patch[field_name])
        merged["updated_at"] = _now_iso()
        merged["revision"] = _next_revision(current_revision)
        validate_project(merged)

        _write_project(directory, merged)
    logger.info(
        "工程已更新: id=%s revision=%s fields=%s",
        project_id,
        merged["revision"],
        sorted(set(patch) & set(_UPDATABLE_FIELDS)),
    )
    return merged


def delete_project(project_id: str) -> None:
    """删除工程目录（含 assets/ 与 mixdowns/）。

    Raises:
        ProjectNotFound: 工程不存在
    """
    directory = project_dir(project_id)
    if not (directory / "project.json").exists():
        raise ProjectNotFound(f"工程不存在: {project_id}")
    with _WRITE_LOCK:
        shutil.rmtree(directory)
    logger.info("工程已删除: id=%s", project_id)


def add_asset(project_id: str, asset: dict) -> dict:
    """登记素材到工程 assets[] 并原子落盘，返回更新后的素材条目。

    与 ``update_project`` 一致：读-改-写在写锁内完成，成功后 ``revision + 1``。

    Raises:
        ProjectNotFound: 工程不存在
        ProjectValidationError: 素材非法 / id 重复 / path 非法
    """
    if not isinstance(asset, dict):
        raise ProjectValidationError("素材必须为 JSON 对象")

    directory = project_dir(project_id)
    with _WRITE_LOCK:
        current = _read_project(directory)
        if current is None:
            raise ProjectNotFound(f"工程不存在: {project_id}")
        if any(existing["id"] == asset.get("id") for existing in current["assets"]):
            raise ProjectValidationError(f"素材 id 重复: {asset.get('id')!r}")

        merged = copy.deepcopy(current)
        merged["assets"].append(copy.deepcopy(asset))
        merged["updated_at"] = _now_iso()
        merged["revision"] = _next_revision(revision_of(current))
        validate_project(merged)

        _write_project(directory, merged)
    logger.info(
        "工程素材已登记: project=%s asset=%s path=%s revision=%s",
        project_id,
        asset.get("id"),
        asset.get("path"),
        merged["revision"],
    )
    return merged["assets"][-1]


def import_song_asset(project_id: str, song_id: str) -> dict:
    """把已合成歌曲的 ``final.wav`` 复制进工程 assets/ 并登记为素材。

    谱面轨（track.type=score）的 clip 可直接引用该素材；混音器对音频轨与谱面轨
    采用同一套 clip 语义（score 轨的差异仅在于前端由乐谱服务渲染，mixdown 只消费
    已合成的成品）。

    Raises:
        ProjectValidationError: song_id 非法 / 歌曲成品缺失 / 音频无法解析
        ProjectNotFound: 工程不存在
    """
    settings = get_settings()
    if not isinstance(song_id, str) or not re.match(r"^[A-Za-z0-9_-]{1,64}$", song_id):
        raise ProjectValidationError(f"非法歌曲 id: {song_id!r}")

    source = Path(settings.music.songs_dir) / song_id / "final.wav"
    if not source.is_file():
        raise ProjectValidationError(f"歌曲成品不存在: {source}")

    current = get_project(project_id)
    relative = f"assets/song_{song_id}.wav"
    existing = next((item for item in current["assets"] if item["path"] == relative), None)
    if existing is not None:
        return existing

    try:
        import soundfile as sf

        info = sf.info(str(source))
    except Exception as exc:  # noqa: BLE001 - 统一转为可读校验错误
        raise ProjectValidationError(f"歌曲成品无法解析: {source} ({exc})") from exc

    directory = project_dir(project_id)
    (directory / "assets").mkdir(parents=True, exist_ok=True)
    target = directory / relative
    temporary = target.with_suffix(".wav.part")
    shutil.copyfile(source, temporary)
    os.replace(temporary, target)

    asset = {
        "id": f"asset_{uuid.uuid4().hex[:12]}",
        "filename": "final.wav",
        "path": relative,
        "duration": round(info.frames / info.samplerate, 6),
        "sample_rate": int(info.samplerate),
        "channels": int(info.channels),
    }
    try:
        return add_asset(project_id, asset)
    except ProjectError:
        target.unlink(missing_ok=True)
        raise
