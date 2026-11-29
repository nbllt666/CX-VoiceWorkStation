"""协议层工具注册表（VoiceWorkStation 18 工具 / 3 prompts / 3 resources 唯一定义源）。

对应契约：contracts/voicews_protocols.pyi（@version 1.0.0）。

设计要点：
- core 6 工具定义由 api/cxfc_plugin.py 原样迁入（名称/描述/参数 schema 与旧快照
  逐字段一致，见 tests/fixtures/cxfc_core_tools_snapshot.json）；
- 扩展 12 工具复用既有服务层能力（draft_registry / musicxml_import / song_pipeline /
  vocal_analysis / vocal_separator / duet_pipeline / voice_profile_store / sovits_svc）；
- tool_scope 仅影响 GET /tools 的发现面（core/full），POST /call 始终全量分发；
- call_tool 为统一异步分发入口，未知工具 / 参数非法 / 业务失败统一返回 success=false。

路径锚定：项目根由 contracts.contract_path 与 config 单点解析，模块内不拼接相对路径。
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import copy
import inspect
import json
import logging
import os
import tempfile
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Awaitable, Callable, Optional

import jsonschema

from workstation.config import get_settings
from workstation.contracts import contract_path
from workstation.music import draft_registry, inventory
from workstation.music.musicxml_import import MusicXMLImportError, musicxml_to_score
from workstation.music.score import SCORE_SCHEMA_V2, validate_score
from workstation.services.uploads import DECODABLE_AUDIO_SUFFIXES
from workstation.services.song_pipeline import (
    DEFAULT_ACCOMPANIMENT_GAIN,
    DEFAULT_VOCAL_GAIN,
)

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# 契约加载（command enum 直接引用冻结契约，不手写漂移副本）
# ---------------------------------------------------------------------------

_COMMAND_PROTOCOL_PATH = contract_path("command-protocol.schema.json")


def _load_command_protocol() -> dict:
    """加载 command-protocol.schema.json，提取 command enum 供工具参数引用。"""
    try:
        with open(_COMMAND_PROTOCOL_PATH, "r", encoding="utf-8") as fp:
            return json.load(fp)
    except OSError as exc:
        raise ImportError(
            f"command-protocol 契约文件缺失或不可读: {_COMMAND_PROTOCOL_PATH} ({exc})"
        ) from exc


_COMMAND_PROTOCOL = _load_command_protocol()
_COMMAND_ENUM: list[str] = _COMMAND_PROTOCOL["properties"]["command"]["enum"]


# ---------------------------------------------------------------------------
# core 6 工具定义（自 api/cxfc_plugin.py 原样迁入，语义零改动）
# ---------------------------------------------------------------------------

_CORE_TOOL_DEFINITIONS: list[dict] = [
    {
        "name": "music_edit_score",
        "description": (
            "歌谱编辑命令门面单一入口（merged.md §8）：经 draft_registry.execute_command "
            "执行 22 命令之一，原子应用并返回 CommandResult（含 draft_id/version/snapshot/"
            "changed_paths/result/error）。draft_id 仅 create_draft 可缺省（新建草稿），"
            "其余命令缺省 draft_id 报 COMMAND_ARGS_INVALID；错误码透传 draft_registry 的 "
            "10 错误码（SCORE_VALIDATION_FAILED/DRAFT_NOT_FOUND/COMMAND_UNKNOWN/"
            "COMMAND_ARGS_INVALID/TRACK_NOT_FOUND/NOTE_NOT_FOUND/CHORD_NOT_FOUND/"
            "STYLE_UNKNOWN/TRACK_MODE_INVALID/SUBMIT_FAILED）。命令清单（args 形状见 "
            "command-protocol.schema.json definitions.args_<command>）：\n"
            "- create_draft(score?)：新建草稿（score 缺省建空白草稿；v1 自动迁移）\n"
            "- get_draft/validate_draft：查询快照 / 全谱校验\n"
            "- add_note/update_note/move_note/delete_note/set_lyric：音符与歌词编辑\n"
            "- add_chord/update_chord/delete_chord：和弦骨架编辑\n"
            "- add_track/remove_track/set_track_instrument/set_track_mode/rename_track/"
            "arrange_track/set_track_mix：伴奏轨编辑与编排（arrange_track 仅 auto 轨；"
            "rename_track 同名=空操作，track_id=\"melody\" 改主旋律显示名）\n"
            "- set_bpm：修改草稿 BPM（走带与草稿统一；与当前值相同=空操作）\n"
            "- undo/redo：撤销重做（空栈空操作）\n"
            "- submit_draft：物化 auto 轨 + 校验 + 提交合成，返回 {task_id, song_id, status}"
        ),
        "parameters": {
            "type": "object",
            "required": ["command", "args"],
            "properties": {
                "draft_id": {
                    "type": "string",
                    "description": (
                        "草稿 id（create_draft 返回）。仅 command=create_draft 时可缺省"
                        "（新建草稿，忽略本字段）；其余命令必填，缺省报 COMMAND_ARGS_INVALID"
                    ),
                },
                "command": {
                    "type": "string",
                    "enum": _COMMAND_ENUM,
                    "description": "命令名（枚举来自 command-protocol.schema.json）",
                },
                "args": {
                    "type": "object",
                    "description": (
                        "命令参数，形状随 command 而变，见 command-protocol.schema.json "
                        "definitions.args_<command>"
                    ),
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "music_list_instruments",
        "description": (
            "列出音乐枚举清单（GM 128 音色按 16 组分组 + 编排节奏型枚举 + GM 鼓键映射）。"
            "返回 music-inventory.schema.json 形状 {instrument_groups, styles, drum_keys}。"
            "用于选择音色/节奏型、解析打击乐鼓键名（add_track/set_track_instrument 的 program、"
            "arrange_track 的 style、打击乐轨 events.pitch 的鼓键名均以此清单为合法取值真源）。"
        ),
        "parameters": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "music_validate_score",
        "description": (
            "校验歌谱 JSON 是否符合 VoiceWorkStation 歌谱规范 v2。"
            "返回 {valid, errors, normalized_score?}：valid 为是否合法，errors 为逐条可读错误"
            "（含字段定位），合法时附带默认值填充后的规范化 v2 歌谱（normalized_score）。"
            "v1 输入（含 accompaniment_style）自动迁移为 v2。作曲后、演唱前必须先校验。"
        ),
        "parameters": {
            "type": "object",
            "required": ["score"],
            "properties": {
                "score": SCORE_SCHEMA_V2,
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "music_sing",
        "description": (
            "提交歌曲合成任务：歌谱 → 伴奏渲染 → 歌声合成 → （可选）SVC 变声 → 混音。"
            "立即返回 {song_id, task_id, status}（task_id 即 song_id）；"
            "用 music_get_task 轮询直至 status=completed，取 audio_url 播放成品。"
            "支持两种输入：① draft_id（从草稿取 score，经 submit_draft 提交，草稿保留可继续编辑）；"
            "② score（直接提交）。draft_id 与 score 二选一，draft_id 优先。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "draft_id": {
                    "type": "string",
                    "description": (
                        "草稿 id。提供时从草稿取 score 走 submit_draft 路径"
                        "（与 score 二选一，draft_id 优先）"
                    ),
                },
                "score": SCORE_SCHEMA_V2,
                "svc_model": {
                    "type": "string",
                    "default": "",
                    "description": "SVC 模型路径；空串表示不变声，直接使用原始歌声",
                },
                "speaker_id": {
                    "type": "integer",
                    "default": 0,
                    "description": "SVC 说话人 id（不变声时忽略）",
                },
                "transpose": {
                    "type": "integer",
                    "default": 0,
                    "description": "SVC 变调（半音数，可为负）",
                },
                "vocal_gain": {
                    "type": "number",
                    "default": DEFAULT_VOCAL_GAIN,
                    "minimum": 0,
                    "description": "歌声增益（≥0）",
                },
                "accompaniment_gain": {
                    "type": "number",
                    "default": DEFAULT_ACCOMPANIMENT_GAIN,
                    "minimum": 0,
                    "description": "伴奏增益（≥0）",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "music_get_task",
        "description": (
            "查询歌曲合成任务：status（pending/running/completed/failed）、stage"
            "（当前步骤）、progress（0~1）、error（失败原因）、steps（逐步状态）"
            "与 audio_url（成品音频，完成后可用）。"
        ),
        "parameters": {
            "type": "object",
            "required": ["task_id"],
            "properties": {
                "task_id": {
                    "type": "string",
                    "minLength": 1,
                    "description": "music_sing 返回的任务 id（即 song_id）",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "music_list_songs",
        "description": (
            "列出历史歌曲：metadata 摘要（song_id/title/status/progress/audio_url 等），"
            "按创建时间倒序。"
        ),
        "parameters": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
]


# ---------------------------------------------------------------------------
# 扩展 12 工具定义
# ---------------------------------------------------------------------------

_AUDIO_CATEGORY_ENUM = ["songs", "svc-results", "duet", "projects"]
# 13#5：类别白名单的唯一权威顺序（与 api/protocol_status 口径一致，由 tests 的 parity 用例守护）
_AUDIO_CATEGORIES = tuple(_AUDIO_CATEGORY_ENUM)
# 单次列表上限（与 api/protocol_status 同值；防止超大目录一次性扫描/序列化拖垮一次 /call）
_MAX_LISTED_AUDIO_FILES = 500

_EXTENDED_TOOL_DEFINITIONS: list[dict] = [
    {
        "name": "music_get_draft",
        "description": (
            "查询草稿快照（不增 version）。返回 CommandResult（含 draft_id/version/snapshot）。"
            "草稿不存在时 success=false + DRAFT_NOT_FOUND。"
        ),
        "parameters": {
            "type": "object",
            "required": ["draft_id"],
            "properties": {
                "draft_id": {"type": "string", "minLength": 1, "description": "草稿 id"},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "music_list_drafts",
        "description": (
            "列出草稿摘要（按 updated_at 倒序）：{draft_id, title, version, updated_at}。"
        ),
        "parameters": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "music_delete_draft",
        "description": "删除草稿（内存注册表 + 落盘文件）；幂等，不存在时 deleted=false。",
        "parameters": {
            "type": "object",
            "required": ["draft_id"],
            "properties": {
                "draft_id": {"type": "string", "minLength": 1, "description": "草稿 id"},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "music_import_musicxml",
        "description": (
            "将 MusicXML 文本转换为内部歌谱 JSON（music21 解析），并顺带校验/规范化。"
            "返回 {score, valid, errors}；损坏/不支持/无旋律 → success=false + 可读错误。"
        ),
        "parameters": {
            "type": "object",
            "required": ["xml"],
            "properties": {
                "xml": {
                    "type": "string",
                    "minLength": 1,
                    "description": "MusicXML 文本内容（.musicxml / .xml）",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "music_export",
        "description": (
            "从歌谱导出 MIDI / MusicXML（music21 生成，base64 编码返回）；"
            "format=wav 时不再生成音频，而是返回既有合成任务的 audio_url（需 song_id）。"
            "歌谱来源：score（直接）或 draft_id（草稿快照）二选一。"
        ),
        "parameters": {
            "type": "object",
            "required": ["format"],
            "properties": {
                "format": {
                    "type": "string",
                    "enum": ["midi", "musicxml", "wav"],
                    "description": "导出格式",
                },
                "score": SCORE_SCHEMA_V2,
                "draft_id": {
                    "type": "string",
                    "description": "草稿 id（与 score 二选一，draft_id 优先）",
                },
                "song_id": {
                    "type": "string",
                    "description": "format=wav 时的合成任务 id（music_sing 返回）",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "music_list_audio_files",
        "description": (
            "列出受控音频目录（songs/svc-results/duet/projects）中的音频文件："
            "name/size/mtime/url。缺省 category 时列出全部类别。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "category": {
                    "type": "string",
                    "enum": _AUDIO_CATEGORY_ENUM,
                    "description": "音频类别（缺省列出全部）",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "music_waveform",
        "description": (
            "读取 WAV 并返回降采样峰值序列（soundfile + numpy），供前端绘制波形。"
            "文件必须位于受控音频目录内；读不到/格式不支持 → success=false 可读错误。"
        ),
        "parameters": {
            "type": "object",
            "required": ["category", "filename"],
            "properties": {
                "category": {
                    "type": "string",
                    "enum": _AUDIO_CATEGORY_ENUM,
                    "description": "音频类别",
                },
                "filename": {
                    "type": "string",
                    "minLength": 1,
                    "description": "类别目录内的相对路径（如 <song_id>/final.wav）",
                },
                "points": {
                    "type": "integer",
                    "minimum": 16,
                    "maximum": 20000,
                    "default": 1000,
                    "description": "降采样点数",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "cover",
        "description": (
            "翻唱能力门面：action=analyze（源音频音域分析 + 可选模型推荐转调，"
            "audio_path 限 data/input 白名单）；model_profiles（模型音域画像列表）；"
            "duet_submit（提交双人合唱任务）；duet_status（查询合唱任务状态）。"
        ),
        "parameters": {
            "type": "object",
            "required": ["action"],
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["analyze", "model_profiles", "duet_submit", "duet_status"],
                    "description": "动作",
                },
                "audio_path": {
                    "type": "string",
                    "description": "源音频路径（analyze/duet_submit 必填，限 data/input 白名单）",
                },
                "model_name": {"type": "string", "description": "目标模型名（analyze 可选）"},
                "task_id": {"type": "string", "description": "合唱任务 id（duet_status 必填）"},
                "model_a": {"type": "string", "description": "声部 A 模型（空=保留原声）"},
                "model_b": {"type": "string", "description": "声部 B 模型（空=保留原声）"},
                "transpose_a": {"type": "integer", "description": "声部 A 显式变调"},
                "transpose_b": {"type": "integer", "description": "声部 B 显式变调"},
                "auto_transpose": {
                    "type": "boolean",
                    "default": True,
                    "description": "是否按画像自动推荐变调",
                },
                "query_a": {"type": "string", "description": "声部 A 文本查询描述"},
                "query_b": {"type": "string", "description": "声部 B 文本查询描述"},
                "gain_a": {"type": "number", "minimum": 0, "default": 1.0},
                "gain_b": {"type": "number", "minimum": 0, "default": 1.0},
                "accompaniment_gain": {"type": "number", "minimum": 0, "default": 0.8},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "svc",
        "description": (
            "SVC 翻唱门面：action=list_engines（三引擎就绪列表：ready/reasons/"
            "install_hint）；list_models（只读扫描指定引擎模型/权重，缺省 sovits_svc）；"
            "infer（按 engine 执行变声，零样本引擎可用 voice_ref_id 或 "
            "reference_audio_path，返回 {status, output_filename, audio_url, engine}）。"
        ),
        "parameters": {
            "type": "object",
            "required": ["action"],
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["list_engines", "list_models", "infer"],
                    "description": "动作",
                },
                "engine": {
                    "type": "string",
                    "description": "引擎 id（sovits_svc/seedvc/yingmusic；缺省取配置默认引擎）",
                },
                "audio_path": {"type": "string", "description": "输入音频（infer 必填）"},
                "model_path": {"type": "string", "description": "模型路径（可选，缺省按声库）"},
                "speaker_id": {"type": "integer", "default": 0},
                "transpose": {"type": "integer", "default": 0},
                "voice_ref_id": {
                    "type": "string",
                    "description": "音色卡 id（零样本引擎；优先于 reference_audio_path）",
                },
                "reference_audio_path": {
                    "type": "string",
                    "description": "参考音频路径（零样本引擎）",
                },
                "engine_params": {
                    "type": "object",
                    "description": "引擎私有参数（如 cluster_model_path/diffusion_steps）",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "project_edit",
        "description": (
            "音频工程编辑（多轨/片段增删改）。operation ∈ create|list|get|update|delete|"
            "add_asset|import_song；payload 为该操作的参数对象。"
        ),
        "parameters": {
            "type": "object",
            "required": ["project_id", "operation"],
            "properties": {
                "project_id": {"type": "string", "minLength": 1, "description": "工程 id"},
                "operation": {"type": "string", "minLength": 1, "description": "编辑操作名"},
                "payload": {"type": "object", "description": "操作参数"},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "project_mixdown",
        "description": (
            "音频工程混音导出：按工程轨道/片段参数提交后台混音任务，"
            "返回 {status, task_id}；用返回值轮询任务状态（或直接访问 audio_url）。"
        ),
        "parameters": {
            "type": "object",
            "required": ["project_id"],
            "properties": {
                "project_id": {"type": "string", "minLength": 1, "description": "工程 id"},
                "output_filename": {
                    "type": "string",
                    "description": "输出文件名（可选，缺省 final.wav）",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "music_upload_audio",
        "description": (
            "受控上传音频（base64）：扩展名白名单 .wav/.mp3/.flac/.ogg/.m4a，"
            "大小上限 config.audio_upload.max_size_mb；落盘 data/input（UUID 命名）。"
            "返回 {filename, audio_path, size}。"
        ),
        "parameters": {
            "type": "object",
            "required": ["filename", "data"],
            "properties": {
                "filename": {
                    "type": "string",
                    "minLength": 1,
                    "description": "原始文件名（仅用于取扩展名）",
                },
                "data": {
                    "type": "string",
                    "minLength": 1,
                    "description": "音频文件内容的 base64 编码",
                },
            },
            "additionalProperties": False,
        },
    },
]

_FULL_TOOL_DEFINITIONS: list[dict] = _CORE_TOOL_DEFINITIONS + _EXTENDED_TOOL_DEFINITIONS
_TOOL_NAMES: list[str] = [tool["name"] for tool in _FULL_TOOL_DEFINITIONS]


# ---------------------------------------------------------------------------
# prompts（3）：virtual-singer-compose 复用既有模板；其余两条为新增编排指引
# ---------------------------------------------------------------------------

_COMPOSE_PROMPT_TEMPLATE = """你是虚拟歌手作曲与演唱助手。当用户要求作曲、写歌、唱歌或演唱时，严格按以下命令流完成（命令式编辑总线，merged.md §8）：

