"""
VoiceWorkStation 音乐模块接口契约存根（歌谱 v2 / 命令总线 / 多轨渲染）。

对应契约：
- 数据契约：score-v2.schema.json（歌谱 v2）、command-protocol.schema.json（命令协议）、music-inventory.schema.json（枚举清单）
- 设计定稿：schemes/merged.md（方案 B 基座：命令式编辑总线 + 服务端歌谱真源）

约束：
- 本存根仅声明签名与异常，零实现逻辑；实现必须严格匹配签名，否则契约测试不通过
- 所有 dict 形状均以对应 JSON Schema 为准（存根注释中引用）
- 既有稳定接口（mixer.mix_wav、song_pipeline.submit/get_task/list_songs）零改动，不在本存根重复声明
"""
from __future__ import annotations

from typing import Any, Optional, TypedDict

# ---------------------------------------------------------------------------
# 形状别名（结构以 JSON Schema 为唯一真相源，此处仅为类型标注便利）
# ---------------------------------------------------------------------------

ScoreV2 = dict[str, Any]          # 形状见 score-v2.schema.json（经 validate_score 规范化）
TrackEvent = dict[str, Any]       # score v2 accompaniment_tracks[].events[] 元素
CommandResult = dict[str, Any]    # 形状见 command-protocol.schema.json definitions.command_result
Inventory = dict[str, Any]        # 形状见 music-inventory.schema.json

# ===========================================================================
# 模块 1：workstation.music.score（演进：v1 → v2，BREAKING 见迁移函数）
# ===========================================================================

SCORE_SCHEMA_V2: dict[str, Any]
"""歌谱 v2 JSON Schema 常量（内容 = score-v2.schema.json）。"""

SCORE_SCHEMA: dict[str, Any]
"""向后兼容别名 = SCORE_SCHEMA_V2（v1 常量不再单独保留；v1 输入由迁移函数处理）。"""

def validate_score(data: dict) -> tuple[bool, list[str], Optional[ScoreV2]]:
    """
    校验歌谱并规范化（v1 输入自动迁移 → v2，填充默认值）。

    流程：migrate_v1_to_v2（幂等，v2 输入原样通过）→ JSON Schema 结构校验
    → 追加校验（pitch_to_midi 逐音符音高合法性、accompaniment_tracks 轨 id
    草稿内唯一性、打击乐轨 events.pitch 鼓键名合法性）。

    Args:
        data: 待校验歌谱 dict（v1 或 v2）

    Returns:
        (是否合法, 逐条可读错误列表（含字段定位）, 规范化后的 v2 歌谱；不合法时为 None)

    Raises:
        无（所有校验失败经返回值表达；与 v1 行为一致）
    """
    ...

def migrate_v1_to_v2(data: dict) -> dict:
    """
    v1 → v2 迁移（幂等纯函数，深拷贝，不污染入参）。

    触发条件：含 accompaniment_style 且不含 accompaniment_tracks。
    规则见 score-v2.schema.json x-migration；v2 输入原样深拷贝返回。

    Raises:
        无（纯字段变换，不校验结构合法性——校验由 validate_score 负责）
    """
    ...

def pitch_to_midi(pitch: str) -> int:
    """
    科学音高记谱转 MIDI 音号（C4=60，现状行为不变）。

    Raises:
        ValueError: 音高格式非法时
    """
    ...

def total_beats(score: ScoreV2) -> float:
    """计算旋律轨总节拍数（现状行为不变）。"""
    ...

# ===========================================================================
# 模块 2：workstation.music.inventory（新增：枚举清单一元真源）
# ===========================================================================

def get_inventory() -> Inventory:
    """
    返回音乐枚举清单（GM 16 组 128 音色 / 节奏型枚举 / 鼓键映射）。

    形状经 music-inventory.schema.json 校验（实现须附带实例校验测试）。
    调用方：music_list_instruments 工具、arranger、validate_score 鼓键名校验、
    前端 GM 选择器（经 REST 转发）。

    Raises:
        无（常量为模块内静态数据，加载即合法）
    """
    ...

def get_style(style_id: str) -> Optional[dict[str, Any]]:
    """按 id 查节奏型定义（含 applies_to）；未命中返回 None。"""
    ...

def resolve_drum_key(key: str) -> int:
    """
    GM 鼓键名 → MIDI 音号（如 "kick"→36）。

    Raises:
        ValueError: 鼓键名未定义时（附可用键名清单）
    """
    ...

# ===========================================================================
# 模块 3：workstation.music.arranger（新增：auto 轨编排生成器，纯函数）
# ===========================================================================

def resolve_style(style: str, program: int) -> str:
    """
    空 style 回退默认：program=-1 → "rock_4beat"；其余 → "block_chords"。
    非空 style 原样返回（合法性由 arrange_events 校验）。

    Raises:
        无
    """
    ...

