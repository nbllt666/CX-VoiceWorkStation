"""
乐理基础常量与唯一和弦/拍号解析器（模块1_乐理基础 · 纯函数）

存在理由（审查报告 docs/review-20261128/02_music_core.md P1 #11 / #14）：
修复前和弦解析存在两套实现——`arranger._parse_chord` 只认 `""/m/7/maj7/dim/aug`
六个后缀，`accompaniment._quality_intervals` 另认 sus/min/数字扩展/转位，导致
`Am7`、`C/E` 这类完全合法的和弦能存进歌谱，却在 `arrange_track` 上抛错（并被命令层
误映射为 STYLE_UNKNOWN，错误码指向"节奏型"）。本模块是**唯一实现**，`arranger` 与
`accompaniment` 均从此导入；音名表与半音换算亦在此收敛，消除三份重复的音名工具函数。

支持的语法：
- 根音：A–G（大小写不敏感）+ 可选单个升降号 `#`/`b`
- 性质：`""`/`maj`（大三）、`m`/`min`（小三）、`dim`/`o`（减三）、`aug`/`+`（增三）、
  `sus2`、`sus4`/`sus`
- 扩展：`5`（冗余纯五度）、`6`、`7`、`9`、`11`、`13`、`add<2|4|6|9|11|13>`
- 变化音：`b5`/`#5`（替换五音）、`b7`/`#7`、`b9`/`#9`、`#11`、`b13`
- 转位：斜杠低音，如 `C/E`、`Am7/G`（仅解析记录 `Chord.bass`，不改写发声音高）

依赖：仅标准库。**不得**从 `workstation.music` 内其他模块导入，否则与 `score.py`
形成循环导入（score → chord 单向）。
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

# ---------------------------------------------------------------------------
# 音名 / 半音基础表（唯一真相源：score.pitch_to_midi、arranger、chord 共用）
# ---------------------------------------------------------------------------

# 音名 → 半音偏移（以 C 为 0）
PITCH_CLASSES: dict[str, int] = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}

# 半音偏移（0-11）→ 音名（升号记谱，默认拼写）
SHARP_NAMES: list[str] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

# 半音偏移（0-11）→ 音名（降号记谱，根音带 b 时优先使用）
FLAT_NAMES: list[str] = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]

# 科学音高记谱音名部分：音名 + 可选升降号 + 八度（八度可为负）
_NOTE_RE = re.compile(r"^([A-Ga-g])([#b]?)(.*)$")


def midi_number(semitone: int, octave: int) -> int:
    """
    半音偏移（0-11）+ 八度 → MIDI 音号（约定 C4=60）。

    与 `score.pitch_to_midi` 共用同一换算，避免两处各写一遍 `(octave+1)*12 + semitone`。

    Args:
        semitone: 半音偏移（可越界，调用方负责归一化后使用）
        octave: 科学音高八度

    Returns:
        MIDI 音号（本函数不做 0–127 范围约束）
    """
    return (octave + 1) * 12 + semitone


def semitone_to_pitch_name(semitone: int, octave: int, *, prefer_flats: bool = False) -> str:
    """
    半音偏移 + 八度 → 科学音高记谱（如 (0, 2) → "C2"；(10, 2) → "A#2"/"Bb2"）。

    Args:
        semitone: 半音偏移（任意整数，内部按 12 取模）
        octave: 八度
        prefer_flats: True 时用降号拼写（根音带 b 的和弦保持一致记谱）

    Returns:
        科学音高记谱字符串
    """
    names = FLAT_NAMES if prefer_flats else SHARP_NAMES
    return f"{names[semitone % 12]}{octave}"


# ---------------------------------------------------------------------------
# 和弦解析
# ---------------------------------------------------------------------------


class ChordParseError(ValueError):
    """
    和弦标记无法解析（继承 ValueError，保持 voicews_music.pyi 的异常约定）。

    与节奏型错误区分：`code` 固定为 "CHORD_UNSUPPORTED"，并携带原始 `chord` 字符串，
    调用方可据此区分"和弦无法解析"与"节奏型不合法"（STYLE_UNKNOWN）。
    """

    code = "CHORD_UNSUPPORTED"

    def __init__(self, message: str, chord: str = "") -> None:
        super().__init__(message)
        self.chord = chord


@dataclass(frozen=True)
class Chord:
    """解析后的和弦：根音半音、三和弦三音、全部和弦音、转位低音"""

    symbol: str
    root: int  # 根音半音偏移 0-11
    triad: tuple[int, int, int]  # 根音 + 三音（或 sus 音）+ 五音，相对根音
    intervals: tuple[int, ...]  # 全部和弦音（含七/九/十一/十三音），升序
    bass: Optional[int] = None  # 转位低音半音 0-11；None 表示无转位
    prefer_flats: bool = False  # 根音带 b 时为 True，供记谱拼写使用


# 性质 → 三和弦三音（相对根音的半音偏移）
_QUALITY_TRIADS: dict[str, tuple[int, int, int]] = {
    "": (0, 4, 7),
    "maj": (0, 4, 7),
    "m": (0, 3, 7),
    "min": (0, 3, 7),
    "dim": (0, 3, 6),
    "o": (0, 3, 6),
    "aug": (0, 4, 8),
    "+": (0, 4, 8),
    "sus2": (0, 2, 7),
    "sus4": (0, 5, 7),
    "sus": (0, 5, 7),
}

# 性质前缀识别顺序：长前缀优先（"maj" 先于 "m"、"sus2" 先于 "sus"）
_QUALITY_PREFIXES: tuple[str, ...] = (
    "sus2", "sus4", "maj", "min", "dim", "aug", "sus", "m", "o", "+",
)

# 度数 → 半音（以根音为 0；7 度按和弦性质单独判定）
_DEGREE_SEMITONES: dict[int, int] = {2: 2, 3: 4, 4: 5, 5: 7, 6: 9, 7: 10, 9: 14, 11: 17, 13: 21}

# 变化音基准（b/# 之前的基础度数半音）
_ALTER_BASE: dict[int, int] = {5: 7, 7: 11, 9: 14, 11: 17, 13: 21}


def _unsupported(symbol: str, suffix: str) -> ChordParseError:
    """构造"性质后缀不支持"错误（消息含原始和弦标记，便于前端定位）"""
    return ChordParseError(
        f"无法识别的和弦性质: {symbol!r}（后缀 {suffix!r} 不支持；"
        "可用性质: 大三(空/maj)、小三(m/min)、dim/o、aug/+、sus2、sus4、"
        "数字扩展(5/6/7/9/11/13)、add*、b5/#5/b9/#9/#11/b13、斜杠转位如 C/E）",
        chord=symbol,
    )


def _take_degree(text: str) -> tuple[int, str]:
    """取前导阿拉伯数字（度数），返回 (度数, 剩余文本)；无数字时抛错由调用方处理"""
    idx = 0
    while idx < len(text) and text[idx].isdigit():
        idx += 1
    return int(text[:idx]), text[idx:]


def _parse_quality(suffix: str, symbol: str) -> tuple[tuple[int, int, int], tuple[int, ...]]:
    """
    解析性质后缀 → (三和弦三音, 全部和弦音)。

    Args:
        suffix: 根音之后的后缀文本（如 "m7b5"、""、"sus4"）
        symbol: 原始和弦标记（仅用于错误消息）

    Returns:
        (三和弦三音元组, 升序和弦音元组)

    Raises:
        ChordParseError: 后缀含无法识别的记号时
    """
    text = suffix.lower()
    quality = ""
    for candidate in _QUALITY_PREFIXES:
        if text.startswith(candidate):
            quality = candidate
            text = text[len(candidate):]
            break

    triad = list(_QUALITY_TRIADS[quality])
    seventh: Optional[int] = None
    extensions: list[int] = []

    while text:
        char = text[0]
        if char == "a" and text.startswith("add"):
            # add9/add11/add13/add6/... 只加音、不隐含七音
            degree, text = _take_degree(text[3:])
            if degree not in _DEGREE_SEMITONES:
                raise _unsupported(symbol, suffix)
            extensions.append(_DEGREE_SEMITONES[degree])
            continue
        if char.isdigit():
            degree, text = _take_degree(text)
            if degree == 5:
                # 纯五度标记冗余（三和弦已含五音）
                continue
            if degree == 7:
                if seventh is None:
                    if quality in ("dim", "o"):
                        seventh = 9  # dim7 减七度
                    elif quality == "maj":
                        seventh = 11  # maj7 大七度
                    else:
                        seventh = 10  # 属七/小七
                continue
            if degree == 6:
                extensions.append(9)
                continue
            if degree in (9, 11, 13):
                if seventh is None:
                    seventh = 11 if quality == "maj" else 10
                extensions.append(_DEGREE_SEMITONES[degree])
                continue
            if degree in (2, 4):
                extensions.append(_DEGREE_SEMITONES[degree])
                continue
            raise _unsupported(symbol, suffix)
        if char in ("b", "#"):
            accidental = -1 if char == "b" else 1
            degree, text = _take_degree(text[1:])
            if degree not in _ALTER_BASE:
                raise _unsupported(symbol, suffix)
            value = _ALTER_BASE[degree] + accidental
            if degree == 5:
                triad[2] = value  # b5/#5 替换五音
            elif degree == 7:
                seventh = value
            else:
                extensions.append(value)
            continue
        raise _unsupported(symbol, suffix)

    tones = {0, triad[1], triad[2]}
    if seventh is not None:
        tones.add(seventh)
    tones.update(extensions)
    return (triad[0], triad[1], triad[2]), tuple(sorted(tones))


def parse_chord(symbol: str) -> Chord:
    """
    解析和弦标记 → Chord（根音半音、三和弦、全部和弦音、转位低音）。

    支持写法：C、Am、G7、Fmaj7、Bdim、Caug、Dsus4、Am7、C9、Bm7b5、C/E、Am7/G。

    Args:
        symbol: 和弦标记字符串

    Returns:
        Chord 实例

    Raises:
        ChordParseError: 标记非法或性质后缀不支持时（ValueError 子类）
    """
    if not isinstance(symbol, str) or not symbol.strip():
        raise ChordParseError(f"非法和弦标记: {symbol!r}（必须是非空字符串）", chord=str(symbol))
    text = symbol.strip()
    body, _, bass_text = text.partition("/")
    match = _NOTE_RE.match(body.strip())
    if not match:
        raise ChordParseError(
            f"非法和弦标记: {symbol!r}（根音必须是 C/D/E/F/G/A/B 之一，可带 #/b，"
            "如 C、Am、F#m、Bbmaj7）",
            chord=text,
        )
    letter, accidental, suffix = match.groups()
    root = PITCH_CLASSES[letter.upper()]
    if accidental == "#":
        root += 1
    elif accidental == "b":
        root -= 1
    triad, intervals = _parse_quality(suffix, text)

    bass: Optional[int] = None
    if bass_text:
        bass_match = _NOTE_RE.match(bass_text.strip())
        if not bass_match or bass_match.group(3):
            raise ChordParseError(
                f"非法和弦标记: {symbol!r}（转位低音必须形如 /E 或 /Bb）", chord=text
            )
        bass_letter, bass_accidental, _ = bass_match.groups()
        bass = PITCH_CLASSES[bass_letter.upper()]
        if bass_accidental == "#":
            bass += 1
        elif bass_accidental == "b":
            bass -= 1

    return Chord(
        symbol=text,
        root=root % 12,
        triad=triad,
        intervals=intervals,
        bass=None if bass is None else bass % 12,
        prefer_flats=(accidental == "b"),
    )


def chord_pitches(
    symbol: str, octave: int = 2, *, prefer_flats: Optional[bool] = None
) -> list[str]:
    """
    和弦标记 → 科学音高记谱列表（根音落在指定八度，和弦音按半音累加自然跨八度）。

    转位低音（`Chord.bass`）不改变发声音高——仅记录解析结果，避免擅自重排声部。

    Args:
        symbol: 和弦标记（如 "Am7"）
        octave: 根音八度（默认 2 区，C2=36）
        prefer_flats: 记谱拼写；None 时沿用根音升降号（根音带 b → 降号记谱）

    Returns:
        音高列表（与 `Chord.intervals` 顺序一致，即升序）

    Raises:
        ChordParseError: 和弦无法解析时
    """
    parsed = parse_chord(symbol)
    flats = parsed.prefer_flats if prefer_flats is None else prefer_flats
    pitches: list[str] = []
    for interval in parsed.intervals:
        total = parsed.root + interval
        pitches.append(semitone_to_pitch_name(total % 12, octave + total // 12, prefer_flats=flats))
    return pitches


def chord_to_midi_notes(symbol: str, octave: int = 3) -> list[int]:
    """
    和弦标记 → MIDI 音号列表（三和弦视图：根音 + 三音 + 五音，转位取斜线前）。

    与 `chord_pitches` 的区别：只取三和弦骨架、不展开七/九/十一/十三扩展音，
    保持历史调用面（原 `accompaniment.chord_to_midi_notes`）的返回形状（3 个音）。

    Args:
        symbol: 和弦标记（如 "C"、"Am"、"G7"、"C/E"）
        octave: 根音八度（默认 3 区，C3=48）

    Returns:
        3 个 MIDI 音号（升序）

    Raises:
        ChordParseError: 和弦无法解析时
    """
    parsed = parse_chord(symbol)
    base = midi_number(parsed.root, octave)
    return [base + interval for interval in parsed.triad]


# ---------------------------------------------------------------------------
# 拍号解析（唯一实现：score.validate_score / arranger / accompaniment 共用）
# ---------------------------------------------------------------------------

# 允许的拍号分母（2 的幂；其它值无法正确编码进 SMF 的 FF 58 dd 字段）
TIME_SIGNATURE_DENOMINATORS: tuple[int, ...] = (1, 2, 4, 8, 16, 32)

# 允许的拍号分子上界
MAX_TIME_SIGNATURE_NUMERATOR = 32


def parse_time_signature(time_signature: str) -> tuple[int, int]:
    """
    解析拍号字符串 → (分子, 分母)，并校验取值范围。

    约束：分子 1–32；分母 ∈ {1,2,4,8,16,32}（2 的幂）。
    修复前 `4/0`、`13/3` 均可通过校验，且 `dd` 字段用整数 log2 向下取整导致静默写错。

    Args:
        time_signature: 拍号字符串（如 "4/4"、"3/4"、"6/8"）

    Returns:
        (分子, 分母)

    Raises:
        ValueError: 格式非法、分子越界或分母非 2 的幂时（消息含原始值）
    """
    if not isinstance(time_signature, str):
        raise ValueError(f"非法拍号: {time_signature!r}（必须是形如 4/4 的字符串）")
    parts = time_signature.strip().split("/")
    if len(parts) != 2 or not parts[0].isdigit() or not parts[1].isdigit():
        raise ValueError(f"非法拍号: {time_signature!r}（期望形如 4/4、3/4、6/8）")
    numerator, denominator = int(parts[0]), int(parts[1])
    if not 1 <= numerator <= MAX_TIME_SIGNATURE_NUMERATOR:
        raise ValueError(
            f"非法拍号分子: {numerator}（必须在 1–{MAX_TIME_SIGNATURE_NUMERATOR} 之间）"
        )
    if denominator not in TIME_SIGNATURE_DENOMINATORS:
        raise ValueError(
            f"非法拍号分母: {denominator}（必须是 1/2/4/8/16/32 之一，即 2 的幂）"
        )
    return numerator, denominator


def beats_per_measure(time_signature: Optional[str] = None) -> float:
    """
    每小节拍数（四分音符=1 拍），按「分子 × (4/分母)」换算。

    修复前只取分子，`6/8` 被当成 6 个四分音符（实际 3 个），鼓型小节内位置整体错位 2 倍。

    Args:
        time_signature: 拍号字符串；None/空串按 "4/4" 回退（防御性，正常路径已校验）

    Returns:
        每小节四分音符拍数（可为小数，如 3/8 → 1.5）

    Raises:
        ValueError: 拍号非法时
    """
    if time_signature is None or time_signature == "":
        return 4.0
    numerator, denominator = parse_time_signature(time_signature)
    return numerator * 4.0 / denominator


def time_signature_meta_bytes(time_signature: Optional[str] = None) -> bytes:
    """
    拍号 → SMF FF 58 meta 事件数据字节（`nn dd cc bb`）。

    - nn = 每小节拍数（分子）
    - dd = 分母的以 2 为底的对数（4 → 2，8 → 3）
    - cc = 每个节拍（metronome click）的 MIDI clock 数 = 96 / 分母
      （4/4 → 24，8/8 → 12；复合拍号如 6/8 的「附点四分音符为一拍」惯例值 36 未建模）
    - bb = 每四分音符的 32 分音符数（固定 8）

    Args:
        time_signature: 拍号字符串；None/空串按 "4/4" 回退

    Returns:
        4 字节 meta 数据

    Raises:
        ValueError: 拍号非法时（不再静默取整或写出 dd=0）
    """
    if time_signature is None or time_signature == "":
        time_signature = "4/4"
    numerator, denominator = parse_time_signature(time_signature)
    dd = denominator.bit_length() - 1
    cc = max(1, 96 // denominator)
    return bytes([numerator & 0xFF, dd, cc, 8])