【完整命令流】
1. 调用 music_edit_score(command="create_draft", args={score?}) 新建草稿（score 可缺省建空白草稿；也可传入初始歌谱 v1/v2，v1 自动迁移）。记下返回的 draft_id
2. 用 music_edit_score 逐命令编辑草稿（每命令传 draft_id）：
   - add_note：旋律/伴奏轨加音符（args: {draft_id, track, pitch, beats, lyric?, offset?}）
   - add_chord：加和弦骨架（args: {draft_id, chord, beats, index?}）
   - add_track：加伴奏轨（args: {draft_id, name, program, mode, style?}）；program 见 music_list_instruments
   - arrange_track：编排 auto 轨（args: {draft_id, track_id, style?}；仅 auto 轨可用，style 见 music_list_instruments）
   - set_lyric/update_note/move_note/delete_note/update_chord/delete_chord/set_track_instrument/set_track_mode/set_track_mix/remove_track：细节编辑
3. 调用 music_edit_score(command="validate_draft", args={draft_id}) 全谱校验；若 result.valid=false，按 errors 修正后重新校验直至通过
4. 提交合成（等价 submit_draft 命令：物化 auto 轨 + 校验 + 提交流水线）：调用 music_sing(draft_id=<草稿id>)（可选 svc_model 变声、transpose 变调、vocal_gain/accompaniment_gain 增益）。记下返回的 task_id
5. 用 music_get_task(task_id) 轮询任务，直至 status 为 completed 或 failed
6. completed 时将结果中的 audio_url 交给用户播放；failed 时读取 error 向用户说明原因