def arrange_events(
    chords: list[dict[str, Any]],
    style: str,
    program: int,
    time_signature: str = "4/4",
) -> list[TrackEvent]:
    """
    按和弦骨架 + 节奏型生成轨事件（确定性纯函数：同输入同输出，幂等）。

    Args:
        chords: 和弦骨架 [{chord, beats}]（空列表 → 返回空事件列表，不报错）
        style: 节奏型 id（空串先经 resolve_style 回退）
        program: 轨 program（-1=打击乐轨，仅可使用 applies_to=percussion 的节奏型；
                 其余仅可使用 applies_to=melodic 的节奏型）
        time_signature: 拍号（影响节奏型的小节对齐）

    Returns:
        events 列表（按 offset 升序，形状见 score v2 events 元素；
        打击乐轨 pitch 为 GM 鼓键名字符串）

    Raises:
        ValueError: style 不在节奏型枚举内，或与轨类型不匹配（applies_to 冲突）
                    ——错误消息附可用枚举清单（对应错误码 STYLE_UNKNOWN）
    """
    ...

# ===========================================================================
# 模块 4：workstation.music.draft_registry（新增：命令执行器 + 草稿真源）
# ===========================================================================

class DraftState(TypedDict):
    """内存注册表条目（undo/redo 栈不落盘，服务重启后清空）。"""
    draft_id: str
    score: ScoreV2
    version: int            # 单调递增，每次成功执行编辑命令 +1
    undo_stack: list[Any]   # 逆操作 before 片段，上限见配置 undo_stack_limit（默认 100）
    redo_stack: list[Any]
    updated_at: str         # ISO 8601

def create_draft(score: Optional[dict] = None) -> CommandResult:
    """
    创建草稿（score 缺省建空白草稿；v1 输入自动迁移）。成功时 result 无附加字段，
    snapshot 为初始歌谱，version=0。

    Raises:
        无（失败走 CommandResult success=false + SCORE_VALIDATION_FAILED）
    """
    ...

def execute_command(draft_id: str, command: str, args: dict) -> CommandResult:
    """
    命令执行器唯一入口（REST /drafts/{id}/commands 与 CXFC music_edit_score 共用）。

    原子性：args 校验（按 command 分发 args_<command> schema）→ 应用 → 整谱
    validate_score → 入 undo 栈 → version+1 → 原子落盘；任一步失败整体回滚，
    草稿状态不变，返回 success=false + 对应错误码（x-error-codes 枚举）。

    串行性：服务端单进程内按草稿串行执行（单时钟，无并发漂移）。

    Raises:
        无（一切失败含内部异常统一转 CommandResult success=false；
        DRAFT_NOT_FOUND / COMMAND_UNKNOWN / COMMAND_ARGS_INVALID 等经错误码表达）
    """
    ...

def get_draft(draft_id: str) -> CommandResult:
    """返回当前快照 + version（不增 version）。不存在返回 DRAFT_NOT_FOUND。"""
    ...

def list_drafts() -> list[dict[str, Any]]:
    """
    草稿摘要列表（按 updated_at 倒序）：{draft_id, title, version, updated_at}。

    Raises:
        无
    """
    ...

def delete_draft(draft_id: str) -> bool:
    """删除草稿（内存注册表 + 落盘文件）；不存在返回 False（幂等，不报错）。"""
    ...

def submit_draft(draft_id: str, **params: Any) -> CommandResult:
    """
    物化草稿（auto 空 events 轨经 arranger 生成）→ 校验 → 提交既有合成流水线，
    返回 result={task_id, song_id, status}。草稿保留可继续编辑。

    Raises:
        无（失败走 SUBMIT_FAILED / SCORE_VALIDATION_FAILED 错误码）
    """
    ...

def sweep_expired_drafts(ttl_days: int) -> int:
    """
    启动时清扫空闲超 TTL 的草稿（默认 7 天，见配置契约 draft_ttl_days）。
    返回清扫数量。

    Raises:
        无
    """
    ...

# ===========================================================================
# 模块 5：workstation.music.accompaniment（改造：单轨 → SMF format 1 多轨）
# ===========================================================================

def score_to_midi_bytes(score: ScoreV2) -> bytes:
    """
    歌谱 v2 → SMF format 1 多轨 MIDI 字节流。

    结构：轨 0=速度/拍号元轨；其后每乐器轨一个 MTrk、独立通道（轨序 0..n
    映射通道 0..n，跳过 9），轨首写 program change + CC7(volume 直写) +
    CC10(pan 直写)；program=-1 打击乐轨全部事件写通道 9、不写 program change，
    鼓键名经 inventory.resolve_drum_key 映射。auto 空 events 轨先经
    arranger.arrange_events 物化（与 arrange_track 命令同一实现，保证预览=渲染）。

    Raises:
        ValueError: 歌谱未通过 validate_score（调用方须先校验；本函数不重复全量校验，
                    仅对渲染必需项做防御性断言）
    """
    ...

def render_accompaniment(score: ScoreV2, out_wav_path: str) -> str:
    """
    多轨 MIDI → 单次 fluidsynth 渲染 WAV（命令行不变：选项在位置参数前，
    -ni -F out.wav -r 44100 soundfont file.mid）。

    Returns:
        输出 WAV 路径

    Raises:
        RuntimeError: fluidsynth 不可用 / 声库缺失 / 渲染失败（现状行为延续）
    """
    ...
