"""
草稿命令总线（模块3_草稿命令总线 · 新增）

实现 voicews_music.pyi 模块4 draft_registry 全部公开签名：
- DraftState TypedDict（内存注册表条目）
- create_draft / execute_command / get_draft / list_drafts
- delete_draft / submit_draft / sweep_expired_drafts
- load_draft（启动恢复 / 测试载入辅助；非 .pyi 公开契约，供注册表冷启动与单测断言）

行为基座（merged.md §3-4 + command-protocol.schema.json x-notes）：
- 原子性：args 校验（按 command 分发 args_<command> schema）→ 应用 → 整谱
  validate_score → undo 入栈 → version+1 → 原子落盘；任一步失败整体回滚，
  草稿状态不变，返回 success=false + 对应错误码
- 串行性：模块级单注册表 _REGISTRY + 模块级可重入锁 _LOCK（10#6）。公开入口
  统一经 `_synchronized` 串行化，不再依赖「单进程单线程/单时钟」假设：
  FastAPI 的 sync 端点在线程池执行，多线程可同时进入 execute_command
- 注册表生命周期：容量上限 _REGISTRY_MAX_ENTRIES（默认 64）+ LRU 淘汰；草稿
  始终已落盘，淘汰只丢 undo/redo 栈（get_draft 可按需重新载入）
- undo/redo 双栈：before 片段 = 整谱深拷贝（首版粗粒度，简单正确），上限
  undo_stack_limit（默认 100，内存不落盘，重启清空）；空栈空操作 success=true
  + version 不增；任何新编辑命令清空 redo 栈
- 原子落盘：{drafts_dir}/{draft_id}/draft.json，tempfile + os.replace；
  placeholder 标记等契约外字段写同目录 meta.json（draft.json 受
  additionalProperties=false 约束不得扩字段）
- 安全边界：draft_id 一律按 ^[0-9a-f]{32}$ 白名单 + realpath 根包含双检，
  不合法的删除请求直接视为"不存在"且不触盘
- TTL 清扫：按 updated_at 计算，draft_ttl_days 默认 7，0=不清扫

边界（AGENTS.md §2-3）：
- arrange_track 延迟导入 arranger.arrange_events / resolve_style（模块1 并行开发，
  测试用 unittest.mock 桩，不依赖真实 arranger 实现）
- 配置从 workstation.config.get_settings().music 读取；MusicConfig 未含的
  新增字段（drafts_dir / draft_ttl_days / undo_stack_limit / default_vocal_gain
  / default_accompaniment_gain）按 music-config.schema.json 默认值补齐
- submit_draft 物化 auto 轨 + 校验 + 经 SongPipelineService 提交真合成流水线
  （延迟导入 workstation.services.song_pipeline，返回映射保持 task_id/status 契约）
- 严格匹配 voicews_music.pyi 签名（参数名 / 类型 / 返回值 / 异常约定）
- 文件路径用 os.path.dirname(os.path.abspath(__file__)) 解析（rules-2）
"""
from __future__ import annotations

import asyncio
import copy
import functools
import json
import logging
import os
import re
import shutil
import tempfile
import threading
import uuid
from collections import deque
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Optional, TypedDict

from jsonschema import Draft7Validator
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT7

from workstation.music.chord import ChordParseError
from workstation.music.score import validate_score

# ScoreV2 = dict[str, Any]（voicews_music.pyi 类型别名，运行时等价 dict；不从 score.py 导入）
ScoreV2 = dict

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# 路径解析（rules-2：禁止相对路径字符串拼接，逐层 dirname 定位）
# ---------------------------------------------------------------------------

_MUSIC_DIR = os.path.dirname(os.path.abspath(__file__))
# _MUSIC_DIR = .../CX-VoiceWorkStation/workstation/music
_PROJECT_ROOT = os.path.dirname(os.path.dirname(_MUSIC_DIR))  # CX-VoiceWorkStation
from workstation.contracts import contract_path

_COMMAND_PROTOCOL_PATH = contract_path("command-protocol.schema.json")

# ---------------------------------------------------------------------------
# 配置默认值（music-config.schema.json default；MusicConfig 缺字段时补齐）
# ---------------------------------------------------------------------------

_CONFIG_DEFAULTS: dict[str, Any] = {
    "drafts_dir": "data/music/drafts",
    "draft_ttl_days": 7,
    "undo_stack_limit": 100,
    "default_vocal_gain": 1.0,
    "default_accompaniment_gain": 0.8,
}


def _music_config() -> Any:
    """读取 MusicConfig（延迟导入，避免循环依赖）"""
    from workstation.config import get_settings

    return get_settings().music


def _config_value(field: str) -> Any:
    """从 MusicConfig 取字段；缺失或 None 时回退到 music-config.schema.json 默认值"""
    val = getattr(_music_config(), field, None)
    if val is None:
        return _CONFIG_DEFAULTS[field]
    return val


def _drafts_dir_abs() -> str:
    """草稿落盘根目录绝对路径（相对路径相对 CX-O-VoiceWorkStation 项目根解析）"""
    cfg_dir = _config_value("drafts_dir")
    if os.path.isabs(cfg_dir):
        return cfg_dir
    return os.path.join(_PROJECT_ROOT, cfg_dir)


def _ttl_days() -> int:
    return int(_config_value("draft_ttl_days"))


def _undo_limit() -> int:
    return int(_config_value("undo_stack_limit"))


# ---------------------------------------------------------------------------
# 命令清单 + args schema 加载（单一真相源 = 冻结契约 command-protocol.schema.json）
# ---------------------------------------------------------------------------

_COMMANDS: tuple[str, ...] = (
    "create_draft", "get_draft",
    "add_note", "update_note", "move_note", "delete_note", "set_lyric",
    "add_chord", "update_chord", "delete_chord",
    "add_track", "remove_track", "set_track_instrument", "set_track_mode",
    "rename_track", "arrange_track", "set_track_mix", "set_bpm",
    "undo", "redo", "validate_draft", "submit_draft",
)

# 编辑类命令（入 undo 栈 + version+1 + 清空 redo 栈）
_EDIT_COMMANDS: frozenset[str] = frozenset({
    "add_note", "update_note", "move_note", "delete_note", "set_lyric",
    "add_chord", "update_chord", "delete_chord",
    "add_track", "remove_track", "set_track_instrument", "set_track_mode",
    "rename_track", "arrange_track", "set_track_mix", "set_bpm",
})


def _load_protocol() -> dict:
    """加载冻结契约 command-protocol.schema.json"""
    with open(_COMMAND_PROTOCOL_PATH, "r", encoding="utf-8") as fp:
        return json.load(fp)


# 协议文档与 args 校验器均惰性构建（首次使用时加载并缓存）：
# 1. 契约文件缺失 / 损坏时不在模块导入期崩掉——降级为跳过 args 校验并 log 警告；
# 2. jsonschema>=4.18 已弃用 RefResolver，args 子 schema 的 "#/definitions/..."
#    内部引用改经 referencing Registry 承载协议根文档解析（基座校验器
#    evolve 继承，等价旧 RefResolver.from_schema(_PROTOCOL) 语义）。
_PROTOCOL: Optional[dict] = None
_PROTOCOL_LOAD_FAILED: bool = False
_ARGS_VALIDATORS: Optional[dict[str, Draft7Validator]] = None

# 协议根文档注册 URN（固定锚点，仅作 Registry 内寻址，不参与校验语义）
_PROTOCOL_URN = "urn:cxo:command-protocol"


def _get_protocol() -> dict:
    """惰性加载协议文档并缓存；加载失败降级为空文档（args 校验跳过）并警告"""
    global _PROTOCOL, _PROTOCOL_LOAD_FAILED
    if _PROTOCOL is None and not _PROTOCOL_LOAD_FAILED:
        try:
            _PROTOCOL = _load_protocol()
        except Exception as exc:
            _PROTOCOL_LOAD_FAILED = True
            logger.warning(
                "command-protocol.schema.json 加载失败，args 校验降级为跳过: %s", exc
            )
    return _PROTOCOL if _PROTOCOL is not None else {}


def _get_args_validators() -> dict[str, Draft7Validator]:
    """惰性构建全部命令的 args 校验器（依赖协议加载，单次构建缓存）"""
    global _ARGS_VALIDATORS
    if _ARGS_VALIDATORS is None:
        protocol = _get_protocol()
        # default_specification=DRAFT7：协议加载失败降级为空文档（无 $schema 可
        # 检测）时 from_contents 也能构建，保证降级路径本身不崩
        registry = Registry().with_resource(
            _PROTOCOL_URN,
            Resource.from_contents(protocol, default_specification=DRAFT7),
        )
        base = Draft7Validator(protocol, registry=registry)
        validators: dict[str, Draft7Validator] = {}
        for cmd in _COMMANDS:
            # create_draft/get_draft 等若协议未定义独立 args schema，用空 schema 放行
            schema = protocol.get("definitions", {}).get(f"args_{cmd}")
            if schema is None:
                schema = {"type": "object"}
            # evolve 继承以协议根为基座的 resolver：子 schema 的 "#/definitions/..."
            # 相对协议根解析（等价旧 RefResolver.from_schema 语义）
            validators[cmd] = base.evolve(schema=schema)
        _ARGS_VALIDATORS = validators
    return _ARGS_VALIDATORS