【辅助工具】
- music_list_instruments()：列出 GM 128 音色（16 组）、节奏型枚举、鼓键映射，用于选 program/style
- music_validate_score(score)：独立校验一份歌谱 JSON（不经草稿，直接校验）

【命令流示例（小星星）】
music_edit_score(command="create_draft", args={"score": {"title": "小星星", "bpm": 100, "key": "C", "melody": [], "chords": [{"chord": "C", "beats": 4}]}})
  → draft_id
music_edit_score(command="add_note", args={"draft_id": <draft_id>, "track": "melody", "pitch": "C4", "beats": 1, "lyric": "一"})
music_edit_score(command="add_note", args={"draft_id": <draft_id>, "track": "melody", "pitch": "G4", "beats": 1, "lyric": "闪"})
# ... 继续加音符 ...
music_edit_score(command="add_track", args={"draft_id": <draft_id>, "name": "钢琴", "program": 0, "mode": "auto", "style": "block_chords"})
music_edit_score(command="arrange_track", args={"draft_id": <draft_id>, "track_id": "trk_1"})
music_edit_score(command="validate_draft", args={"draft_id": <draft_id>})  → valid=true
music_sing(draft_id=<draft_id>)  → {task_id, song_id, status}
music_get_task(task_id=<task_id>)  轮询至 completed → audio_url

【字段约束】
- 草稿 score：必填 title（歌名）、bpm（>0）、melody（≥1 音符）；chords 可空
- melody[] 音符：pitch 科学音高记谱（如 C4、A#3、Bb5），beats>0，lyric 逐字歌词（空串=延音）
- chords[] 和弦：chord 标记（如 C、G7、Am）+ beats>0
- 伴奏轨 program：GM 音色号 0–127（-1=打击乐轨，pitch 用鼓键名如 kick/snare）；style 节奏型 id 见 music_list_instruments
- 命令 args 形状详见 command-protocol.schema.json definitions.args_<command>
"""

_LYRICS_PROMPT_TEMPLATE = """你是歌词谱曲助手。根据给定歌词生成歌谱草稿并完成合成：

1. 解析歌词：按行/字切分为逐字序列，保持原文标点与段落换行语义（换行处可留 0.5~1 拍呼吸）
2. 调用 music_edit_score(command="create_draft", args={"score": {"title": <歌名>, "bpm": 100, "melody": [{"pitch": "C4", "beats": 1}], "chords": []}}) 建草稿
3. 逐字调用 music_edit_score(command="add_note", args={draft_id, track: "melody", pitch, beats, lyric}) 写入旋律；每句结尾可加长音
4. 用 music_edit_score(command="validate_draft", args={draft_id}) 校验并按 errors 修正
5. 调用 music_sing(draft_id=<draft_id>) 提交合成，随后用 music_get_task(task_id) 轮询至 completed，返回 audio_url

【约束】
- 音高使用科学音高记谱（C4/A#3/Bb5），beats>0；旋律音域建议 C3~C5
- 逐字歌词字段 lyric 必填（空串表示延音，仅用于句尾长音）
- 导出 MIDI/MusicXML 可用 music_export(format="midi"|"musicxml", draft_id=<draft_id>)
"""

_ARRANGEMENT_PROMPT_TEMPLATE = """你是编曲建议助手。针对已有歌谱给出伴奏编排方案并落地到草稿：

1. 读取歌谱：music_get_draft(draft_id) 或 music_validate_score(score) 获取规范化谱面
2. 调用 music_list_instruments() 获取 GM 音色分组、节奏型枚举（styles）与鼓键映射
3. 给出 2~3 套编排方案（每套：乐器组合 + 节奏型 + 声部层次说明 + 适用情绪）
4. 用户选定后落地：
   - music_edit_score(command="add_track", args={draft_id, name, program, mode: "auto", style})
   - music_edit_score(command="arrange_track", args={draft_id, track_id}) 生成伴奏事件
   - music_edit_score(command="set_track_mix", args={draft_id, track_id, volume?, pan?}) 调整音量/声像
5. 用 music_edit_score(command="validate_draft", args={draft_id}) 校验，最后 music_sing(draft_id=<draft_id>) 合成试听

