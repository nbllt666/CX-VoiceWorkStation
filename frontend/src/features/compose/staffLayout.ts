/**
 * 谱面几何：谱号选择、行/谱表布局、音高↔纵向坐标、拍位↔横向坐标（纯函数，便于单测）。
 *
 * 与 scoreLayout（数据分组）分工：本模块只负责「画多大、画在哪、点哪里等于哪个拍位/音高」。
 * StaffScore 与 JianpuScore 共用，避免两套视图的坐标口径漂移。
 */
import type { ScoreRow } from './music/scoreLayout'
import { clamp, parsePitch } from './music/pitch'
import { drumPitchToPitchName } from './music/pitch'

export type Clef = 'treble' | 'bass' | 'percussion'

interface ClefRange {
  /** 五线谱最下线的音（MIDI） */
  bottomMidi: number
  /** 五线谱最上线的音（MIDI） */
  topMidi: number
}

const CLEF_RANGES: Record<Clef, ClefRange> = {
  // 高音谱表 E4–F5，中心约 B4
  treble: { bottomMidi: 64, topMidi: 77 },
  // 低音谱表 G2–A3，中心约 C3
  bass: { bottomMidi: 43, topMidi: 57 },
  // 打击乐谱表不按音高，固定留白
  percussion: { bottomMidi: 45, topMidi: 60 },
}

/** VexFlow 五线谱默认高度（5 条线） */
export const STAFF_HEIGHT = 40
/** 每个半音对应的纵向像素（线与线间距 10px 对应 2 个音级；此处按半音近似取 5px） */
export const SEMITONE_PX = 5
/** 行内容的顶部留白 */
export const ROW_TOP_PAD = 4
/** 主旋律谱表上方为和弦标记预留 */
export const MELODY_TOP_PAD = 26
/** 主旋律谱表下方为歌词输入预留 */
export const MELODY_BOTTOM_PAD = 22
/** 伴奏谱表上下留白 */
export const TRACK_TOP_PAD = 8
export const TRACK_BOTTOM_PAD = 8
/** 加线区域的最大留白（防止异常音高把行撑爆） */
export const MAX_LEDGER_PX = 220

/** 谱号宽度 + 拍号占位（无 VexFlow 度量时的确定性回退） */
export const DEFAULT_NOTE_AREA_LEFT = 96

export interface StaffBand {
  clef: Clef
  /** 行内 y 起点（含加线与标注留白） */
  top: number
  /** 该谱表占用的整块高度 */
  height: number
  /** 五线谱 5 条线的绘制 y */
  staveTop: number
  staveHeight: number
  /** 谱表外需要的高/低加线像素，供调试与断言 */
  ledgerAbove: number
  ledgerBelow: number
}

export interface RowLayout {
  height: number
  melody: StaffBand
  tracks: StaffBand[]
}

export interface NoteArea {
  left: number
  width: number
}

export interface StaffTick {
  beat: number
  x: number
}

export interface NoteAnchor extends StaffTick {
  index: number
  /** 音符头中心 y（用于纵向命中） */
  y: number
}

export interface StaffGeometry {
  ticks: StaffTick[]
  /** 各伴奏轨自己的拍位锚点（谱号不同、节奏不同，不能共用主旋律映射） */
  trackTicks: Record<string, StaffTick[]>
  /** 主旋律音符锚点（index 为音符下标） */
  melodyNotes: NoteAnchor[]
  /** 各伴奏轨音符锚点（key 为 track.id，index 为该轨 events 下标） */
  trackNotes: Record<string, NoteAnchor[]>
  area: NoteArea
}

/** 拖动判定：超过该位移才视为「拖动」（横向）；纵向超过该值才视为「改音高」 */
export const DRAG_MOVE_THRESHOLD = 8
export const DRAG_PITCH_THRESHOLD = 12

/**
 * 把待补齐的拍数拆成可用时值（4/3/2/1.5/1/0.75/0.5/0.25 拍，含附点值），
 * 用于在声部里插入幽灵音符，让「音符位置」与「拍位」一致（否则 VexFlow 会把短声部拉伸到整行宽度）。
 */