# ---------------------------------------------------------------------------
# DraftState TypedDict（voicews_music.pyi 模块4）
# ---------------------------------------------------------------------------


class DraftState(TypedDict):
    """内存注册表条目（undo/redo 栈不落盘，服务重启后清空）"""

    draft_id: str
    score: ScoreV2
    version: int            # 单调递增，每次成功执行编辑命令 +1
    undo_stack: list[Any]   # 逆操作 before 片段（整谱深拷贝），上限 undo_stack_limit
    redo_stack: list[Any]
    updated_at: str         # ISO 8601
    placeholder: bool       # 空白草稿占位标记（草稿级显式状态，非按音符内容反推）


# ---------------------------------------------------------------------------
# 空白草稿占位（merged.md §3 + command-protocol x-notes）
#
# P1 #10：占位是"草稿级状态"，由 DraftState["placeholder"] 显式承载（空白草稿
# 置 True，任一编辑命令成功后置 False）。_is_placeholder_melody 仅保留给
# "旧版草稿缺 meta.json"时的一次性内容推断，不再参与在线判定——否则用户真实
# 输入的 [C4, 4] 会被首个 add_note 静默清掉。
# ---------------------------------------------------------------------------

_PLACEHOLDER_NOTE: dict[str, Any] = {"pitch": "C4", "beats": 4, "lyric": ""}


def _blank_score() -> dict:
    """空白草稿种子：melody 置 C4 全音符占位（满足 score v2 melody minItems=1）"""
    return {
        "title": "未命名",
        "bpm": 120,
        "time_signature": "4/4",
        "key": "C",
        "melody": [copy.deepcopy(_PLACEHOLDER_NOTE)],
        "chords": [],
        "accompaniment_tracks": [],
    }


def _is_placeholder_melody(melody: Any) -> bool:
    """legacy 推断：melody 是否为"空白草稿占位"形状（仅旧草稿缺 meta.json 时用）"""
    return (
        isinstance(melody, list)
        and len(melody) == 1
        and isinstance(melody[0], dict)
        and melody[0].get("pitch") == "C4"
        and melody[0].get("beats") == 4
        and melody[0].get("lyric", "") == ""
    )


# ---------------------------------------------------------------------------
# 内存注册表（模块级单例，单进程内按草稿串行）
# ---------------------------------------------------------------------------

_REGISTRY: dict[str, DraftState] = {}

# 内存注册表条目上限（P2：原先只增不减）。超限按 LRU 淘汰——草稿始终已落盘，
# 淘汰只丢 undo/redo 栈（与重启语义一致），get_draft 可再按需载入。
# 注：music-config.schema.json 暂无该字段，故在代码侧给定默认值；如需配置化
# 请走 s0601 增补配置契约（本任务不改契约）。
_REGISTRY_MAX_ENTRIES = 64

# 10#6：注册表互斥（可重入——execute_command → get_draft / submit_draft 内部复用同一把锁）。
# 串行性从「单进程单线程」升级为「单进程按锁串行」：FastAPI 的 sync 端点在线程池执行，
# 多线程可同时进入 execute_command，`state["version"] += 1` / undo 栈 append 是非原子
# 读改写，无锁时会丢更新与产生重复 version。可重入锁保证同线程内嵌套调用不自杀。
_LOCK = threading.RLock()

# 14#B-1：TTL/损坏清扫产生的删除通知（有界、进程内、不落盘、不加契约）。
# 只由清扫写入；用户主动 delete_draft 不写（那属于用户可见的操作）。
_EXPIRED_NOTICE_LIMIT = 20
_EXPIRED_NOTICES: deque[dict[str, Any]] = deque(maxlen=_EXPIRED_NOTICE_LIMIT)


def _synchronized(fn):
    """以模块级可重入锁串行化注册表读改写（10#6 最小互斥）。

    仅包裹公开入口，内部私有函数不加锁（由调用方已持锁）；``functools.wraps``
    保留 ``__wrapped__``，故 ``inspect.signature`` 仍能匹配 .pyi 存根签名。
    """

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        with _LOCK:
            return fn(*args, **kwargs)

    return wrapper


def _record_expired_notice(draft_id: str, reason: str = "expired") -> None:
    """登记一条「草稿已被后台清理」通知（仅清扫路径调用，有界丢弃最旧）。"""
    _EXPIRED_NOTICES.append(
        {"draft_id": draft_id, "reason": reason, "deleted_at": _now_iso()}
    )
    logger.info("草稿被清扫并登记删除通知: %s（reason=%s）", draft_id, reason)


@_synchronized
def take_expired_notices() -> list[dict]:
    """取走并清空删除通知队列（取走即清，不落盘）。

    非 ``voicews_music.pyi`` 公开契约（与 ``load_draft`` 同类：注册表内部辅助），
    供 ``GET /api/music/drafts?with_expired=true`` 消费；返回
    ``[{draft_id, reason, deleted_at}]``，最多 ``_EXPIRED_NOTICE_LIMIT`` 条。

    Raises:
        无
    """
    notices = list(_EXPIRED_NOTICES)
    _EXPIRED_NOTICES.clear()
    return notices


def _touch_registry(draft_id: str) -> None:
    """标记草稿为最近使用（dict 保序：pop + 重新插入即移到末尾）"""
    state = _REGISTRY.pop(draft_id, None)
    if state is not None:
        _REGISTRY[draft_id] = state


def _evict_registry_if_needed(protect: Optional[str] = None) -> None:
    """
    容量超限时按 LRU 淘汰内存条目（越靠前越久未使用）。

    - 第一轮只淘汰 undo/redo 双栈全空者：不损失撤销语义；
    - 第二轮仍超限则淘汰最久未用（磁盘为准，可按需重载）；
    - protect（刚创建/刚载入的 draft_id）永不淘汰。
    """
    limit = _REGISTRY_MAX_ENTRIES
    if len(_REGISTRY) <= limit:
        return
    idle_first = [
        did
        for did, st in _REGISTRY.items()
        if did != protect and not st["undo_stack"] and not st["redo_stack"]
    ]
    for draft_id in [*idle_first, *list(_REGISTRY)]:
        if len(_REGISTRY) <= limit:
            return
        if draft_id == protect:
            continue
        if _REGISTRY.pop(draft_id, None) is not None:
            logger.debug("草稿注册表容量淘汰: %s（上限 %d）", draft_id, limit)


# ---------------------------------------------------------------------------
# 命令内错误（经错误码表达，不抛出 execute_command）
# ---------------------------------------------------------------------------


class _CommandError(Exception):
    """命令应用阶段错误：携带错误码 + payload"""

    def __init__(self, code: str, message: str, details: Optional[dict] = None):
        self.code = code
        self.message = message
        self.details = details or {}
        super().__init__(message)


# ---------------------------------------------------------------------------
# 时间 / 路径辅助
# ---------------------------------------------------------------------------