【约束】
- program 取 0–127（打击乐轨用 -1，事件 pitch 用 kick/snare 等鼓键名）
- style 必须是 music_list_instruments() 返回的 styles[].id（如 block_chords/rock_4beat），否则 STYLE_UNKNOWN
"""

_PROMPT_DEFINITIONS: list[dict] = [
    {
        "name": "virtual-singer-compose",
        "description": (
            "虚拟歌手作曲与演唱：根据用户要求生成歌谱 JSON，校验后提交歌曲合成，"
            "轮询任务直至产出可播放的成品音频（歌谱→validate→sing→轮询→audio_url）。"
        ),
        "prompt_template": _COMPOSE_PROMPT_TEMPLATE,
        "trigger_keywords": ["唱歌", "作曲", "写歌", "演唱"],
        "trigger_events": [],
        "auto_inject": True,
        "arguments": [
            {
                "name": "request",
                "description": "用户的作曲/演唱需求描述",
                "required": False,
            }
        ],
    },
    {
        "name": "compose-from-lyrics",
        "description": (
            "按歌词谱曲：把歌词切分为逐字旋律，建草稿、逐字加音符、校验后合成，"
            "返回可播放 audio_url。"
        ),
        "prompt_template": _LYRICS_PROMPT_TEMPLATE,
        "trigger_keywords": ["歌词", "谱曲", "配曲", "给词写歌"],
        "trigger_events": [],
        "auto_inject": False,
        "arguments": [
            {"name": "lyrics", "description": "歌词文本", "required": True},
            {"name": "title", "description": "歌名（可选）", "required": False},
        ],
    },
    {
        "name": "arrangement-suggestions",
        "description": (
            "编曲建议：基于现有歌谱给出多套伴奏编排方案，并将选定方案落地为伴奏轨"
            "（add_track/arrange_track/set_track_mix）。"
        ),
        "prompt_template": _ARRANGEMENT_PROMPT_TEMPLATE,
        "trigger_keywords": ["编曲", "伴奏", "配器", "节奏型"],
        "trigger_events": [],
        "auto_inject": False,
        "arguments": [
            {"name": "draft_id", "description": "待编排草稿 id（可选）", "required": False},
            {"name": "score", "description": "待编排歌谱 JSON（可选）", "required": False},
        ],
    },
]

# ---------------------------------------------------------------------------
# resources（3）
# ---------------------------------------------------------------------------

_RESOURCE_DEFINITIONS: list[dict] = [
    {
        "uri": "score://schema-v2",
        "name": "score-schema-v2",
        "description": "VoiceWorkStation 歌谱契约 v2（JSON Schema，含默认值与迁移说明）",
        "mimeType": "application/schema+json",
        "template": False,
    },
    {
        "uri": "draft://{id}",
        "name": "draft",
        "description": "草稿快照（CommandResult.snapshot + version），id 为 create_draft 返回的 draft_id",
        "mimeType": "application/json",
        "template": True,
    },
    {
        "uri": "audio://{category}",
        "name": "audio-category",
        "description": "受控音频目录列表（category ∈ songs/svc-results/duet/projects）",
        "mimeType": "application/json",
        "template": True,
    },
]


# ---------------------------------------------------------------------------
# 内部辅助
# ---------------------------------------------------------------------------


def _error(code: str, message: str, details: Optional[dict] = None) -> dict:
    """构造结构化错误（success=false 的 error 字段）。"""
    error: dict[str, Any] = {"code": code, "message": message}
    if details:
        error["details"] = details
    return error


# ---------------------------------------------------------------------------
# 分发期参数校验（#23：call_tool 按 inputSchema 做最小校验）
# ---------------------------------------------------------------------------

_TOOL_ARG_VALIDATORS: dict[str, Any] = {}


def _shallow_arg_schema(parameters: dict) -> dict:
    """把工具 parameters 收敛为「顶层 required/type/enum」浅层 schema。

    为什么不做递归校验：`music_validate_score` / `music_sing` 的 `score` 属性内嵌整份
    score-v2 schema，该工具的职责就是接收**非法歌谱**并返回 `{valid:false, errors}`；
    递归校验会在入口把非法歌谱拦成 TOOL_ARGS_INVALID，摧毁其语义。命令级深校验仍由
    `draft_registry.execute_command` 承担（COMMAND_ARGS_INVALID）。
    """
    properties: dict[str, dict] = {}
    for key, spec in (parameters.get("properties") or {}).items():
        shallow: dict[str, Any] = {}
        if isinstance(spec, dict):
            if "type" in spec:
                shallow["type"] = spec["type"]
            if "enum" in spec:
                shallow["enum"] = spec["enum"]
        properties[key] = shallow
    schema: dict[str, Any] = {"type": "object", "properties": properties}
    required = parameters.get("required")
    if required:
        schema["required"] = list(required)
    return schema


def _tool_arg_validator(name: str) -> Optional[Any]:
    """取目标工具的浅层 JSON Schema 校验器（按工具名缓存）；未知工具返回 None。"""
    if name in _TOOL_ARG_VALIDATORS:
        return _TOOL_ARG_VALIDATORS[name]
    definition = next((tool for tool in _FULL_TOOL_DEFINITIONS if tool["name"] == name), None)
    if definition is None:
        return None
    validator = jsonschema.Draft7Validator(_shallow_arg_schema(definition.get("parameters") or {}))
    _TOOL_ARG_VALIDATORS[name] = validator
    return validator


def _validate_tool_arguments(name: str, args: dict) -> Optional[dict]:
    """按工具 inputSchema 做最小校验；通过返回 None，失败返回结构化错误 dict。"""
    validator = _tool_arg_validator(name)
    if validator is None:
        return None
    errors = sorted(validator.iter_errors(args), key=lambda exc: [str(part) for part in exc.absolute_path])
    if not errors:
        return None
    detail_items = []
    for exc in errors:
        path = ".".join(str(part) for part in exc.absolute_path) or "(顶层)"
        detail_items.append({"path": path, "message": exc.message, "validator": exc.validator})
    first = detail_items[0]
    return _error(
        "TOOL_ARGS_INVALID",
        f"工具 {name} 参数不符合 inputSchema：{first['path']} {first['message']}",
        {"errors": detail_items, "tool": name},
    )


def _song_pipeline():
    """定位歌曲流水线单例。

    13#5：协议层不得反向依赖 api 层（api/cxfc_plugin.py 自述为本注册表的 HTTP 消费层），
    故直接取 services.song_pipeline 的模块级单例——api/cxfc_plugin 的 get_song_pipeline
    只是同一函数的转发别名，两者指向同一对象，行为不变。
    """
    from workstation.services.song_pipeline import get_song_pipeline

    return get_song_pipeline()


def _audio_category_dirs() -> dict[str, Path]:
    """受控音频类别 → 目录（13#5：协议层自持映射，不再导入 api.protocol_status）。

    取值来源全部位于 config/services 层：`music.songs_dir`、`sovits_svc.infer_output_dir`、
    `services.duet_pipeline.DUET_DIR`、`projects.data_dir`。与
    `api/protocol_status.audio_category_dirs()` 的口径由 `tests/test_tool_registry.py`
    的 parity 用例逐类别断言，避免两处白名单漂移。
    """
    from workstation.services.duet_pipeline import DUET_DIR

    settings = get_settings()
    return {
        "songs": Path(settings.music.songs_dir),
        "svc-results": Path(settings.sovits_svc.infer_output_dir),
        "duet": Path(DUET_DIR),
        "projects": Path(settings.projects.data_dir),
    }


def _list_audio_files_in(category: str, base_dir: Path) -> list[dict]:
    """扫描单个类别目录下的可解码音频（13#5：与 api.protocol_status 同规则实现）。

    URL/相对路径/大小/mtime 全部服务端生成；越界条目丢弃（防路径穿越兜底）。
    """
    from workstation.services.uploads import DECODABLE_AUDIO_SUFFIXES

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
        if len(files) >= _MAX_LISTED_AUDIO_FILES:
            break
        if not path.is_file() or path.suffix.lower() not in DECODABLE_AUDIO_SUFFIXES:
            continue
        try:
            relative = path.relative_to(base_resolved).as_posix()
        except ValueError:
            continue
        if not path.resolve().is_relative_to(base_resolved):
            continue
        stat = path.stat()
        files.append(
            {
                "category": category,
                "name": relative,
                "size": stat.st_size,
                "mtime": datetime.fromtimestamp(stat.st_mtime)
                .astimezone()
                .isoformat(timespec="seconds"),
                "url": f"/api/audio-files/{category}/{relative}",
            }
        )
    return files


def _list_audio_files(category: Optional[str] = None) -> list[dict]:
    """列出受控音频文件（category 缺省时聚合全部类别）。

    Raises:
        ValueError: category 不在白名单内。
    """
    dirs = _audio_category_dirs()
    if category is None:
        results: list[dict] = []
        for name in _AUDIO_CATEGORIES:
            results.extend(_list_audio_files_in(name, dirs[name]))
        return results
    if category not in dirs:
        raise ValueError(f"未知音频类别: {category}（可用: {', '.join(_AUDIO_CATEGORIES)}）")
    return _list_audio_files_in(category, dirs[category])


def _string_arg(args: dict, key: str) -> Optional[str]:
    """取非空字符串参数；缺失/空白/非字符串 → None。"""
    value = args.get(key)
    if isinstance(value, str) and value.strip():
        return value.strip()
    return None


# ---------------------------------------------------------------------------
# core 6 handlers（与改造前 api/cxfc_plugin.py 行为一致）
# ---------------------------------------------------------------------------


async def _handle_edit_score(args: dict) -> dict:
    """music_edit_score：命令门面 → CommandResult（draft_id 仅 create_draft 可缺省）。

    draft_id 位置口径（**以 inputSchema 声明为准 = 顶层**）：
    - `parameters.properties.draft_id`（顶层）为声明权威，`/tools` 发现面看到的就是它；
    - 冻结契约 `command-protocol.schema.json` 的 `args_<command>.required` 仍要求
      `args.draft_id`，故接受 `args.draft_id` 作为**契约兼容回退**；
    - 两处同时出现且值不一致 → `COMMAND_ARGS_INVALID`（显式报错，不静默择一）；
    - 归一化后把 `draft_id` 注入命令 args 的**浅拷贝**以满足契约校验；`create_draft`
      则剔除该键（`args_create_draft` 为 additionalProperties=false 且无此字段，命令本身忽略传入 id）。
    """
    command = args.get("command")
    if not isinstance(command, str) or not command:
        return {
            "success": False,
            "error": _error("COMMAND_ARGS_INVALID", "参数 command 缺失或不是字符串", {"missing": "command"}),
        }
    command_args = args.get("args")
    if not isinstance(command_args, dict):
        return {
            "success": False,
            "error": _error("COMMAND_ARGS_INVALID", "参数 args 缺失或不是 JSON 对象", {"missing": "args"}),
        }
    normalized_args = dict(command_args)
    top_level_draft_id = args.get("draft_id")
    nested_draft_id = command_args.get("draft_id")
    top_place = top_level_draft_id if isinstance(top_level_draft_id, str) and top_level_draft_id else None
    nested_place = nested_draft_id if isinstance(nested_draft_id, str) and nested_draft_id else None
    if top_place is not None and nested_place is not None and top_place != nested_place:
        return {
            "success": False,
            "error": _error(
                "COMMAND_ARGS_INVALID",
                (
                    "draft_id 位置冲突：顶层 draft_id 与 args.draft_id 不一致"
                    f"（顶层={top_place!r}，args={nested_place!r}）；"
                    "draft_id 以顶层（inputSchema 声明）为准，两处同时给出时必须一致"
                ),
                {
                    "conflict": {"top_level": top_place, "args": nested_place},
                    "schema_location": "draft_id（顶层，inputSchema 声明）",
                },
            ),
        }
    effective_draft_id = top_place or nested_place or ""
    if command == "create_draft":
        normalized_args.pop("draft_id", None)  # args_create_draft 无该字段且 additionalProperties=false
    else:
        if not effective_draft_id:
            return {
                "success": False,
                "error": _error(
                    "COMMAND_ARGS_INVALID",
                    (
                        f"命令 {command!r} 需要 draft_id（仅 create_draft 可缺省）；"
                        "按 inputSchema 声明放在顶层 draft_id（args.draft_id 仅为契约兼容）"
                    ),
                    {"missing": "draft_id", "schema_location": "draft_id（顶层，inputSchema 声明）"},
                ),
            }
        normalized_args["draft_id"] = effective_draft_id
    result = draft_registry.execute_command(effective_draft_id, command, normalized_args)
    if result.get("success"):
        return {"success": True, "result": result}
    return {
        "success": False,
        "error": result.get("error", _error("SUBMIT_FAILED", "命令执行失败")),
    }


async def _handle_list_instruments(args: dict) -> dict:
    """music_list_instruments → {instrument_groups, styles, drum_keys}。"""
    return {"success": True, "result": inventory.get_inventory()}


async def _handle_validate_score(args: dict) -> dict:
    """music_validate_score → {valid, errors, normalized_score?}（v1 自动迁移 v2）。"""
    score = args.get("score")
    if not isinstance(score, dict):
        return {"success": False, "error": "参数 score 缺失或不是 JSON 对象"}
    ok, errors, normalized = validate_score(score)
    result: dict[str, Any] = {"valid": ok, "errors": errors}
    if ok:
        result["normalized_score"] = normalized
    return {"success": True, "result": result}


async def _handle_sing(args: dict) -> dict:
    """music_sing：draft_id（走 submit_draft）或 score（直接提交）。"""
    draft_id = args.get("draft_id")
    if isinstance(draft_id, str) and draft_id:
        params: dict[str, Any] = {}
        for key in ("svc_model", "speaker_id", "transpose", "vocal_gain", "accompaniment_gain"):
            if key in args:
                params[key] = args[key]
        cr = draft_registry.submit_draft(draft_id, **params)
        if cr.get("success"):
            logger.info("CXFC music_sing(draft_id) 已受理: draft_id=%s", draft_id)
            return {"success": True, "result": cr.get("result", {})}
        return {
            "success": False,
            "error": cr.get("error", {"code": "SUBMIT_FAILED", "message": "提交失败"}),
        }
    score = args.get("score")
    if not isinstance(score, dict):
        return {"success": False, "error": "参数 draft_id 或 score 至少提供一个"}
    ok, errors, _ = validate_score(score)
    if not ok:
        return {"success": False, "error": "歌谱校验失败: " + "; ".join(errors)}
    try:
        song_id = await _song_pipeline().submit(
            score,
            svc_model=(args.get("svc_model") or "").strip() or None,
            speaker_id=int(args.get("speaker_id", 0)),
            transpose=int(args.get("transpose", 0)),
            vocal_gain=float(args.get("vocal_gain", DEFAULT_VOCAL_GAIN)),
            accompaniment_gain=float(args.get("accompaniment_gain", DEFAULT_ACCOMPANIMENT_GAIN)),
        )
    except (TypeError, ValueError) as exc:
        return {"success": False, "error": f"参数非法: {exc}"}
    logger.info("CXFC music_sing 已受理: song_id=%s", song_id)
    return {
        "success": True,
        "result": {"song_id": song_id, "task_id": song_id, "status": "pending"},
    }


async def _handle_get_task(args: dict) -> dict:
    """music_get_task：task_id → 任务元数据。"""
    task_id = args.get("task_id") or args.get("song_id")
    if not isinstance(task_id, str) or not task_id:
        return {"success": False, "error": "参数 task_id 缺失或不是字符串"}
    info = _song_pipeline().get_task(task_id)
    if info is None:
        return {"success": False, "error": f"任务不存在: {task_id}"}
    return {"success": True, "result": info}


async def _handle_list_songs(args: dict) -> dict:
    """music_list_songs → {songs: [metadata 摘要]}。"""
    songs = _song_pipeline().list_songs()
    summaries = [
        {
            "song_id": s.get("song_id"),
            "title": s.get("title"),
            "status": s.get("status"),
            "stage": s.get("stage"),
            "progress": s.get("progress"),
            "error": s.get("error"),
            "created_at": s.get("created_at"),
            "finished_at": s.get("finished_at"),
            "audio_url": s.get("audio_url"),
        }
        for s in songs
    ]
    return {"success": True, "result": {"songs": summaries}}


# ---------------------------------------------------------------------------
# 扩展 handlers
# ---------------------------------------------------------------------------


async def _handle_get_draft(args: dict) -> dict:
    """music_get_draft → CommandResult（DRAFT_NOT_FOUND 透传）。"""
    draft_id = _string_arg(args, "draft_id")
    if draft_id is None:
        return {"success": False, "error": "参数 draft_id 缺失或不是字符串"}
    result = draft_registry.get_draft(draft_id)
    if result.get("success"):
        return {"success": True, "result": result}
    return {"success": False, "error": result.get("error", "草稿不存在")}


async def _handle_list_drafts(args: dict) -> dict:
    """music_list_drafts → {drafts: [{draft_id, title, version, updated_at}]}。"""
    return {"success": True, "result": {"drafts": draft_registry.list_drafts()}}


async def _handle_delete_draft(args: dict) -> dict:
    """music_delete_draft → {draft_id, deleted}（幂等）。"""
    draft_id = _string_arg(args, "draft_id")
    if draft_id is None:
        return {"success": False, "error": "参数 draft_id 缺失或不是字符串"}
    deleted = draft_registry.delete_draft(draft_id)
    return {"success": True, "result": {"draft_id": draft_id, "deleted": deleted}}


async def _handle_import_musicxml(args: dict) -> dict:
    """music_import_musicxml：xml 文本 → music21 解析 → 校验/规范化。"""
    xml = args.get("xml")
    if not isinstance(xml, str) or not xml.strip():
        return {"success": False, "error": "参数 xml 缺失或不是非空字符串"}
    try:
        score = musicxml_to_score(xml.encode("utf-8"))
    except MusicXMLImportError as exc:
        return {"success": False, "error": f"MusicXML 导入失败: {exc}"}
    except Exception as exc:  # music21 未预期异常统一转为可读错误
        return {"success": False, "error": f"MusicXML 解析失败: {type(exc).__name__}: {exc}"}
    ok, errors, normalized = validate_score(score)
    return {
        "success": True,
        "result": {
            "score": normalized if ok else score,
            "valid": ok,
            "errors": errors,
        },
    }


def _build_music21_stream(score: dict) -> Any:
    """由歌谱 v2 dict 构建 music21 Score（用于 MIDI/MusicXML 导出）。"""
    from music21 import harmony, meter, note, stream, tempo

    bpm_value = score.get("bpm", 120)
    try:
        bpm = float(bpm_value)
    except (TypeError, ValueError):
        bpm = 120.0
    ts = str(score.get("time_signature") or "4/4")
    try:
        measure_length = float(int(ts.split("/")[0]))
    except (ValueError, IndexError):
        ts = "4/4"
        measure_length = 4.0

    score_stream = stream.Score()

    # 旋律声部：按小节切分（避免 music21 WellFormed 警告）
    part = stream.Part()
    part.append(tempo.MetronomeMark(number=bpm))
    part.append(meter.TimeSignature(ts))
    measure = stream.Measure(number=1)
    part.append(measure)
    position = 0.0
    used = 0.0
    has_note = False
    for event in score.get("melody") or []:
        if not isinstance(event, dict):
            continue
        pitch = event.get("pitch")
        if not isinstance(pitch, str) or not pitch:
            continue
        try:
            beats = float(event.get("beats", 0))
        except (TypeError, ValueError):
            beats = 0.0
        if beats <= 0:
            continue
        if used > 0 and used + beats > measure_length:
            measure = stream.Measure(number=len(part.getElementsByClass(stream.Measure)) + 1)
            part.append(measure)
            used = 0.0
        item = note.Note(pitch, quarterLength=beats)
        lyric = event.get("lyric")
        if isinstance(lyric, str) and lyric:
            item.lyric = lyric
        measure.append(item)
        position += beats
        used += beats
        has_note = True
    if not has_note:
        measure.append(note.Rest(quarterLength=measure_length))
    score_stream.append(part)

    # 和弦声部：ChordSymbol 顺序排布（记谱用；MIDI 不参与发声）
    chords = [c for c in (score.get("chords") or []) if isinstance(c, dict) and c.get("chord")]
    if chords:
        chord_part = stream.Part()
        chord_measure = stream.Measure(number=1)
        chord_part.append(chord_measure)
        chord_used = 0.0
        for event in chords:
            try:
                beats = float(event.get("beats", 0) or 0)
            except (TypeError, ValueError):
                beats = 0.0
            if beats <= 0:
                beats = measure_length
            if chord_used > 0 and chord_used + beats > measure_length:
                chord_measure = stream.Measure(
                    number=len(chord_part.getElementsByClass(stream.Measure)) + 1
                )
                chord_part.append(chord_measure)
                chord_used = 0.0
            symbol = harmony.ChordSymbol(str(event["chord"]), quarterLength=min(beats, measure_length))
            chord_measure.append(symbol)
            chord_used += beats
        score_stream.append(chord_part)

    return score_stream


async def _handle_export(args: dict) -> dict:
    """music_export：midi/musicxml（music21 → base64）；wav 返回既有 song 的 audio_url。"""
    fmt = _string_arg(args, "format")
    if fmt not in ("midi", "musicxml", "wav"):
        return {
            "success": False,
            "error": _error(
                "EXPORT_FORMAT_INVALID",
                "参数 format 必须为 midi/musicxml/wav",
                {"format": args.get("format")},
            ),
        }

    if fmt == "wav":
        song_id = _string_arg(args, "song_id")
        if song_id is None:
            return {"success": False, "error": _error("EXPORT_ARGS_INVALID", "format=wav 需要 song_id")}
        info = _song_pipeline().get_task(song_id)
        if info is None:
            return {"success": False, "error": f"歌曲任务不存在: {song_id}"}
        audio_url = info.get("audio_url")
        if not audio_url:
            return {
                "success": False,
                "error": _error(
                    "EXPORT_AUDIO_NOT_READY",
                    f"歌曲 {song_id} 尚未产出音频（status={info.get('status')}）",
                ),
            }
        return {
            "success": True,
            "result": {"format": "wav", "song_id": song_id, "audio_url": audio_url, "status": info.get("status")},
        }

    # 歌谱来源：draft_id 优先，其次 score
    score: Optional[dict] = None
    draft_id = _string_arg(args, "draft_id")
    if draft_id is not None:
        cr = draft_registry.get_draft(draft_id)
        if not cr.get("success"):
            return {"success": False, "error": cr.get("error", "草稿不存在")}
        score = cr.get("snapshot")
    elif isinstance(args.get("score"), dict):
        score = args["score"]
    if not isinstance(score, dict):
        return {"success": False, "error": _error("EXPORT_ARGS_INVALID", "需要 draft_id 或 score 提供歌谱")}

    ok, errors, normalized = validate_score(score)
    if not ok:
        return {"success": False, "error": "歌谱校验失败: " + "; ".join(errors)}
    score = normalized

    try:
        export_stream = _build_music21_stream(score)
    except Exception as exc:
        return {"success": False, "error": f"music21 构建谱面失败: {type(exc).__name__}: {exc}"}

    suffix = ".mid" if fmt == "midi" else ".musicxml"
    title = str(score.get("title") or "score")
    with tempfile.TemporaryDirectory() as temp_dir:
        target = os.path.join(temp_dir, f"export{suffix}")
        try:
            export_stream.write(fmt, fp=target)
            with open(target, "rb") as fp:
                payload = fp.read()
        except Exception as exc:
            return {"success": False, "error": f"music21 导出失败: {type(exc).__name__}: {exc}"}

    return {
        "success": True,
        "result": {
            "format": fmt,
            "encoding": "base64",
            "filename": f"{title}{suffix}",
            "size": len(payload),
            "data": base64.b64encode(payload).decode("ascii"),
        },
    }


def _collect_audio_files(category: Optional[str]) -> list[dict]:
    """协议层自持的受控目录扫描（13#5：不再经 api 层转发）。"""
    return _list_audio_files(category)