export function ghostBeatsPlan(beats: number): number[] {
  const presets = [4, 3, 2, 1.5, 1, 0.75, 0.5, 0.25]
  const plan: number[] = []
  let remaining = Math.max(0, beats)
  while (remaining > 1e-6 && plan.length < 64) {
    const fit = presets.find((value) => value <= remaining + 1e-6)
    if (!fit) break
    plan.push(fit)
    remaining -= fit
  }
  return plan
}

export interface TrackEventGroup {
  offset: number
  beats: number
  pitches: string[]
  indices: number[]
}

/**
 * 把同一拍位上的多个事件合成一个和弦（block chords 会在同一 offset 生成根/三/五音）。
 * 逐个当成独立音符会互相错位，合成 StaveNote 的多 key 才能正确显示。
 */
export function groupTrackEvents(
  events: Array<{ pitch: string; beats: number; offset: number }>,
  epsilon = 1e-6,
): TrackEventGroup[] {
  const groups: TrackEventGroup[] = []
  ;[...events]
    .map((event, index) => ({ ...event, index }))
    .sort((a, b) => a.offset - b.offset || a.index - b.index)
    .forEach((event) => {
      const last = groups[groups.length - 1]
      if (last && Math.abs(last.offset - event.offset) <= epsilon) {
        last.pitches.push(event.pitch)
        last.indices.push(event.index)
        last.beats = Math.max(last.beats, event.beats)
        return
      }
      groups.push({
        offset: event.offset,
        beats: event.beats,
        pitches: [event.pitch],
        indices: [event.index],
      })
    })
  return groups
}

/** 从音高序列推断谱号：低音区用低音谱号，避免高音谱号下大量加线 */
export function clefForPitches(program: number, pitches: string[]): Clef {
  if (program === -1) return 'percussion'
  const midis = pitches
    .map((pitch) => parsePitch(pitch)?.midi ?? null)
    .filter((midi): midi is number => typeof midi === 'number')
  if (midis.length === 0) {
    return program >= 32 && program <= 47 ? 'bass' : 'treble'
  }
  const sorted = [...midis].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  return median < 52 ? 'bass' : 'treble'
}

function ledgerPx(midiList: number[], range: ClefRange): { above: number; below: number } {
  if (midiList.length === 0) return { above: 0, below: 0 }
  let above = 0
  let below = 0
  midiList.forEach((midi) => {
    above = Math.max(above, midi - range.topMidi)
    below = Math.max(below, range.bottomMidi - midi)
  })
  return {
    above: clamp(above * SEMITONE_PX, 0, MAX_LEDGER_PX),
    below: clamp(below * SEMITONE_PX, 0, MAX_LEDGER_PX),
  }
}

function bandFor(
  clef: Clef,
  midiList: number[],
  topPad: number,
  bottomPad: number,
  top: number,
): StaffBand {
  const range = CLEF_RANGES[clef]
  const ledger =
    clef === 'percussion'
      ? { above: 6, below: 6 }
      : ledgerPx(midiList, range)
  const height = topPad + ledger.above + STAFF_HEIGHT + ledger.below + bottomPad
  return {
    clef,
    top,
    height,
    staveTop: top + topPad + ledger.above,
    staveHeight: STAFF_HEIGHT,
    ledgerAbove: ledger.above,
    ledgerBelow: ledger.below,
  }
}

function melodyMidis(row: ScoreRow): number[] {
  return row.melody
    .map((note) => parsePitch(note.pitch)?.midi ?? null)
    .filter((midi): midi is number => typeof midi === 'number')
}

function trackMidis(row: ScoreRow, trackIndex: number): number[] {
  const track = row.tracks[trackIndex]
  if (!track) return []
  if (track.isPercussion) return []
  return track.events
    .map((event) => parsePitch(event.pitch)?.midi ?? null)
    .filter((midi): midi is number => typeof midi === 'number')
}