def _now_iso() -> str:
    """本地时区 ISO8601 时间戳（秒级）"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _emit_draft_event(action: str, state: DraftState) -> None:
    """发布 `draft.updated` 事件（失败静默，绝不影响命令语义）。"""
    try:
        from workstation.events import publish

        publish(
            "draft.updated",
            {
                "action": action,
                "draft_id": state["draft_id"],
                "version": state["version"],
                "title": state["score"].get("title", ""),
                "updated_at": state["updated_at"],
            },
        )
    except Exception as exc:  # 事件总线为旁路，不参与业务事务
        logger.debug("draft.updated 事件发布失败: %s", exc)


def _format_json_path(err: Any) -> str:
    """jsonschema absolute_path → 可读字段定位"""
    parts: list[str] = []
    for node in err.absolute_path:
        if isinstance(node, int):
            parts.append(f"[{node}]")
        elif parts:
            parts.append(f".{node}")
        else:
            parts.append(str(node))
    return "".join(parts) if parts else "$"


def _draft_file_path(draft_id: str) -> Optional[str]:
    """
    draft_id → `{drafts_root}/{draft_id}/draft.json`；非法 id 返回 None（调用方须视为"不存在"）。

    读/写/删同口径（N-3）：复用 `_draft_dir_in_root()` 的白名单 + realpath 包含双检，
    非法 id 时**不产生任何路径**，杜绝 `../` / 盘符 / 大写 hex 等形态越界读写草稿根外文件。
    合法 id 的行为（含草稿目录尚未创建时）与旧实现逐字一致。
    """
    draft_dir = _draft_dir_in_root(draft_id)
    if draft_dir is None:
        return None
    return os.path.join(draft_dir, "draft.json")


# ---------------------------------------------------------------------------
# draft_id 白名单 + 路径包含双检（P0-3：删除草稿路径穿越）
# ---------------------------------------------------------------------------

# create_draft 恒生成 uuid4().hex（32 位小写十六进制），据此做严格白名单
_DRAFT_ID_RE = re.compile(r"^[0-9a-f]{32}$")


def _draft_dir_in_root(draft_id: str) -> Optional[str]:
    """
    draft_id → 草稿目录绝对路径；不合法返回 None（调用方须视为"不存在"且不触盘）。

    双重校验：①`^[0-9a-f]{32}$` 白名单（排除 `..` / 绝对路径 / 分隔符）；
    ②`realpath` 后 `Path.is_relative_to(root)` 且 target != root（纵深防御，
    即使白名单被放宽也挡住根外目标）。
    """
    if not isinstance(draft_id, str) or _DRAFT_ID_RE.match(draft_id) is None:
        return None
    root = Path(os.path.realpath(_drafts_dir_abs()))
    target = Path(os.path.realpath(os.path.join(str(root), draft_id)))
    try:
        if target == root or not target.is_relative_to(root):
            return None
    except (TypeError, ValueError):  # pragma: no cover（防御 Path 语义异常）
        return None
    return str(target)


# 旁路元数据（draft.json 受契约 additionalProperties=false 约束，不得扩字段）
_META_FILENAME = "meta.json"


def _draft_meta_path(draft_id: str) -> Optional[str]:
    """
    草稿旁路元数据文件路径（与 draft.json 同目录，随草稿目录一起删除）。

    与 `_draft_file_path` 同口径：非法 id 返回 None，不产生越界路径（N-3）。
    """
    draft_dir = _draft_dir_in_root(draft_id)
    if draft_dir is None:
        return None
    return os.path.join(draft_dir, _META_FILENAME)


def _read_placeholder_meta(draft_id: str) -> Optional[bool]:
    """读取 meta.json 的 placeholder；非法 id/缺失/损坏/类型不符返回 None（由调用方推断）"""
    meta_path = _draft_meta_path(draft_id)
    if meta_path is None:
        return None
    try:
        with open(meta_path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError):
        return None
    value = data.get("placeholder") if isinstance(data, dict) else None
    return value if isinstance(value, bool) else None


def _write_placeholder_meta(draft_id: str, placeholder: bool) -> None:
    """best-effort 落盘 placeholder 标记（原子写；失败仅 debug 日志，不影响命令语义）"""
    meta_path = _draft_meta_path(draft_id)
    if meta_path is None:
        logger.debug("草稿 meta 写入跳过（非法 draft_id）: %r", draft_id)
        return
    meta_dir = os.path.dirname(meta_path)
    try:
        os.makedirs(meta_dir, exist_ok=True)
        fd, tmp_path = tempfile.mkstemp(dir=meta_dir, prefix=".tmp_meta_", suffix=".json")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fp:
                json.dump({"placeholder": bool(placeholder)}, fp)
            os.replace(tmp_path, meta_path)
        except Exception:
            if os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
            raise
    except Exception as exc:
        logger.debug("草稿 meta 写入失败: draft_id=%s (%s)", draft_id, exc)


# ---------------------------------------------------------------------------
# 原子落盘（tempfile + os.replace）
# ---------------------------------------------------------------------------


def _persist(state: DraftState) -> None:
    """将草稿快照原子写入 {drafts_dir}/{draft_id}/draft.json"""
    draft_path = _draft_file_path(state["draft_id"])
    if draft_path is None:
        # 仅注册表内（create_draft 生成的 uuid4().hex）草稿会走到落盘；非法 id 直接扩展为失败，
        # 交由调用方既有的 except 收敛（不 makedirs、不落盘）。
        raise ValueError(f"非法 draft_id，拒绝落盘: {state['draft_id']!r}")
    draft_dir = os.path.dirname(draft_path)
    os.makedirs(draft_dir, exist_ok=True)
    data = {
        "draft_id": state["draft_id"],
        "score": state["score"],
        "version": state["version"],
        "updated_at": state["updated_at"],
    }
    fd, tmp_path = tempfile.mkstemp(dir=draft_dir, prefix=".tmp_", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fp:
            json.dump(data, fp, ensure_ascii=False, indent=2)
        os.replace(tmp_path, draft_path)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise
    # 契约外字段走旁路 meta.json（内部已吞异常，不会让已提交的 draft.json 反被回滚）
    _write_placeholder_meta(state["draft_id"], bool(state.get("placeholder", False)))


# ---------------------------------------------------------------------------
# CommandResult 形状辅助（command-protocol.schema.json definitions.command_result）
# ---------------------------------------------------------------------------


def _ok(state: DraftState, changed_paths: list[str], result: Optional[dict]) -> dict:
    res: dict[str, Any] = {
        "success": True,
        "draft_id": state["draft_id"],
        "version": state["version"],
        "snapshot": copy.deepcopy(state["score"]),
        "changed_paths": changed_paths,
    }
    if result is not None:
        res["result"] = result
    return res


def _fail(
    code: str,
    message: str,
    details: Optional[dict] = None,
    draft_id: str = "",
) -> dict:
    res: dict[str, Any] = {
        "success": False,
        "draft_id": draft_id,
        "error": {"code": code, "message": message},
    }
    if details:
        res["error"]["details"] = details
    return res


# ---------------------------------------------------------------------------
# track / note 寻址辅助（command-protocol x-notes 寻址语义）
# ---------------------------------------------------------------------------


def _find_track(score: dict, track_ref: str) -> tuple[int, dict]:
    """
    track 寻址：返回 (track_idx, track_dict)。
    track_ref="melody" 返回 (-1, {}) 表示主旋律轨（调用方分支处理）。
    非 "melody" 必须命中某伴奏轨 id，否则抛 TRACK_NOT_FOUND。
    """
    if track_ref == "melody":
        return -1, {}
    return _find_track_by_id(score, track_ref)


def _find_track_by_id(score: dict, track_id: str) -> tuple[int, dict]:
    """伴奏轨 id 寻址（用于 track 类命令，track_id 不可能是 "melody"）"""
    for idx, track in enumerate(score.get("accompaniment_tracks", [])):
        if track.get("id") == track_id:
            return idx, track
    raise _CommandError(
        "TRACK_NOT_FOUND",
        f"轨道不存在: {track_id!r}",
        {"track": track_id},
    )


def _sort_track_events(track: dict) -> None:
    """伴奏轨 events 按 offset 升序（note_id 寻址基准）"""
    track.setdefault("events", []).sort(key=lambda e: e.get("offset", 0))


def _track_path_prefix(track_idx: int) -> str:
    """changed_paths 前缀：melody 轨用 melody，伴奏轨用 accompaniment_tracks[idx]"""
    return "melody" if track_idx < 0 else f"accompaniment_tracks[{track_idx}]"


# ---------------------------------------------------------------------------
# 命令应用（在 state.score 上原地修改；失败由 _execute_edit 回滚）
# ---------------------------------------------------------------------------

# 返回 (changed_paths, result, noop)；noop=True 表示空操作（幂等不增 version）


def _cmd_add_note(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    score = state["score"]
    track_ref = args["track"]
    pitch = args["pitch"]
    beats = args["beats"]
    track_idx, track = _find_track(score, track_ref)

    if track_idx < 0:
        # melody 轨：顺序累加定位，追加到末尾；空白草稿占位按草稿级标记替换
        # （P1 #10：不再按音符内容反推，用户真实 [C4,4] 不会被静默清掉）
        melody = score.setdefault("melody", [])
        if state.get("placeholder"):
            melody.clear()
        note = {"pitch": pitch, "beats": beats, "lyric": args.get("lyric", "")}
        melody.append(note)
        changed = [f"melody[{len(melody) - 1}]"]
    else:
        # 伴奏轨：显式 offset 定位（缺省=追加到轨尾 max(offset+beats)）
        events = track.setdefault("events", [])
        if "offset" in args and args["offset"] is not None:
            offset = args["offset"]
        else:
            offset = max((e.get("offset", 0) + e.get("beats", 0) for e in events), default=0)
        note = {"pitch": pitch, "beats": beats, "offset": offset, "velocity": 64}
        events.append(note)
        _sort_track_events(track)
        pos = events.index(note)
        changed = [f"accompaniment_tracks[{track_idx}].events[{pos}]"]
    return changed, None, False


def _cmd_update_note(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    score = state["score"]
    track_ref = args["track"]
    note_id = args["note_id"]
    patch = args["patch"]
    track_idx, track = _find_track(score, track_ref)

    if track_idx < 0:
        melody = score.get("melody", [])
        if note_id < 0 or note_id >= len(melody):
            raise _CommandError(
                "NOTE_NOT_FOUND",
                f"音符不存在: melody[{note_id}]",
                {"track": "melody", "note_id": note_id},
            )
        target = melody[note_id]
        for key in ("pitch", "beats", "lyric"):
            if key in patch:
                target[key] = patch[key]
        # offset 仅伴奏轨有效，melody 轨忽略
        changed = [f"melody[{note_id}]"]
    else:
        events = track.setdefault("events", [])
        if note_id < 0 or note_id >= len(events):
            raise _CommandError(
                "NOTE_NOT_FOUND",
                f"音符不存在: track={track_ref!r} note_id={note_id}",
                {"track": track_ref, "note_id": note_id},
            )
        target = events[note_id]
        for key in ("pitch", "beats", "offset", "velocity"):
            if key in patch:
                target[key] = patch[key]
        _sort_track_events(track)
        # 重排后 note_id 可能失效：按对象恒等重算实际位置（P2：changed_paths 曾指向错误事件）
        pos = next((i for i, e in enumerate(events) if e is target), note_id)
        changed = [f"accompaniment_tracks[{track_idx}].events[{pos}]"]
    return changed, None, False


def _cmd_move_note(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    score = state["score"]
    track_ref = args["track"]
    note_id = args["note_id"]
    new_offset = args["new_offset"]
    new_pitch = args.get("new_pitch")
    track_idx, track = _find_track(score, track_ref)

    if track_idx < 0:
        # melody 轨语义：移动到序号位置（重排）
        melody = score.get("melody", [])
        if note_id < 0 or note_id >= len(melody):
            raise _CommandError(
                "NOTE_NOT_FOUND",
                f"音符不存在: melody[{note_id}]",
                {"track": "melody", "note_id": note_id},
            )
        target_pos = max(0, min(int(new_offset), len(melody) - 1))
        note = melody.pop(note_id)
        if new_pitch is not None:
            note["pitch"] = new_pitch
        melody.insert(target_pos, note)
        changed = [f"melody[{target_pos}]"]
    else:
        events = track.setdefault("events", [])
        if note_id < 0 or note_id >= len(events):
            raise _CommandError(
                "NOTE_NOT_FOUND",
                f"音符不存在: track={track_ref!r} note_id={note_id}",
                {"track": track_ref, "note_id": note_id},
            )
        target = events[note_id]
        target["offset"] = new_offset
        if new_pitch is not None:
            target["pitch"] = new_pitch
        _sort_track_events(track)
        pos = events.index(target)
        changed = [f"accompaniment_tracks[{track_idx}].events[{pos}]"]
    return changed, None, False


def _cmd_delete_note(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    """幂等设计：note_id 越界=空操作成功（不报 NOTE_NOT_FOUND）"""
    score = state["score"]
    track_ref = args["track"]
    note_id = args["note_id"]
    track_idx, track = _find_track(score, track_ref)

    if track_idx < 0:
        melody = score.get("melody", [])
        if note_id < 0 or note_id >= len(melody):
            return [], None, True  # 空操作成功
        melody.pop(note_id)
        changed = [f"melody[{note_id}]"]
    else:
        events = track.setdefault("events", [])
        if note_id < 0 or note_id >= len(events):
            return [], None, True  # 空操作成功
        events.pop(note_id)
        changed = [f"accompaniment_tracks[{track_idx}].events[{note_id}]"]
    return changed, None, False


def _cmd_set_lyric(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    """set_lyric 仅作用于 melody 轨（command-protocol args_set_lyric 无 track 字段）"""
    score = state["score"]
    note_id = args["note_id"]
    lyric = args["lyric"]
    melody = score.get("melody", [])
    if note_id < 0 or note_id >= len(melody):
        raise _CommandError(
            "NOTE_NOT_FOUND",
            f"音符不存在: melody[{note_id}]",
            {"track": "melody", "note_id": note_id},
        )
    melody[note_id]["lyric"] = lyric
    return [f"melody[{note_id}]"], None, False


def _cmd_add_chord(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    score = state["score"]
    chords = score.setdefault("chords", [])
    chord = {"chord": args["chord"], "beats": args["beats"]}
    if "index" in args and args["index"] is not None:
        idx = min(max(0, args["index"]), len(chords))
        chords.insert(idx, chord)
    else:
        chords.append(chord)
        idx = len(chords) - 1
    return [f"chords[{idx}]"], None, False


def _cmd_update_chord(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    score = state["score"]
    idx = args["index"]
    patch = args["patch"]
    chords = score.get("chords", [])
    if idx < 0 or idx >= len(chords):
        raise _CommandError(
            "CHORD_NOT_FOUND",
            f"和弦不存在: chords[{idx}]",
            {"index": idx},
        )
    target = chords[idx]
    for key in ("chord", "beats"):
        if key in patch:
            target[key] = patch[key]
    return [f"chords[{idx}]"], None, False


def _cmd_delete_chord(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    score = state["score"]
    idx = args["index"]
    chords = score.get("chords", [])
    if idx < 0 or idx >= len(chords):
        raise _CommandError(
            "CHORD_NOT_FOUND",
            f"和弦不存在: chords[{idx}]",
            {"index": idx},
        )
    chords.pop(idx)
    return [f"chords[{idx}]"], None, False


def _gen_track_id(score: dict) -> str:
    """生成草稿内唯一的伴奏轨 id（trk_<8hex>；冲突重试）"""
    existing = {t.get("id") for t in score.get("accompaniment_tracks", [])}
    while True:
        tid = "trk_" + uuid.uuid4().hex[:8]
        if tid not in existing:
            return tid


def _cmd_add_track(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    score = state["score"]
    tracks = score.setdefault("accompaniment_tracks", [])
    track_id = _gen_track_id(score)
    new_track = {
        "id": track_id,
        "name": args["name"],
        "program": args["program"],
        "mode": args["mode"],
        "style": args.get("style", ""),
        "volume": 100,
        "pan": 64,
        "events": [],
    }
    tracks.append(new_track)
    idx = len(tracks) - 1
    return [f"accompaniment_tracks[{idx}]"], {"track_id": track_id}, False


def _cmd_remove_track(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    """幂等设计：track_id 不存在=空操作成功（对齐 delete_note 范式 + x-notes 幂等性）"""
    score = state["score"]
    track_id = args["track_id"]
    tracks = score.get("accompaniment_tracks", [])
    for idx, track in enumerate(tracks):
        if track.get("id") == track_id:
            tracks.pop(idx)
            return [f"accompaniment_tracks[{idx}]"], None, False
    return [], None, True  # 空操作成功


def _cmd_set_track_instrument(
    state: DraftState, args: dict
) -> tuple[list[str], Optional[dict], bool]:
    score = state["score"]
    track_id = args["track_id"]
    program = args["program"]
    idx, track = _find_track_by_id(score, track_id)
    track["program"] = program
    return [f"accompaniment_tracks[{idx}].program"], None, False


def _cmd_set_track_mode(
    state: DraftState, args: dict
) -> tuple[list[str], Optional[dict], bool]:
    """
    auto/manual 切换：
    - 切 manual 时：若轨为 auto 且 events 为空，先按 chords+style 物化生成结果再切换
    - 切 auto 时：保留 events 作为微调基线，style 不变
    """
    score = state["score"]
    track_id = args["track_id"]
    new_mode = args["mode"]
    idx, track = _find_track_by_id(score, track_id)
    old_mode = track.get("mode", "manual")
    if new_mode == "manual" and old_mode == "auto" and not track.get("events"):
        # 物化 auto 轨（events 空 → 按 chords+style 生成）
        _materialize_track(score, track)
    track["mode"] = new_mode
    return [f"accompaniment_tracks[{idx}].mode"], None, False


def _cmd_rename_track(
    state: DraftState, args: dict
) -> tuple[list[str], Optional[dict], bool]:
    """重命名伴奏轨或主旋律；与当前名相同=空操作成功（幂等，version 不增）"""
    score = state["score"]
    track_id = args["track_id"]
    name = args["name"]
    if track_id == "melody":
        current = score.get("melody_name", "主旋律")
        if current == name:
            return [], None, True  # 空操作成功
        score["melody_name"] = name
        return ["melody_name"], None, False
    idx, track = _find_track_by_id(score, track_id)
    if track.get("name") == name:
        return [], None, True  # 空操作成功
    track["name"] = name
    return [f"accompaniment_tracks[{idx}].name"], None, False


def _cmd_arrange_track(
    state: DraftState, args: dict
) -> tuple[list[str], Optional[dict], bool]:
    """
    按和弦骨架重生成 auto 轨 events 并物化写入。
    - 仅 auto 轨可用，manual 轨报 TRACK_MODE_INVALID
    - style 缺省用轨当前 style（含空串回退规则）
    - arranger.ValueError → STYLE_UNKNOWN
    """
    score = state["score"]
    track_id = args["track_id"]
    idx, track = _find_track_by_id(score, track_id)
    if track.get("mode") != "auto":
        raise _CommandError(
            "TRACK_MODE_INVALID",
            f"arrange_track 仅 auto 轨可用: track_id={track_id!r} mode={track.get('mode')!r}",
            {"track_id": track_id, "mode": track.get("mode")},
        )
    style = args.get("style")
    if style is not None:
        track["style"] = style  # 同时更新轨 style 字段
    _materialize_track(score, track)
    return (
        [f"accompaniment_tracks[{idx}].events"],
        # 事件值均为标量，浅拷贝已足够隔离（避免对整段 events 再 deepcopy 一次）
        {"events": [dict(e) for e in track.get("events", [])]},
        False,
    )


def _cmd_set_track_mix(
    state: DraftState, args: dict
) -> tuple[list[str], Optional[dict], bool]:
    score = state["score"]
    track_id = args["track_id"]
    idx, track = _find_track_by_id(score, track_id)
    changed: list[str] = []
    if "volume" in args and args["volume"] is not None:
        track["volume"] = args["volume"]
        changed.append(f"accompaniment_tracks[{idx}].volume")
    if "pan" in args and args["pan"] is not None:
        track["pan"] = args["pan"]
        changed.append(f"accompaniment_tracks[{idx}].pan")
    if not changed:
        changed.append(f"accompaniment_tracks[{idx}]")
    return changed, None, False


def _cmd_set_bpm(state: DraftState, args: dict) -> tuple[list[str], Optional[dict], bool]:
    """set_bpm：修改草稿 BPM；与当前值相同=幂等空操作（version 不增）"""
    score = state["score"]
    bpm = args["bpm"]
    current = score.get("bpm", 120)
    if abs(float(current) - float(bpm)) < 1e-9:
        return [], None, True
    score["bpm"] = bpm
    return ["bpm"], None, False


# 命令分发表（编辑类命令）
_APPLY_DISPATCH: dict[str, Any] = {
    "add_note": _cmd_add_note,
    "update_note": _cmd_update_note,
    "move_note": _cmd_move_note,
    "delete_note": _cmd_delete_note,
    "set_lyric": _cmd_set_lyric,
    "add_chord": _cmd_add_chord,
    "update_chord": _cmd_update_chord,
    "delete_chord": _cmd_delete_chord,
    "add_track": _cmd_add_track,
    "remove_track": _cmd_remove_track,
    "set_track_instrument": _cmd_set_track_instrument,
    "set_track_mode": _cmd_set_track_mode,
    "rename_track": _cmd_rename_track,
    "arrange_track": _cmd_arrange_track,
    "set_track_mix": _cmd_set_track_mix,
    "set_bpm": _cmd_set_bpm,
}


# ---------------------------------------------------------------------------
# arranger 延迟导入 + auto 轨物化
# ---------------------------------------------------------------------------


def _import_arranger() -> Any:
    """
    延迟导入 arranger 模块（模块1 并行开发，可能尚未落位）。
    测试用 unittest.mock.patch 住本函数返回的模块的 arrange_events / resolve_style。
    """
    from workstation.music import arranger  # noqa: WPS433（延迟导入，断开加载期依赖）

    return arranger


# P1 #12：无上限输入护栏（和弦 beats 无上界时事件数线性爆炸，同步阻塞命令总线）
_MAX_TRACK_BEATS = 4096.0      # 单轨和弦骨架总拍数上限（约 1024 小节 4/4）
_MAX_GENERATED_EVENTS = 8192   # 单轨一次物化生成事件数上限


def _chords_total_beats(score: dict) -> float:
    """和弦骨架总拍数（非法 beats 转 SCORE_VALIDATION_FAILED，不抛 KeyError/TypeError）"""
    total = 0.0
    for idx, chord in enumerate(score.get("chords", []) or []):
        try:
            beats = float(chord.get("beats", 0))
        except (AttributeError, TypeError, ValueError) as exc:
            raise _CommandError(
                "SCORE_VALIDATION_FAILED",
                f"和弦骨架非法：chords[{idx}].beats 不是数值",
                {"field": f"chords[{idx}].beats"},
            ) from exc
        total += beats
    return total


def _materialize_track(score: dict, track: dict) -> None:
    """
    按和弦骨架 + 节奏型生成 events 并物化写入 track.events（auto 轨专用）。

    双闸（生成前）：和弦骨架总拍数 ≤ _MAX_TRACK_BEATS；生成后写入前：事件数
    ≤ _MAX_GENERATED_EVENTS。超限一律 COMMAND_ARGS_INVALID（输入越界语义，
    契约未含 ARRANGE_TOO_LARGE），details 带实测数值，且不产生任何事件。
    arranger.ValueError（style 不合法 / applies_to 冲突）→ 转为 STYLE_UNKNOWN。
    """
    total_beats = _chords_total_beats(score)
    track_id = track.get("id", "")
    if total_beats > _MAX_TRACK_BEATS:
        raise _CommandError(
            "COMMAND_ARGS_INVALID",
            f"和弦总拍数超限（{total_beats:g} > {_MAX_TRACK_BEATS:g}），拒绝生成伴奏事件",
            {
                "reason": "arrange_beats_limit",
                "track_id": track_id,
                "total_beats": total_beats,
                "limit": _MAX_TRACK_BEATS,
            },
        )
    arranger = _import_arranger()
    style = track.get("style", "")
    program = track.get("program", 0)
    try:
        resolved_style = arranger.resolve_style(style, program)
        events = arranger.arrange_events(
            score.get("chords", []),
            resolved_style,
            program,
            score.get("time_signature", "4/4"),
        )
    except ChordParseError as exc:
        # 和弦无法解析（Am7/C/E 等在 chord.py 支持范围内不会到这里）→ 不当成节奏型错误
        raise _CommandError(
            "SCORE_VALIDATION_FAILED",
            f"和弦无法解析: {exc}",
            {"chord": getattr(exc, "chord", ""), "reason": "CHORD_UNSUPPORTED"},
        ) from exc
    except ValueError as exc:
        raise _CommandError(
            "STYLE_UNKNOWN",
            f"节奏型不合法或与轨类型不匹配: {exc}",
            {"style": style, "available": _available_styles()},
        ) from exc
    if len(events) > _MAX_GENERATED_EVENTS:
        raise _CommandError(
            "COMMAND_ARGS_INVALID",
            f"生成事件数超限（{len(events)} > {_MAX_GENERATED_EVENTS}），拒绝写入伴奏事件",
            {
                "reason": "arrange_events_limit",
                "track_id": track_id,
                "generated_events": len(events),
                "limit": _MAX_GENERATED_EVENTS,
                "total_beats": total_beats,
            },
        )
    # 事件值均为标量，浅拷贝即隔离（arranger 每次调用都新建事件字典）
    track["events"] = [dict(e) for e in events]
    _sort_track_events(track)


def _available_styles() -> list[str]:
    """节奏型枚举清单（STYLE_UNKNOWN payload）"""
    try:
        from workstation.music.inventory import INVENTORY  # 延迟导入

        return [s["id"] for s in INVENTORY.get("styles", [])]
    except Exception:  # pragma: no cover（inventory 应总是可用）
        return ["block_chords", "arpeggio", "root_eighth", "rock_4beat"]


def _materialize_auto_tracks(score: dict) -> None:
    """submit_draft 前物化所有 auto 空 events 轨（merged.md §7）"""
    for track in score.get("accompaniment_tracks", []):
        if track.get("mode") == "auto" and not track.get("events"):
            _materialize_track(score, track)


# ---------------------------------------------------------------------------
# execute_command 编辑类命令的原子性包装
# ---------------------------------------------------------------------------


def _execute_edit(state: DraftState, command: str, args: dict) -> dict:
    """
    编辑类命令原子执行：args 校验 → 深拷贝 before → 应用 → 整谱 validate_score
    → 入 undo 栈 → version+1 → 原子落盘；任一步失败整体回滚。

    回滚基准在进入时一次性快照（P1 #9：redo 栈与 updated_at 曾漏恢复）。
    """
    before = copy.deepcopy(state["score"])
    redo_before = list(state["redo_stack"])
    version_before = state["version"]
    updated_before = state["updated_at"]
    placeholder_before = bool(state.get("placeholder", False))
    try:
        changed_paths, result, noop = _APPLY_DISPATCH[command](state, args)
    except _CommandError as exc:
        state["score"] = before  # 防御性回滚（应用函数应已保持原状）
        return _fail(exc.code, exc.message, exc.details, draft_id=state["draft_id"])
    except Exception as exc:  # 内部异常统一转 CommandResult
        logger.exception("execute_command 内部异常: command=%s", command)
        state["score"] = before
        return _fail(
            "SCORE_VALIDATION_FAILED",
            f"命令应用内部错误: {exc}",
            {"command": command},
            draft_id=state["draft_id"],
        )

    if noop:
        # 幂等空操作：success=true，不入栈，version 不增，不落盘
        return _ok(state, changed_paths, result)

    # 整谱校验
    ok, errors, normalized = validate_score(state["score"])
    if not ok:
        state["score"] = before  # 回滚
        return _fail(
            "SCORE_VALIDATION_FAILED",
            "应用后整谱校验失败",
            {"errors": errors},
            draft_id=state["draft_id"],
        )
    state["score"] = normalized  # 用规范化后的（填默认值）

    # 入 undo 栈（before 片段 = 整谱深拷贝）
    undo_stack = state["undo_stack"]
    undo_stack.append(before)
    limit = _undo_limit()
    while len(undo_stack) > limit:
        undo_stack.pop(0)

    # 清空 redo 栈（任何新编辑命令）
    state["redo_stack"].clear()

    # version+1 + 占位标记消费（空白草稿首个编辑成功后不再是占位）
    state["version"] += 1
    state["updated_at"] = _now_iso()
    state["placeholder"] = False

    # 原子落盘
    try:
        _persist(state)
    except Exception as exc:
        state["score"] = before
        undo_stack.pop()
        state["redo_stack"][:] = redo_before
        state["version"] = version_before
        state["updated_at"] = updated_before
        state["placeholder"] = placeholder_before
        logger.exception("草稿落盘失败: draft_id=%s", state["draft_id"])
        return _fail(
            "SCORE_VALIDATION_FAILED",
            f"草稿落盘失败: {exc}",
            {"draft_id": state["draft_id"]},
            draft_id=state["draft_id"],
        )
    _emit_draft_event(command, state)
    return _ok(state, changed_paths, result)


# ---------------------------------------------------------------------------
# undo / redo
# ---------------------------------------------------------------------------


def _cmd_undo(state: DraftState) -> dict:
    """undo：弹出 undo 栈顶 before，当前 score 压入 redo 栈；空栈空操作 success=true

    落盘失败整体还原（P1 #8：内存已改而磁盘未改会造成永久分叉）。
    """
    if not state["undo_stack"]:
        return _ok(state, ["$"], None)  # 空栈空操作，version 不增
    score_before = copy.deepcopy(state["score"])
    version_before = state["version"]
    updated_before = state["updated_at"]
    before = state["undo_stack"].pop()
    state["redo_stack"].append(score_before)
    state["score"] = before
    state["version"] += 1
    state["updated_at"] = _now_iso()
    try:
        _persist(state)
    except Exception as exc:
        # 整体还原：score / 双栈 / version / updated_at 均回到进入前
        state["score"] = score_before
        state["redo_stack"].pop()
        state["undo_stack"].append(before)
        state["version"] = version_before
        state["updated_at"] = updated_before
        logger.exception("undo 落盘失败: draft_id=%s", state["draft_id"])
        return _fail(
            "SCORE_VALIDATION_FAILED",
            f"undo 落盘失败: {exc}",
            {"draft_id": state["draft_id"]},
            draft_id=state["draft_id"],
        )
    _emit_draft_event("undo", state)
    return _ok(state, ["$"], None)


def _cmd_redo(state: DraftState) -> dict:
    """redo：弹出 redo 栈顶，当前 score 压入 undo 栈；空栈空操作 success=true

    落盘失败整体还原（与 _cmd_undo 对称）。
    """
    if not state["redo_stack"]:
        return _ok(state, ["$"], None)  # 空栈空操作，version 不增
    score_before = copy.deepcopy(state["score"])
    version_before = state["version"]
    updated_before = state["updated_at"]
    after = state["redo_stack"].pop()
    state["undo_stack"].append(score_before)
    state["score"] = after
    state["version"] += 1
    state["updated_at"] = _now_iso()
    try:
        _persist(state)
    except Exception as exc:
        # 整体还原：score / 双栈 / version / updated_at 均回到进入前
        state["score"] = score_before
        state["undo_stack"].pop()
        state["redo_stack"].append(after)
        state["version"] = version_before
        state["updated_at"] = updated_before
        logger.exception("redo 落盘失败: draft_id=%s", state["draft_id"])
        return _fail(
            "SCORE_VALIDATION_FAILED",
            f"redo 落盘失败: {exc}",
            {"draft_id": state["draft_id"]},
            draft_id=state["draft_id"],
        )
    _emit_draft_event("redo", state)
    return _ok(state, ["$"], None)


# ---------------------------------------------------------------------------
# 公开 API（voicews_music.pyi 模块4 draft_registry）
# ---------------------------------------------------------------------------


@_synchronized
def create_draft(score: Optional[dict] = None) -> dict:
    """
    创建草稿（score 缺省建空白草稿；v1 输入自动迁移）。成功时 result 无附加字段，
    snapshot 为初始歌谱，version=0。

    Raises:
        无（失败走 CommandResult success=false + SCORE_VALIDATION_FAILED）
    """
    if score is None:
        seed = _blank_score()
        placeholder = True  # 空白草稿：melody 为占位音符（首个编辑命令后置 False）
    else:
        seed = copy.deepcopy(score)
        placeholder = False  # 调用方传入的 melody 一律视为用户内容
    ok, errors, normalized = validate_score(seed)
    if not ok:
        return _fail(
            "SCORE_VALIDATION_FAILED",
            "种子歌谱校验失败",
            {"errors": errors},
            draft_id="",
        )
    draft_id = uuid.uuid4().hex
    state: DraftState = {
        "draft_id": draft_id,
        "score": normalized,
        "version": 0,
        "undo_stack": [],
        "redo_stack": [],
        "updated_at": _now_iso(),
        "placeholder": placeholder,
    }
    _REGISTRY[draft_id] = state
    _evict_registry_if_needed(protect=draft_id)
    try:
        _persist(state)
    except Exception as exc:
        del _REGISTRY[draft_id]
        logger.exception("create_draft 落盘失败: draft_id=%s", draft_id)
        return _fail(
            "SCORE_VALIDATION_FAILED",
            f"草稿落盘失败: {exc}",
            {"draft_id": draft_id},
            draft_id="",
        )
    _emit_draft_event("create_draft", state)
    return _ok(state, ["$"], None)


@_synchronized
def get_draft(draft_id: str) -> dict:
    """返回当前快照 + version（不增 version）。不存在返回 DRAFT_NOT_FOUND。

    磁盘兜底：内存未命中时尝试从 `{drafts_dir}/{draft_id}/draft.json` 载入
    （服务重启后未水合时仍可读取；载入的 undo/redo 栈为空，version 语义不变）。
    """
    state = _REGISTRY.get(draft_id)
    if state is None:
        state = load_draft(draft_id)
    if state is None:
        return _fail(
            "DRAFT_NOT_FOUND",
            f"草稿不存在: {draft_id!r}",
            {"draft_id": draft_id},
            draft_id=draft_id,
        )
    _touch_registry(draft_id)  # LRU：读取即最近使用
    return _ok(state, ["$"], None)


def _read_draft_summary(path: str, draft_id: str) -> Optional[dict]:
    """读取单份草稿文件的摘要（不水合进内存）；损坏返回 None"""
    try:
        with open(path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
        score = data["score"]
        return {
            "draft_id": draft_id,
            "title": score.get("title", "") if isinstance(score, dict) else "",
            "version": data["version"],
            "updated_at": data["updated_at"],
        }
    except (OSError, ValueError, KeyError, TypeError) as exc:
        logger.warning("草稿摘要读取失败，跳过: %s (%s)", path, exc)
        return None


@_synchronized
def list_drafts() -> list[dict]:
    """
    草稿摘要列表（按 updated_at 倒序）：{draft_id, title, version, updated_at}。

    读路径收敛（P2）：以磁盘摘要为底、内存态覆盖，**不再把整目录水合进内存**
    （原先每次列表都 `hydrate_drafts()`，注册表随草稿数线性膨胀并触发 LRU 抖动）。
    内存态覆盖保证本进程已编辑但尚未回读磁盘的字段（如 title/version）优先。

    Raises:
        无
    """
    items: dict[str, dict] = {}
    root = _drafts_dir_abs()
    try:
        entries = sorted(os.listdir(root)) if os.path.isdir(root) else []
    except OSError as exc:
        logger.warning("草稿目录扫描失败: %s (%s)", root, exc)
        entries = []
    for entry in entries:
        draft_dir = os.path.join(root, entry)
        if not os.path.isdir(draft_dir):
            continue
        summary = _read_draft_summary(os.path.join(draft_dir, "draft.json"), entry)
        if summary is not None:
            items[entry] = summary
    for draft_id, state in _REGISTRY.items():
        items[draft_id] = {
            "draft_id": draft_id,
            "title": state["score"].get("title", ""),
            "version": state["version"],
            "updated_at": state["updated_at"],
        }
    result = list(items.values())
    result.sort(key=lambda x: x["updated_at"], reverse=True)
    return result


@_synchronized
def delete_draft(draft_id: str) -> bool:
    """
    删除草稿（内存注册表 + 落盘文件）；不存在返回 False（幂等，不报错）。

    安全边界（P0-3）：
    - `draft_id` 必须是 create_draft 生成的 `uuid4().hex` 形态（`^[0-9a-f]{32}$`）；
    - 草稿目录 `realpath` 后必须仍在 drafts 根内（`is_relative_to` 双检）；
    - 注册表未命中时**不删盘**（不再以"清理孤立目录"扩大删除面）。
    任一项不满足 → 直接返回 False 且不触盘、不改内存。
    """
    draft_dir = _draft_dir_in_root(draft_id)
    if draft_dir is None:
        logger.warning("delete_draft 拒绝非法 draft_id（未触盘）: %r", draft_id)
        return False
    existed = draft_id in _REGISTRY
    if existed:
        del _REGISTRY[draft_id]
        if os.path.isdir(draft_dir):
            shutil.rmtree(draft_dir, ignore_errors=True)
        try:
            from workstation.events import publish

            publish("draft.deleted", {"draft_id": draft_id})
        except Exception as exc:  # 事件总线为旁路
            logger.debug("draft.deleted 事件发布失败: %s", exc)
    return existed


@_synchronized
def hydrate_drafts() -> int:
    """
    扫描草稿落盘根目录，将磁盘 `draft.json` 增量载入内存注册表。

    - 已在内存的草稿跳过（幂等，可重复调用）；
    - 目录缺失 / 单个文件损坏 → 跳过该条（不抛错）；
    - 仅用于启动水合（main.py lifespan）与 `get_draft` 磁盘兜底；`list_drafts()`
      已改为磁盘摘要扫描，不再水合整目录（P2：避免注册表随草稿数线性膨胀）。

    Returns:
        本次新载入的草稿数量

    Raises:
        无
    """
    root = _drafts_dir_abs()
    if not os.path.isdir(root):
        return 0
    loaded = 0
    try:
        entries = sorted(os.listdir(root))
    except OSError as exc:
        logger.warning("草稿目录扫描失败: %s (%s)", root, exc)
        return 0
    for entry in entries:
        draft_dir = os.path.join(root, entry)
        if not os.path.isdir(draft_dir):
            continue
        if not os.path.isfile(os.path.join(draft_dir, "draft.json")):
            continue
        if entry in _REGISTRY:
            continue
        if _draft_dir_in_root(entry) is None:
            # 非法草稿目录名（非 uuid4().hex）：不读取、不入注册表（N-3 读路径同口径）
            logger.debug("跳过非草稿目录（draft_id 形状不合法）: %s", draft_dir)
            continue
        state = load_draft(entry)
        if state is None:
            logger.warning("草稿文件损坏，跳过水合: %s", draft_dir)
            continue
        loaded += 1
    if loaded:
        logger.info("草稿水合完成: %d 个（根目录 %s）", loaded, root)
    return loaded


@_synchronized
def load_draft(draft_id: str) -> Optional[DraftState]:
    """
    从磁盘载入草稿到注册表（启动恢复 / 测试载入辅助）。

    非 voicews_music.pyi 公开契约——.pyi 声明的公开 API 子集不含本函数，
    但 merged.md §4 的"服务重启后从磁盘恢复查询"语义需要载入能力。本函数
    作为公开辅助提供，供启动恢复与单测断言使用。

    Returns:
        载入成功的 DraftState；磁盘无对应文件/内容损坏/键与内容不一致返回 None
    """
    draft_path = _draft_file_path(draft_id)
    if draft_path is None:
        # 与 delete_draft 同口径（N-3）：非法 id 表现为"草稿不存在"，不触盘、不抛 500
        logger.warning("load_draft 拒绝非法 draft_id（未触盘）: %r", draft_id)
        return None
    if not os.path.isfile(draft_path):
        return None
    try:
        with open(draft_path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
        # 键与内容一致性（P2）：不一致时 _persist 会写到 state["draft_id"] 目录，
        # 形成"键 A、盘 B"分叉，故直接拒载。
        if data["draft_id"] != draft_id:
            logger.warning(
                "草稿文件 draft_id 与路径不一致，拒绝载入: path=%s file_id=%r",
                draft_path,
                data["draft_id"],
            )
            return None
        score = data["score"]
        # 占位标记：优先读旁路 meta.json；旧草稿缺该文件时按内容推断一次并落盘
        placeholder = _read_placeholder_meta(draft_id)
        if placeholder is None:
            placeholder = _is_placeholder_melody(
                score.get("melody", []) if isinstance(score, dict) else []
            )
            _write_placeholder_meta(draft_id, placeholder)
        state: DraftState = {
            "draft_id": data["draft_id"],
            "score": score,
            "version": data["version"],
            "undo_stack": [],  # 不落盘，重启清空
            "redo_stack": [],
            "updated_at": data["updated_at"],
            "placeholder": placeholder,
        }
    except (OSError, ValueError, KeyError, TypeError) as exc:
        logger.warning("草稿文件不可读: %s (%s)", draft_path, exc)
        return None
    _REGISTRY[draft_id] = state
    _evict_registry_if_needed(protect=draft_id)
    return state


@_synchronized
def execute_command(
    draft_id: str,
    command: str,
    args: dict,
    *,
    expected_version: Optional[int] = None,
) -> dict:
    """
    命令执行器唯一入口（REST /drafts/{id}/commands 与 CXFC music_edit_score 共用）。

    原子性：args 校验（按 command 分发 args_<command> schema）→ 应用 → 整谱
    validate_score → 入 undo 栈 → version+1 → 原子落盘；任一步失败整体回滚，
    草稿状态不变，返回 success=false + 对应错误码。

    串行性：服务端单进程内按草稿串行执行（模块级可重入锁 _LOCK；10#6 之前为
    「单时钟、无锁」假设，线程池并发下 `version += 1` 会丢更新/产生重复 version）。

    Raises:
        无（一切失败含内部异常统一转 CommandResult success=false）
    """
    # 1. command 是否已知
    if command not in _COMMANDS:
        return _fail(
            "COMMAND_UNKNOWN",
            f"未知命令: {command!r}",
            {"available": list(_COMMANDS)},
            draft_id=draft_id,
        )

    # 2. args 校验（按 command 分发 args_<command> schema）
    validator = _get_args_validators()[command]
    raw_errors = sorted(validator.iter_errors(args), key=lambda e: list(e.absolute_path))
    if raw_errors:
        msgs = [f"{_format_json_path(e)}: {e.message}" for e in raw_errors]
        return _fail(
            "COMMAND_ARGS_INVALID",
            "args 校验失败",
            {"errors": msgs},
            draft_id=draft_id,
        )

    # 3. create_draft 走独立路径（生成新 draft_id，忽略传入的 draft_id 参数）
    if command == "create_draft":
        return create_draft(args.get("score"))

    # 4. 其余命令需要既有草稿
    state = _REGISTRY.get(draft_id)
    if state is None:
        return _fail(
            "DRAFT_NOT_FOUND",
            f"草稿不存在: {draft_id!r}",
            {"draft_id": draft_id},
            draft_id=draft_id,
        )
    _touch_registry(draft_id)  # LRU：命令寻址即最近使用

    # 4.5 乐观并发守卫（GN-004 F4）：version 比对必须在锁内与执行原子完成，
    # 否则「先查 version 再发命令」之间存在 TOCTOU，同 version 两请求可同时通过。
    if expected_version is not None and int(state["version"]) != int(expected_version):
        return {
            "success": False,
            "draft_id": draft_id,
            "version": state["version"],
            "snapshot": state["score"],
            "error": {
                "code": "DRAFT_VERSION_CONFLICT",
                "message": (
                    f"草稿已被其他窗口修改（当前 version={state['version']}，"
                    f"请求 version={expected_version}）"
                ),
                "details": {"current_version": state["version"]},
            },
        }

    # 5. 非编辑类命令分发（draft_id 以 execute_command 第一个参数为准；
    #    args 内 draft_id 仅满足 args_<command> schema 校验，二者应一致）
    if command == "get_draft":
        return get_draft(draft_id)
    if command == "validate_draft":
        return _cmd_validate_draft(state)
    if command == "submit_draft":
        params = {k: v for k, v in args.items() if k != "draft_id"}
        return submit_draft(draft_id, **params)
    if command == "undo":
        return _cmd_undo(state)
    if command == "redo":
        return _cmd_redo(state)

    # 6. 编辑类命令（原子性包装）
    return _execute_edit(state, command, args)


def _cmd_validate_draft(state: DraftState) -> dict:
    """validate_draft：全谱校验，返回 result={valid, errors}；version 不增"""
    ok, errors, _ = validate_score(state["score"])
    return _ok(state, ["$"], {"valid": ok, "errors": errors})


# submit_draft → 流水线提交参数映射：命令 args 键 → SongPipelineService.submit 形参名
# （draft_id 由命令寻址消费，不透传流水线；engine 与流水线的 svc_engine 不同名，
#  两者同时出现时 engine 覆盖 svc_engine）
_SUBMIT_PARAM_MAP: dict[str, str] = {
    "svc_model": "svc_model",
    "svc_engine": "svc_engine",
    "engine": "svc_engine",
    "voice_ref_id": "voice_ref_id",
    "reference_audio_path": "reference_audio_path",
    "voice_bank": "voice_bank",
    "speaker_id": "speaker_id",
    "transpose": "transpose",
    "vocal_gain": "vocal_gain",
    "accompaniment_gain": "accompaniment_gain",
}


def _map_submit_params(params: dict) -> dict:
    """命令 args → SongPipelineService.submit 形参（engine → svc_engine；空值不传）。"""
    return {
        target: params[source]
        for source, target in _SUBMIT_PARAM_MAP.items()
        if source in params and params[source] not in (None, "")
    }


def _submit_to_pipeline(score: dict, params: dict) -> str:
    """
    同步上下文把物化歌谱提交进歌曲流水线，返回 song_id。

    延迟导入 workstation.services.song_pipeline：music 包不在导入期拉起
    services 链（singing_engine 依赖重），也规避 music↔services 循环依赖。

    - 已在事件循环内（FastAPI / CXFC 同步链路）：SongPipelineService.submit
      协程体当前无 await 点（参数校验→任务注册→落盘→create_task 均同步），
      以 coro.send(None) 同步驱动至 StopIteration 取回 song_id；其内部
      create_task 调度的后台流水线挂宿主长驻 loop 存活执行。若未来 submit
      引入 await 点（send 返回非 None），关闭半驱动协程并按 SUBMIT_FAILED 失败。
    - 无事件循环（脚本 / 单测）：asyncio.run 同步完成提交；后台流水线挂临时
      loop，随 loop 关闭被取消（任务停留 pending、metadata 已落盘），该场景
      仅完成受理注册，不携带后台执行。
    """
    from workstation.services.song_pipeline import get_song_pipeline  # 延迟导入

    coro = get_song_pipeline().submit(score=score, **_map_submit_params(params))
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    try:
        coro.send(None)
    except StopIteration as stop:
        return stop.value
    coro.close()
    raise _CommandError(
        "SUBMIT_FAILED",
        "流水线提交协程含 await 点，同步链路无法驱动（submit 实现已偏离接线假设）",
    )


@_synchronized
def submit_draft(draft_id: str, **params: Any) -> dict:
    """
    物化草稿（auto 空 events 轨经 arranger 生成）→ 校验 → 提交歌曲合成流水线，
    返回 result={task_id, song_id, status}。草稿保留可继续编辑。

    task_id/song_id 即流水线 song_id（uuid4 hex，可经 /api/music/tasks/{id} 查询
    进度）；status 固定 "pending"（受理即返回，流水线后台执行）。version 不增
    （submit 非编辑类命令）。

    Raises:
        无（失败走 SUBMIT_FAILED / SCORE_VALIDATION_FAILED 错误码）
    """
    state = _REGISTRY.get(draft_id)
    if state is None:
        return _fail(
            "DRAFT_NOT_FOUND",
            f"草稿不存在: {draft_id!r}",
            {"draft_id": draft_id},
            draft_id=draft_id,
        )
    materialized = copy.deepcopy(state["score"])
    try:
        _materialize_auto_tracks(materialized)
    except _CommandError as exc:
        return _fail(exc.code, exc.message, exc.details, draft_id=draft_id)
    ok, errors, _ = validate_score(materialized)
    if not ok:
        return _fail(
            "SCORE_VALIDATION_FAILED",
            "提交前整谱校验失败",
            {"errors": errors},
            draft_id=draft_id,
        )
    try:
        song_id = _submit_to_pipeline(materialized, params)
    except _CommandError as exc:
        return _fail(exc.code, exc.message, exc.details, draft_id=draft_id)
    except Exception as exc:  # get_settings/落盘等意外异常，按既有错误风格收敛
        logger.exception("submit_draft 流水线提交失败: draft_id=%s", draft_id)
        return _fail(
            "SUBMIT_FAILED",
            f"流水线提交失败: {exc}",
            {"draft_id": draft_id},
            draft_id=draft_id,
        )
    result = {"task_id": song_id, "song_id": song_id, "status": "pending"}
    return _ok(state, ["$"], result)


def _parse_updated_at(value: Any, now: datetime) -> Optional[datetime]:
    """解析 updated_at（无时区按本机时区补齐）；非法值返回 None（调用方跳过该条）"""
    try:
        updated = datetime.fromisoformat(value)
    except (ValueError, TypeError):
        return None
    if updated.tzinfo is None:  # 旧文件/手改可能无时区，统一到本机时区再比较
        updated = updated.replace(tzinfo=now.tzinfo)
    return updated


def _iter_disk_draft_ids() -> list[str]:
    """扫描草稿根目录，返回「合法 id + 有 draft.json」的一级目录名。

    F5：清扫候选集不能只看内存注册表（容量 64 + LRU 淘汰），否则磁盘第 65+
    个过期草稿永不清理。本函数只做「是否像草稿」的判定，过期与否由调用方读
    ``updated_at`` 决定；非法目录名 / 缺 draft.json 的目录一律不返回。
    """
    root = _drafts_dir_abs()
    if not os.path.isdir(root):
        return []
    try:
        entries = sorted(os.listdir(root))
    except OSError as exc:
        logger.warning("草稿目录扫描失败: %s (%s)", root, exc)
        return []
    draft_ids: list[str] = []
    for entry in entries:
        draft_dir = os.path.join(root, entry)
        if not os.path.isdir(draft_dir):
            continue
        if _draft_dir_in_root(entry) is None:
            continue
        if not os.path.isfile(os.path.join(draft_dir, "draft.json")):
            continue
        draft_ids.append(entry)
    return draft_ids


def _delete_disk_draft(draft_id: str, threshold: datetime, now: datetime) -> bool:
    """删除「不在内存注册表」的过期草稿目录（清扫内部路径）。

    ``delete_draft`` 出于 P0-3 约定拒绝删除注册表未命中的草稿（不为清理孤立
    目录扩大删除面），故磁盘-only 草稿必须走本路径。安全边界与公开删除入口同
    口径：``_draft_dir_in_root`` 白名单 + realpath 根包含；并在删除前**重读**
    ``updated_at`` 做二次校验，避免扫描与删除之间的更新被误删（TOCTOU）。
    """
    draft_dir = _draft_dir_in_root(draft_id)
    if draft_dir is None:
        return False
    draft_path = os.path.join(draft_dir, "draft.json")
    if not os.path.isfile(draft_path):
        return False
    summary = _read_draft_summary(draft_path, draft_id)
    if summary is None:
        return False
    updated = _parse_updated_at(summary["updated_at"], now)
    if updated is None or updated >= threshold:
        return False
    shutil.rmtree(draft_dir, ignore_errors=True)
    if os.path.isdir(draft_dir):  # 删除失败（占用/权限）不计入清扫数
        logger.warning("过期草稿目录删除失败: %s", draft_dir)
        return False
    try:
        from workstation.events import publish

        publish("draft.deleted", {"draft_id": draft_id})
    except Exception as exc:  # 事件总线为旁路
        logger.debug("draft.deleted 事件发布失败: %s", exc)
    return True


@_synchronized
def sweep_expired_drafts(ttl_days: int) -> int:
    """
    清扫空闲超 TTL 的草稿（按 updated_at 计算）。返回清扫数量。
    ttl_days=0 不清扫返回 0。

    候选集 = 内存注册表 ∪ 磁盘草稿目录（F5）：注册表是容量 64 的 LRU 缓存，
    只按内存遍历会让磁盘第 65+ 个过期草稿永不清理、也不产生通知。磁盘候选
    仅限「合法 id + 有 draft.json + updated_at 过期」，损坏/缺字段跳过不删。

    14#B-1：实际删除成功的草稿会写入有界删除通知队列（``take_expired_notices()``
    取走即清），使「后台清理」对前端可见。用户主动 ``delete_draft`` 不写该队列。

    调用方：``main.py`` lifespan 启动清扫 + 周期任务（30 分钟）。

    Raises:
        无
    """
    if ttl_days is None or ttl_days <= 0:
        return 0
    now = datetime.now().astimezone()
    threshold = now - timedelta(days=ttl_days)
    memory_expired: list[str] = []
    for draft_id, state in list(_REGISTRY.items()):
        updated = _parse_updated_at(state.get("updated_at"), now)
        if updated is not None and updated < threshold:
            memory_expired.append(draft_id)
    # 内存条目（无论是否过期）由内存分支口径决定，磁盘扫描只补注册表外的草稿
    disk_expired: list[str] = []
    for draft_id in _iter_disk_draft_ids():
        if draft_id in _REGISTRY:
            continue
        summary = _read_draft_summary(
            os.path.join(_drafts_dir_abs(), draft_id, "draft.json"), draft_id
        )
        if summary is None:
            continue
        updated = _parse_updated_at(summary["updated_at"], now)
        if updated is not None and updated < threshold:
            disk_expired.append(draft_id)
    # 计数口径 = 实际删除成功数（非法 id 不会被删除，不虚报）
    removed = 0
    for draft_id in memory_expired:
        if delete_draft(draft_id):
            _record_expired_notice(draft_id)
            removed += 1
    for draft_id in disk_expired:
        if _delete_disk_draft(draft_id, threshold, now):
            _record_expired_notice(draft_id)
            removed += 1
    return removed


def sweep_expired_drafts_from_config() -> int:
    """
    按配置 `music.draft_ttl_days`（默认 7）清扫过期草稿（启动接线入口）。

    Returns:
        清扫数量

    Raises:
        无
    """
    return sweep_expired_drafts(_ttl_days())