async def _handle_list_audio_files(args: dict) -> dict:
    """music_list_audio_files → {files: [{category, name, size, mtime, url}]}。"""
    category = args.get("category")
    if category is not None and category not in _AUDIO_CATEGORY_ENUM:
        return {
            "success": False,
            "error": _error("AUDIO_CATEGORY_UNKNOWN", f"未知音频类别: {category}"),
        }
    try:
        files = _collect_audio_files(category)
    except ValueError as exc:
        return {"success": False, "error": str(exc)}
    return {"success": True, "result": {"files": files}}


async def _handle_waveform(args: dict) -> dict:
    """music_waveform：读 WAV → 降采样峰值（soundfile + numpy）。"""
    category = args.get("category")
    filename = _string_arg(args, "filename")
    if category not in _AUDIO_CATEGORY_ENUM:
        return {"success": False, "error": _error("AUDIO_CATEGORY_UNKNOWN", f"未知音频类别: {category}")}
    if filename is None:
        return {"success": False, "error": "参数 filename 缺失或不是非空字符串"}

    directory = _audio_category_dirs().get(category)
    if directory is None:
        return {"success": False, "error": _error("AUDIO_CATEGORY_UNKNOWN", f"未知音频类别: {category}")}
    resolved = _resolve_within(directory, filename)
    if resolved is None:
        return {"success": False, "error": "非法文件路径（越出受控目录）"}
    if not resolved.is_file():
        return {"success": False, "error": f"音频文件不存在: {category}/{filename}"}

    try:
        import numpy as np
        import soundfile as sf

        data, sample_rate = sf.read(str(resolved), dtype="float32", always_2d=True)
    except Exception as exc:
        return {"success": False, "error": f"WAV 读取失败: {type(exc).__name__}: {exc}"}

    if data.size == 0:
        return {"success": False, "error": f"音频为空: {category}/{filename}"}
    mono = data.mean(axis=1) if data.shape[1] > 1 else data[:, 0]
    points = args.get("points", 1000)
    try:
        points = int(points)
    except (TypeError, ValueError):
        points = 1000
    points = max(16, min(points, 20000))
    frame_count = int(mono.shape[0])
    bucket = max(1, frame_count // points)
    peaks: list[float] = []
    for start in range(0, frame_count, bucket):
        chunk = mono[start : start + bucket]
        if chunk.size:
            peaks.append(float(np.max(np.abs(chunk))))
    if len(peaks) > points:
        peaks = peaks[:points]
    return {
        "success": True,
        "result": {
            "category": category,
            "name": Path(filename).as_posix(),
            "sample_rate": int(sample_rate),
            "frames": frame_count,
            "duration": round(frame_count / float(sample_rate), 3),
            "points": len(peaks),
            "peaks": peaks,
        },
    }


def _resolve_within(base_dir: Path, relative: str) -> Optional[Path]:
    """解析 relative 并校验仍位于 base_dir 内（防路径穿越），越界返回 None。"""
    try:
        base_resolved = Path(base_dir).resolve()
        resolved = (base_resolved / relative).resolve()
    except (OSError, ValueError):
        return None
    if not resolved.is_relative_to(base_resolved):
        return None
    return resolved


async def _handle_cover(args: dict) -> dict:
    """cover：analyze / model_profiles / duet_submit / duet_status。"""
    action = _string_arg(args, "action")
    if action not in ("analyze", "model_profiles", "duet_submit", "duet_status"):
        return {
            "success": False,
            "error": _error(
                "COVER_ACTION_INVALID",
                "参数 action 必须为 analyze/model_profiles/duet_submit/duet_status",
            ),
        }

    if action == "model_profiles":
        from workstation.services.voice_profile_store import list_profiles

        return {"success": True, "result": {"profiles": list_profiles()}}

    if action == "analyze":
        audio_path = _string_arg(args, "audio_path")
        if audio_path is None:
            return {"success": False, "error": _error("COVER_ARGS_INVALID", "action=analyze 需要 audio_path")}
        from fastapi import HTTPException

        # O-9：协议层只依赖 services 层（此前运行期 from workstation.api import cover）
        from workstation.services import cover_analysis
        from workstation.services.security_utils import UploadPathError
        from workstation.services.vocal_analysis import (
            VoiceAnalysisError,
            analyze_with_separation,
        )
        from workstation.services.vocal_separator import SeparationError, VocalSeparator

        settings = get_settings()
        try:
            audio = cover_analysis.validate_input_path(audio_path)
        except UploadPathError as exc:
            return {"success": False, "error": _error("COVER_AUDIO_INVALID", str(exc))}

        separator = VocalSeparator()
        try:
            profile, separation_used = await analyze_with_separation(
                audio, separator, settings.cover_analysis.f0_confidence
            )
        except SeparationError as exc:
            detail = str(exc)
            if "setup_separation.py" not in detail:
                detail = f"{detail}；{cover_analysis.separation_unavailable_detail()}"
            return {"success": False, "error": _error("SEPARATION_UNAVAILABLE", detail)}
        except VoiceAnalysisError as exc:
            return {"success": False, "error": _error("VOICE_ANALYSIS_FAILED", f"音域分析失败：{exc}")}

        body: dict[str, Any] = {
            "audio_path": str(audio),
            "separation_used": separation_used,
            "profile": profile.to_dict(),
        }
        model_name = _string_arg(args, "model_name")
        if model_name:
            body["model_name"] = model_name
            try:
                await cover_analysis.build_transpose_advice(body, profile, model_name)
            except Exception as exc:  # 画像不可算等边界不阻断分析结果
                logger.warning("cover analyze 推荐转调失败: %s", exc)
                body["profile_unavailable"] = "模型训练数据不可得，无法推荐 transpose"
        return {"success": True, "result": body}

    if action == "duet_submit":
        audio_path = _string_arg(args, "audio_path")
        if audio_path is None:
            return {"success": False, "error": _error("COVER_ARGS_INVALID", "duet_submit 需要 audio_path")}
        from workstation.services import cover_analysis
        from workstation.services import duet_pipeline

        if not cover_analysis.separation_ready():
            return {
                "success": False,
                "error": _error(
                    "SEPARATION_UNAVAILABLE", cover_analysis.separation_unavailable_detail()
                ),
            }
        allowed_keys = (
            "audio_path",
            "model_a",
            "model_b",
            "transpose_a",
            "transpose_b",
            "auto_transpose",
            "query_a",
            "query_b",
            "gain_a",
            "gain_b",
            "accompaniment_gain",
        )
        params = {key: args[key] for key in allowed_keys if key in args}
        # N-4 收口：与 REST 侧 api/duet.py 同源白名单（仅 data/input 上传产物），
        # 工具面不得把任意本地路径直接交给 create_duet_task（service 层只兜底 is_file）。
        from workstation.services.security_utils import (
            UploadPathError,
            resolve_input_audio_path,
        )

        try:
            resolved_audio = resolve_input_audio_path(
                audio_path, get_settings().audio_upload.input_dir
            )
        except UploadPathError as exc:
            return {"success": False, "error": _error("DUET_ARGS_INVALID", str(exc))}
        params["audio_path"] = str(resolved_audio)
        try:
            task_id = await duet_pipeline.create_duet_task(params)
        except ValueError as exc:
            return {"success": False, "error": _error("DUET_ARGS_INVALID", str(exc))}
        return {"success": True, "result": {"status": "accepted", "task_id": task_id}}

    # duet_status
    task_id = _string_arg(args, "task_id")
    if task_id is None:
        return {"success": False, "error": _error("COVER_ARGS_INVALID", "duet_status 需要 task_id")}
    from workstation.services import duet_pipeline

    task = duet_pipeline.get_duet_task(task_id)
    if task is None:
        return {"success": False, "error": f"合唱任务不存在: {task_id}"}
    return {"success": True, "result": task}


_SVC_ACTIONS = ("list_engines", "list_models", "infer")


def _svc_request_from(payload: dict) -> Any:
    """把工具/薄委托入参转为 ``SvcRequest``；缺 audio_path 抛 ValueError。

    N-2 收口：与 ``api/svc.py`` 同源（``services/svc/base`` 的公开 helper），
    入口校验 audio_path / reference_audio_path 落在 ``data/`` 白名单根内且文件存在，
    并把 resolve 后的绝对路径与白名单根注入请求；越界抛 ``SvcError``
    （``SVC_AUDIO_PATH_INVALID``，400），由 ``_handle_svc`` 转 success=false。
    """
    from workstation.services.svc.base import (
        SvcRequest,
        allowed_audio_root,
        resolve_allowed_audio_path,
    )

    if not isinstance(payload, dict):
        raise ValueError("SVC 请求必须是 JSON 对象")
    audio_path = payload.get("audio_path")
    if not isinstance(audio_path, str) or not audio_path.strip():
        raise ValueError("action=infer 需要非空 audio_path")
    engine_params = payload.get("engine_params")
    if not isinstance(engine_params, dict):
        engine_params = {}
    if payload.get("cluster_model_path") and "cluster_model_path" not in engine_params:
        engine_params["cluster_model_path"] = payload["cluster_model_path"]

    root = allowed_audio_root()
    resolved_audio = resolve_allowed_audio_path(audio_path, root=root)
    raw_reference = payload.get("reference_audio_path")
    resolved_reference = (
        resolve_allowed_audio_path(raw_reference, root=root, field="reference_audio_path")
        if isinstance(raw_reference, str) and raw_reference.strip()
        else None
    )
    return SvcRequest(
        engine=str(payload.get("engine") or "").strip(),
        audio_path=str(resolved_audio),
        model_path=(
            str(payload["model_path"]).strip() if payload.get("model_path") else None
        ),
        speaker_id=int(payload.get("speaker_id") or 0),
        transpose=int(payload.get("transpose") or 0),
        reference_audio_path=str(resolved_reference) if resolved_reference else None,
        voice_ref_id=(
            str(payload["voice_ref_id"]).strip() if payload.get("voice_ref_id") else None
        ),
        engine_params=dict(engine_params),
        allowed_audio_root=root,
    )


async def _handle_svc(args: dict) -> dict:
    """svc：list_engines / list_models / infer（统一委托 services/svc/registry）。"""
    action = _string_arg(args, "action")
    if action not in _SVC_ACTIONS:
        return {
            "success": False,
            "error": _error("SVC_ACTION_INVALID", "参数 action 必须为 list_engines/list_models/infer"),
        }

    from workstation.services.svc import registry
    from workstation.services.svc.base import SvcError

    if action == "list_engines":
        engines = await registry.list_engines()
        return {
            "success": True,
            "result": {
                "default_engine": registry.default_engine_id(),
                "engines": [item.to_dict() for item in engines],
            },
        }

    if action == "list_models":
        # 缺省 sovits_svc 保持旧工具语义（不随配置默认引擎漂移）
        engine_id = _string_arg(args, "engine") or "sovits_svc"
        try:
            models = await registry.get_engine_models(engine_id)
        except SvcError as exc:
            return {
                "success": False,
                "error": _error(exc.code, exc.message, exc.details),
            }
        return {"success": True, "result": {"engine": engine_id, "models": models}}

    try:
        request = _svc_request_from(args)
    except (TypeError, ValueError) as exc:
        return {"success": False, "error": _error("SVC_ARGS_INVALID", str(exc))}
    except SvcError as exc:
        # 入口白名单校验失败（SVC_AUDIO_PATH_INVALID 等）：工具面统一 success=false
        return {"success": False, "error": _error(exc.code, exc.message, exc.details)}
    try:
        result = await registry.infer(request)
    except SvcError as exc:
        return {"success": False, "error": _error(exc.code, exc.message, exc.details)}
    except Exception as exc:  # noqa: BLE001 - 工具面统一 success=false
        return {"success": False, "error": f"SVC 推理失败: {type(exc).__name__}: {exc}"}
    return {"success": True, "result": result.to_dict()}


def _load_projects_module() -> Any:
    """加载音频工程模块；未接入时返回 None（T10 将提供实现）。"""
    try:
        import workstation.projects as projects  # type: ignore[import-not-found]

        return projects
    except ImportError:
        return None


_PROJECT_NOT_READY = {
    "code": "PROJECT_NOT_READY",
    "message": "音频工程模块尚未接入（T10 落地后可用）；工具已登记，当前不执行任何文件操作",
}


async def _call_project_function(function: Any, *positional: Any) -> dict:
    """调用工程模块函数（同步/异步兼容）。"""
    result = function(*positional)
    if inspect.isawaitable(result):
        result = await result
    return {"success": True, "result": result}


async def _handle_project_edit(args: dict) -> dict:
    """project_edit：委托 workstation.projects；未接入 → PROJECT_NOT_READY。"""
    project_id = _string_arg(args, "project_id")
    operation = _string_arg(args, "operation")
    if project_id is None or operation is None:
        return {
            "success": False,
            "error": _error("PROJECT_ARGS_INVALID", "project_edit 需要 project_id 与 operation"),
        }
    projects = _load_projects_module()
    edit = getattr(projects, "execute_project_command", None) if projects else None
    if edit is None:
        return {"success": False, "error": dict(_PROJECT_NOT_READY)}
    payload = args.get("payload") if isinstance(args.get("payload"), dict) else {}
    try:
        return await _call_project_function(edit, project_id, operation, payload)
    except Exception as exc:
        return {"success": False, "error": f"工程编辑失败: {type(exc).__name__}: {exc}"}


async def _handle_project_mixdown(args: dict) -> dict:
    """project_mixdown：委托 workstation.projects；未接入 → PROJECT_NOT_READY。"""
    project_id = _string_arg(args, "project_id")
    if project_id is None:
        return {"success": False, "error": _error("PROJECT_ARGS_INVALID", "project_mixdown 需要 project_id")}
    projects = _load_projects_module()
    mixdown = getattr(projects, "mixdown_project", None) if projects else None
    if mixdown is None:
        return {"success": False, "error": dict(_PROJECT_NOT_READY)}
    output_filename = _string_arg(args, "output_filename") or "final.wav"
    try:
        return await _call_project_function(mixdown, project_id, output_filename)
    except Exception as exc:
        return {"success": False, "error": f"工程混音失败: {type(exc).__name__}: {exc}"}


# 13#4 收口：上传扩展名唯一真相源 = services/uploads（与 REST /api/audio-uploads 的
# `_ALLOWED_EXTENSIONS` 是同一个 frozenset 对象，模块顶部 import）。此前的字面量副本已
# 删除——值相等的副本会让「改一处漏一处」无声通过，故 tests/test_tool_registry.py 用
# 身份断言（is）守卫。
_UPLOAD_EXTENSIONS = DECODABLE_AUDIO_SUFFIXES
_UPLOAD_CHUNK = 1024 * 1024
_MAX_BASE64_LENGTH_RATIO = 4.0 / 3.0


async def _handle_upload_audio(args: dict) -> dict:
    """music_upload_audio：base64 解码 + 扩展/大小白名单 + UUID 落盘 data/input。"""
    filename = _string_arg(args, "filename")
    if filename is None:
        return {"success": False, "error": "参数 filename 缺失或不是非空字符串"}
    data = args.get("data")
    if not isinstance(data, str) or not data:
        return {"success": False, "error": "参数 data 缺失或不是非空 base64 字符串"}

    suffix = Path(filename).suffix.lower()
    if suffix not in _UPLOAD_EXTENSIONS:
        return {
            "success": False,
            "error": _error(
                "UPLOAD_EXTENSION_INVALID",
                f"不支持的音频格式: {suffix or '(无扩展名)'}；仅允许: {', '.join(sorted(_UPLOAD_EXTENSIONS))}",
            ),
        }

    settings = get_settings()
    max_bytes = max(1, int(settings.audio_upload.max_size_mb)) * 1024 * 1024
    # 预检 base64 长度，避免解码超大载荷占用内存
    if len(data) > (max_bytes * _MAX_BASE64_LENGTH_RATIO) + 4:
        return {
            "success": False,
            "error": _error(
                "UPLOAD_TOO_LARGE",
                f"文件过大，超过上限 {settings.audio_upload.max_size_mb}MB",
            ),
        }
    try:
        payload = base64.b64decode(data, validate=True)
    except (ValueError, binascii.Error) as exc:
        return {"success": False, "error": f"base64 解码失败: {exc}"}
    if not payload:
        return {"success": False, "error": "上传内容为空"}
    if len(payload) > max_bytes:
        return {
            "success": False,
            "error": _error(
                "UPLOAD_TOO_LARGE",
                f"文件过大: {len(payload)} 字节，超过上限 {settings.audio_upload.max_size_mb}MB",
            ),
        }

    input_dir = Path(settings.audio_upload.input_dir).resolve()
    input_dir.mkdir(parents=True, exist_ok=True)
    target = input_dir / f"{uuid.uuid4().hex[:12]}{suffix}"
    if not target.resolve().is_relative_to(input_dir):
        return {"success": False, "error": "非法落盘路径"}
    try:
        target.write_bytes(payload)
    except OSError as exc:
        return {"success": False, "error": f"落盘失败: {exc}"}

    logger.info("CXFC music_upload_audio: %s (%d bytes)", target.name, len(payload))
    return {
        "success": True,
        "result": {"filename": target.name, "audio_path": str(target), "size": len(payload)},
    }


# ---------------------------------------------------------------------------
# 工具名 → 处理器
# ---------------------------------------------------------------------------

_TOOL_HANDLERS: dict[str, Callable[[dict], Awaitable[dict]]] = {
    "music_edit_score": _handle_edit_score,
    "music_list_instruments": _handle_list_instruments,
    "music_validate_score": _handle_validate_score,
    "music_sing": _handle_sing,
    "music_get_task": _handle_get_task,
    "music_list_songs": _handle_list_songs,
    "music_get_draft": _handle_get_draft,
    "music_list_drafts": _handle_list_drafts,
    "music_delete_draft": _handle_delete_draft,
    "music_import_musicxml": _handle_import_musicxml,
    "music_export": _handle_export,
    "music_list_audio_files": _handle_list_audio_files,
    "music_waveform": _handle_waveform,
    "cover": _handle_cover,
    "svc": _handle_svc,
    "project_edit": _handle_project_edit,
    "project_mixdown": _handle_project_mixdown,
    "music_upload_audio": _handle_upload_audio,
}


# ---------------------------------------------------------------------------
# 公开 API（contracts/voicews_protocols.pyi）
# ---------------------------------------------------------------------------


def get_tool_definitions(scope: str = "core") -> list[dict]:
    """返回工具定义清单（深拷贝，调用方修改不污染注册表）。

    Args:
        scope: "full" 返回 18 个工具；其他取值按 "core" 返回 6 个核心工具。

    Raises:
        无
    """
    source = _FULL_TOOL_DEFINITIONS if str(scope).strip().lower() == "full" else _CORE_TOOL_DEFINITIONS
    return copy.deepcopy(source)


def get_skill_definitions() -> list[dict]:
    """返回 CXFC 技能定义（SkillDefinition 形状，保留原 virtual-singer-compose）。"""
    prompt = _PROMPT_DEFINITIONS[0]
    return [
        {
            "name": prompt["name"],
            "description": prompt["description"],
            "prompt_template": prompt["prompt_template"],
            "trigger_keywords": list(prompt["trigger_keywords"]),
            "trigger_events": list(prompt["trigger_events"]),
            "auto_inject": prompt["auto_inject"],
        }
    ]


def get_prompt_definitions() -> list[dict]:
    """返回 MCP prompts 定义清单（3 条）。"""
    return copy.deepcopy(_PROMPT_DEFINITIONS)


def get_resource_definitions() -> list[dict]:
    """返回 MCP resources 定义清单（3 条）。"""
    return copy.deepcopy(_RESOURCE_DEFINITIONS)


def _run_sync(awaitable: Any) -> Any:
    """在同步上下文运行协程；已在事件循环内时显式拒绝（避免嵌套 loop）。"""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(awaitable)
    awaitable.close()
    raise RuntimeError("当前处于事件循环内，请改经 call_tool 的异步分发入口")


def list_svc_engines() -> list[dict[str, Any]]:
    """返回三引擎就绪列表（薄委托 ``services/svc/registry.list_engines``）。"""
    from workstation.services.svc import registry

    return [item.to_dict() for item in _run_sync(registry.list_engines())]


def svc_infer(request: dict[str, Any]) -> dict[str, Any]:
    """统一 SVC 推理入口（薄委托 ``services/svc/registry.infer``）。"""
    from workstation.services.svc import registry

    return _run_sync(registry.infer(_svc_request_from(request))).to_dict()


def list_voice_refs() -> list[dict[str, Any]]:
    """返回音色卡摘要列表（薄委托 ``voice_refs.store.list_summaries``）。"""
    from workstation.services.voice_refs import store

    return store.list_summaries()


def create_voice_ref(payload: dict[str, Any]) -> dict[str, Any]:
    """创建音色卡（薄委托 ``voice_refs.store.create_card``）。"""
    from workstation.services.voice_refs import store

    if not isinstance(payload, dict):
        raise ValueError("payload 必须是 JSON 对象")
    name = str(payload.get("name") or "").strip()
    source = payload.get("audio_path") or payload.get("source") or payload.get("upload_id")
    if isinstance(source, dict):
        source = source.get("path") or source.get("audio_path")
    if not name:
        raise ValueError("VOICE_REF_INVALID: 缺少 name")
    if not isinstance(source, str) or not source.strip():
        raise ValueError("VOICE_REF_INVALID: 需要 audio_path / source / upload_id")
    try:
        return store.create_card(
            name,
            source.strip(),
            tags=payload.get("tags"),
            rating=payload.get("rating", 0),
            original_filename=payload.get("filename"),
        )
    except store.VoiceRefError as exc:
        raise ValueError(exc.message) from exc


async def call_tool(name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
    """统一工具分发入口（全量，不受 tool_scope 影响）。

    分发前按目标工具 `inputSchema` 做最小校验（顶层 required/type/enum），不通过即返回
    `error.code = "TOOL_ARGS_INVALID"` 且**不执行** handler；未知工具维持 `success=false`
    （不升级为 HTTP 500）。

    Args:
        name: 工具名
        arguments: 工具参数

    Returns:
        {"success": bool, "result": Any} 或 {"success": False, "error": Any}
    """
    if arguments is None:
        args: dict[str, Any] = {}
    elif isinstance(arguments, dict):
        args = arguments
    else:
        return {"success": False, "error": "参数 arguments 必须是 JSON 对象"}

    handler = _TOOL_HANDLERS.get(name) if isinstance(name, str) else None
    if handler is None:
        available = ", ".join(_TOOL_NAMES)
        logger.info("协议注册表拒绝未知工具: %r", name)
        return {"success": False, "error": f"未知工具: {name}（可用工具: {available}）"}

    arg_error = _validate_tool_arguments(name, args)
    if arg_error is not None:
        logger.info(
            "协议注册表拒绝非法参数: tool=%s errors=%s",
            name,
            [item["path"] for item in arg_error["details"]["errors"]],
        )
        return {"success": False, "error": arg_error}

    try:
        return await handler(args)
    except Exception as exc:
        logger.error("协议注册表工具执行异常: tool=%s error=%s", name, exc)
        return {"success": False, "error": f"工具执行失败: {type(exc).__name__}: {exc}"}