/**
 * 计算一行的高度与各谱表位置。
 * 主旋律与每条伴奏轨都按实际音高选择谱号，并按加线数量扩张行高，
 * 保证 SVG 视口能容纳所有音符（原先固定行高会把低音区裁掉）。
 */
export function computeRowLayout(row: ScoreRow): RowLayout {
  const melodyClef = clefForPitches(0, row.melody.map((note) => note.pitch))
  const melody = bandFor(
    melodyClef,
    melodyMidis(row),
    MELODY_TOP_PAD,
    MELODY_BOTTOM_PAD,
    ROW_TOP_PAD,
  )
  let cursor = ROW_TOP_PAD + melody.height
  const tracks = row.tracks.map((track, index) => {
    const pitches = track.isPercussion
      ? track.events.map((event) => drumPitchToPitchName(event.pitch))
      : track.events.map((event) => event.pitch)
    const clef = clefForPitches(track.program, pitches)
    const band = bandFor(
      clef,
      trackMidis(row, index),
      TRACK_TOP_PAD,
      TRACK_BOTTOM_PAD,
      cursor,
    )
    cursor += band.height
    return band
  })
  return { height: cursor, melody, tracks }
}

/** 音级序号（C0=0, D0=1 …），用于按五线谱线间位置精确换算音高 */
const DIATONIC_LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B']
/** 五线谱最下线的音级序号（C0=0）：高音谱表 E4、低音谱表 G2 */
const CLEF_BOTTOM_DIATONIC: Record<Clef, number> = {
  treble: 4 * 7 + 2,
  bass: 2 * 7 + 4,
  percussion: 4 * 7 + 2,
}

/** 音高 → 行内 y（音符头中心）。按音级（线/间）换算，与 VexFlow 的实际绘制一致。 */
export function yForPitch(pitch: string, band: StaffBand): number | null {
  const parsed = parsePitch(pitch)
  if (!parsed) return null
  const letterIndex = DIATONIC_LETTERS.indexOf(parsed.letter.toUpperCase())
  if (letterIndex < 0) return null
  const diatonic = parsed.octave * 7 + letterIndex
  const bottomLineY = band.staveTop + band.staveHeight
  return bottomLineY - (diatonic - CLEF_BOTTOM_DIATONIC[band.clef]) * (band.staveHeight / 8)
}

/** 行内 y → 音高（点击谱表时的落音）。按线/间位置取自然音，升降号请在检查器补。 */
export function pitchForY(y: number, band: StaffBand): string {
  const bottomLineY = band.staveTop + band.staveHeight
  // 限制在谱表可绘制的加线范围内，避免极端点击生成 C-2 之类的音名
  const clampedY = clamp(
    y,
    band.staveTop - band.ledgerAbove,
    band.staveTop + band.staveHeight + band.ledgerBelow,
  )
  const steps = Math.round((bottomLineY - clampedY) / (band.staveHeight / 8))
  const diatonic = CLEF_BOTTOM_DIATONIC[band.clef] + steps
  const octave = Math.floor(diatonic / 7)
  const letter = DIATONIC_LETTERS[((diatonic % 7) + 7) % 7]
  return `${letter}${octave}`
}

/** 无 VexFlow 度量时的横向区域（与旧实现兼容的回退口径） */
export function defaultNoteArea(staveWidth: number): NoteArea {
  return {
    left: DEFAULT_NOTE_AREA_LEFT,
    width: Math.max(120, staveWidth - DEFAULT_NOTE_AREA_LEFT - 24),
  }
}

/** 拍位 → 行内 x（线性，用于没有排版锚点时的回退） */
export function xForBeat(beat: number, row: ScoreRow, area: NoteArea): number {
  if (row.beats <= 0) return area.left
  const fraction = clamp((beat - row.start) / row.beats, 0, 1)
  return area.left + fraction * area.width
}

/** 行内 x → 拍位（线性回退，按 0.25 拍吸附） */
export function beatForX(x: number, row: ScoreRow, area: NoteArea, step = 0.25): number {
  if (area.width <= 0) return row.start
  const fraction = clamp((x - area.left) / area.width, 0, 1)
  const raw = row.start + fraction * row.beats
  const snapped = Math.round(raw / step) * step
  return clamp(snapped, row.start, row.end)
}

/**
 * 合并多张谱表的 tick 锚点：同一拍优先采用「真实落在该拍」的音符 x（多轨取中位），
 * 让播放指针与和弦标记尽量同时贴合各谱表；没有音符的拍仍由相邻锚点插值。
 */
export function mergeTicksByBeat(ticks: StaffTick[]): StaffTick[] {
  const groups = new Map<number, number[]>()
  ticks.forEach((tick) => {
    const key = Math.round(tick.beat * 1000) / 1000
    const list = groups.get(key)
    if (list) list.push(tick.x)
    else groups.set(key, [tick.x])
  })
  return Array.from(groups.entries())
    .map(([beat, xs]) => {
      const sorted = [...xs].sort((a, b) => a - b)
      const median = sorted[Math.floor(sorted.length / 2)]
      return { beat, x: median }
    })
    .sort((a, b) => a.beat - b.beat)
}

/**
 * 拍位 → x。优先使用 VexFlow 排版后的 tick 锚点做分段线性插值，
 * 超出锚点范围时按首/末段斜率外推（并限制在行内），无锚点时回退线性映射。
 */
export function beatToX(beat: number, geo: StaffGeometry | null, row: ScoreRow): number {
  if (!geo || geo.ticks.length === 0) {
    return xForBeat(beat, row, geo?.area ?? defaultNoteArea(0))
  }
  const ticks = geo.ticks
  if (ticks.length === 1) {
    return xForBeat(beat, row, geo.area)
  }
  const first = ticks[0]
  const last = ticks[ticks.length - 1]
  if (beat <= first.beat) {
    const slope = (ticks[1].x - first.x) / Math.max(1e-6, ticks[1].beat - first.beat)
    return first.x + (beat - first.beat) * slope
  }
  if (beat >= last.beat) {
    const prev = ticks[ticks.length - 2]
    const slope = (last.x - prev.x) / Math.max(1e-6, last.beat - prev.beat)
    return last.x + (beat - last.beat) * slope
  }
  for (let i = 1; i < ticks.length; i += 1) {
    const left = ticks[i - 1]
    const right = ticks[i]
    if (beat <= right.beat) {
      const ratio = (beat - left.beat) / Math.max(1e-6, right.beat - left.beat)
      return left.x + ratio * (right.x - left.x)
    }
  }
  return last.x
}

/** x → 拍位（可指定某条谱表的 tick 锚点）。与 beatToX 同一套插值，保证插入位置与指针一致。 */
export function xToBeatWithTicks(
  x: number,
  ticks: StaffTick[] | null | undefined,
  area: NoteArea,
  row: ScoreRow,
  step = 0.25,
): number {
  if (!ticks || ticks.length < 2) {
    return beatForX(x, row, area, step)
  }
  const first = ticks[0]
  const last = ticks[ticks.length - 1]
  let raw: number
  if (x <= first.x) {
    const slope = (ticks[1].x - first.x) / Math.max(1e-6, ticks[1].beat - first.beat)
    raw = first.beat + (x - first.x) / Math.max(1e-6, slope)
  } else if (x >= last.x) {
    const prev = ticks[ticks.length - 2]
    const slope = (last.x - prev.x) / Math.max(1e-6, last.beat - prev.beat)
    raw = last.beat + (x - last.x) / Math.max(1e-6, slope)
  } else {
    raw = last.beat
    for (let i = 1; i < ticks.length; i += 1) {
      const left = ticks[i - 1]
      const right = ticks[i]
      if (x <= right.x) {
        const ratio = (x - left.x) / Math.max(1e-6, right.x - left.x)
        raw = left.beat + ratio * (right.beat - left.beat)
        break
      }
    }
  }
  const snapped = Math.round(raw / step) * step
  return clamp(snapped, row.start, row.end)
}

export function xToBeat(x: number, geo: StaffGeometry | null, row: ScoreRow, step = 0.25): number {
  return xToBeatWithTicks(x, geo?.ticks, geo?.area ?? defaultNoteArea(0), row, step)
}

/**
 * 点击点附近的音符：`y` 给出时按二维距离判定（同一 x 上有多个音高时不再永远命中第一个）。
 *
 * - `tolerance`：横向容差（默认 16px）
 * - `yTolerance`：纵向容差（默认 12px ≈ 一个音级 + 半个间距），未给 `y` 时跳过纵向判定
 */
export function noteAtPoint(
  notes: NoteAnchor[] | null | undefined,
  x: number,
  y?: number,
  tolerance = 16,
  yTolerance = 12,
): NoteAnchor | null {
  if (!notes || notes.length === 0) return null
  const hasY = typeof y === 'number' && Number.isFinite(y)
  let best: NoteAnchor | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  notes.forEach((note) => {
    const dx = Math.abs(note.x - x)
    if (dx > tolerance) return
    const dy = hasY ? Math.abs(note.y - y) : 0
    if (hasY && dy > yTolerance) return
    const distance = dx + dy
    if (distance < bestDistance) {
      best = note
      bestDistance = distance
    }
  })
  return best
}

/**
 * 选中音符的高亮锚点（05#10：选中口径唯一来源 = `music/selection.ts`）。
 *
 * 轨维度由「取哪一个锚点列表」保证（melodyNotes / trackNotes[trackId]），
 * 这里只按下标过滤；同一 x 的多个音高全部返回，由调用方逐一绘制高亮。
 */
export function anchorsForSelection(
  geometry: StaffGeometry | null,
  selection: { trackId: string; noteIndex: number | null },
): NoteAnchor[] {
  if (!geometry || selection.noteIndex === null) return []
  const list =
    selection.trackId === 'melody'
      ? geometry.melodyNotes
      : geometry.trackNotes[selection.trackId] ?? []
  return list.filter((note) => note.index === selection.noteIndex)
}

/**
 * 键盘导航：在同一轨的音符下标序列里取相邻项（无当前选中时取首/末）。
 *
 * `indexes` 必须升序（调用方按轨道事件顺序生成）；返回 `null` 表示该轨没有音符。
 */
export function adjacentIndex(
  indexes: number[],
  current: number | null,
  dir: 1 | -1,
): number | null {
  if (indexes.length === 0) return null
  if (current === null) return dir > 0 ? indexes[0] : indexes[indexes.length - 1]
  const position = indexes.indexOf(current)
  if (position < 0) return dir > 0 ? indexes[0] : indexes[indexes.length - 1]
  const next = Math.min(indexes.length - 1, Math.max(0, position + dir))
  return indexes[next]
}

/**
 * 纵向命中带：`'melody'` / 伴奏轨下标 / `null`（空白）。
 *
 * 主旋律只在「谱表 ± 加线」范围内命中：上方和弦标记条与向下 22px 留白属纯装饰区，
 * 点击不得插入音符（P2：旧实现把顶部 26px 留白也算作 melody，clamp 后落成该行最高音）。
 * 伴奏轨上下留白仅 8px 且无装饰控件，仍按整块 band 判定。
 */
export function bandAtY(layout: RowLayout, y: number): 'melody' | number | null {
  const melody = layout.melody
  const melodyTop = melody.staveTop - melody.ledgerAbove
  const melodyBottom = melody.staveTop + melody.staveHeight + melody.ledgerBelow
  if (y >= melodyTop && y <= melodyBottom) return 'melody'
  for (let i = 0; i < layout.tracks.length; i += 1) {
    const band = layout.tracks[i]
    if (y >= band.top && y < band.top + band.height) return i
  }
  return null
}
