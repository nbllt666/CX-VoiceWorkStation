/**
 * 谱面行布局与点击命中测试（纯函数，便于单测）。
 *
 * 渲染策略：主旋律置顶 + 伴奏轨纵向堆叠；按 beatsPerRow 分段（行级渲染），
 * 每行内部横向滚动 + 缩放。行内坐标与拍位的换算是 UI 与单测共享的唯一口径。
 */
import type { AccompanimentTrack, Score, ScoreChord, ScoreNote } from '@/api/types'
import { clamp, midiToPitch } from './pitch'
import { DRUM_KEYS, findDrumKey } from './inventory'

export const DEFAULT_BEATS_PER_ROW = 16

/**
 * 拍号 → 每小节拍数（内部拍单位 = 四分音符）。
 *
 * 6/8 = 3 拍、3/4 = 3 拍、2/2 = 4 拍；非法/缺失按 4/4 回退。
 * 下限 0.25 允许 `1/8`（0.5 拍）、`3/16`（0.75 拍）等合法极小拍号原样生效；
 * 上限 16 防止异常拍号把行宽撑爆。
 */
export function beatsPerMeasure(timeSignature?: string | null): number {
  const [numerator, denominator] = String(timeSignature ?? '').split('/')
  const n = Number(numerator)
  const d = Number(denominator)
  if (!Number.isFinite(n) || !Number.isFinite(d) || n <= 0 || d <= 0) return 4
  return clamp((n * 4) / d, 0.25, 16)
}

/**
 * 五线谱每行拍数：接近 `target` 但必须是**整数个小节**（行尾落回小节线）。
 *
 * 4/4 → 16（既有基线不变）、3/4 → 15、6/8 → 15、2/4 → 16、12/8 → 18。
 * 显式传入 `beatsPerRow` 的调用方优先，不受本函数影响。
 */
export function staffBeatsPerRow(
  timeSignature?: string | null,
  target: number = DEFAULT_BEATS_PER_ROW,
): number {
  const measure = beatsPerMeasure(timeSignature)
  const measures = Math.max(1, Math.round(target / measure))
  return measure * measures
}

/**
 * 复拍子的组边界（小节内相对拍位，四分音符拍为单位）：分母 8 且分子为 3 的倍数且 > 3 时
 * 每 3 个八分音符一组（= 1.5 拍）：6/8 → [1.5]、9/8 → [1.5, 3]、12/8 → [1.5, 3, 4.5]。
 * 简单拍号返回空数组（不画分组线）。
 */
export function compoundGroupOffsets(timeSignature?: string | null): number[] {
  const [numerator, denominator] = String(timeSignature ?? '').split('/')
  const n = Number(numerator)
  const d = Number(denominator)
  if (!Number.isFinite(n) || !Number.isFinite(d)) return []
  if (d !== 8 || n <= 3 || n % 3 !== 0) return []
  const total = (n * 4) / d
  const group = (3 * 4) / d
  const offsets: number[] = []
  for (let beat = group; beat < total - 1e-9; beat += group) offsets.push(beat)
  return offsets
}

export interface PositionedMelodyNote {
  index: number
  pitch: string
  /** 该行内实际占用的拍数（跨行长音符按行切分后为片段长度） */
  beats: number
  lyric: string
  start: number
  /** 本片段是跨行长音符的续段（音符头承接上一行的延音线） */
  continuesFromPrev: boolean
  /** 本片段末尾有延音线，音符延续到下一行 */
  continuesNext: boolean
}

export interface PositionedChord {
  index: number
  chord: string
  beats: number
  start: number
}

export interface PositionedTrackEvent {
  index: number
  pitch: string
  /** 该行内实际占用的拍数（跨行事件按行切分后为片段长度） */
  beats: number
  offset: number
  velocity?: number
  /** 跨行事件的续段（承接上一行） */
  continuesFromPrev?: boolean
  /** 跨行事件在本行末尾继续到下一行 */
  continuesNext?: boolean
}

export interface RowTrack {
  id: string
  name: string
  program: number
  mode: 'auto' | 'manual'
  style?: string
  volume?: number
  pan?: number
  isPercussion: boolean
  events: PositionedTrackEvent[]
}

export interface ScoreRow {
  index: number
  start: number
  end: number
  beats: number
  melody: PositionedMelodyNote[]
  chords: PositionedChord[]
  tracks: RowTrack[]
}

export interface MelodyNoteStarts {
  index: number
  start: number
  beats: number
  pitch: string
  lyric: string
}

export function melodyStarts(melody: ScoreNote[]): MelodyNoteStarts[] {
  let cursor = 0
  return melody.map((note, index) => {
    const item: MelodyNoteStarts = {
      index,
      start: cursor,
      beats: note.beats,
      pitch: note.pitch,
      lyric: note.lyric ?? '',
    }
    cursor += note.beats
    return item
  })
}

export function melodyTotalBeats(melody: ScoreNote[]): number {
  return melody.reduce((sum, note) => sum + Math.max(0, note.beats), 0)
}

export function scoreTotalBeats(score: Score | null | undefined): number {
  if (!score) return 0
  const melody = melodyTotalBeats(score.melody ?? [])
  const chords = (score.chords ?? []).reduce((sum, chord) => sum + Math.max(0, chord.beats), 0)
  const trackEnd = (score.accompaniment_tracks ?? []).reduce((max, track) => {
    const end = (track.events ?? []).reduce(
      (trackMax, event) => Math.max(trackMax, event.offset + Math.max(0, event.beats)),
      0,
    )
    return Math.max(max, end)
  }, 0)
  return Math.max(melody, chords, trackEnd)
}

/**
 * 按「与行区间有交集」把主旋律音符切成行内片段（跨行长音符会被切到多行）。
 *
 * 旧实现只按 `note.start` 归行：从第 15 拍起、时长 4 拍的音符会被画到谱表右侧之外，
 * 下一行也不会出现它。切分后：
 * - 首片段保留歌词与和弦标记，末片段结束处标 `continuesNext`；
 * - 续段 `start` 取行首、歌词为空，标 `continuesFromPrev`；
 * - `index` 始终是原始音符下标（选中/删除/移动仍指向同一音符）。
 */
function positionMelody(melody: ScoreNote[], rowStart: number, rowEnd: number): PositionedMelodyNote[] {
  const segments: PositionedMelodyNote[] = []
  melodyStarts(melody).forEach((note) => {
    const noteEnd = note.start + Math.max(0, note.beats)
    if (noteEnd <= rowStart + 1e-9 || note.start >= rowEnd - 1e-9) return
    const segmentStart = Math.max(note.start, rowStart)
    const segmentEnd = Math.min(noteEnd, rowEnd)
    const segmentBeats = segmentEnd - segmentStart
    if (segmentBeats <= 1e-9) return
    const isContinuation = note.start < rowStart - 1e-9
    segments.push({
      index: note.index,
      pitch: note.pitch,
      beats: segmentBeats,
      lyric: isContinuation ? '' : note.lyric,
      start: segmentStart,
      continuesFromPrev: isContinuation,
      continuesNext: noteEnd > rowEnd + 1e-9,
    })
  })
  return segments
}

function positionChords(chords: ScoreChord[], rowStart: number, rowEnd: number): PositionedChord[] {
  return chordsWithStarts(chords).filter(
    (item) => item.start >= rowStart - 1e-9 && item.start < rowEnd - 1e-9,
  )
}

function chordsWithStarts(chords: ScoreChord[]): PositionedChord[] {
  let cursor = 0
  return chords.map((chord, index) => {
    const start = cursor
    cursor += Math.max(0, chord.beats)
    return { index, chord: chord.chord, beats: chord.beats, start }
  })
}

function positionTrack(
  track: AccompanimentTrack,
  rowStart: number,
  rowEnd: number,
): RowTrack {
  const events: PositionedTrackEvent[] = []
  ;(track.events ?? []).forEach((event, index) => {
    // 与主旋律同口径：按「与行区间有交集」切段，跨行事件不会画出谱表、
    // 下一行也不会缺失（GN-004 批次 6 F2）
    const eventEnd = event.offset + Math.max(0, event.beats)
    if (eventEnd <= rowStart + 1e-9 || event.offset >= rowEnd - 1e-9) return
    const segmentStart = Math.max(event.offset, rowStart)
    const segmentEnd = Math.min(eventEnd, rowEnd)
    const beats = segmentEnd - segmentStart
    if (beats <= 1e-9) return
    events.push({
      index,
      pitch: event.pitch,
      beats,
      offset: segmentStart,
      velocity: event.velocity,
      continuesFromPrev: event.offset < rowStart - 1e-9,
      continuesNext: eventEnd > rowEnd + 1e-9,
    })
  })
  return {
    id: track.id,
    name: track.name,
    program: track.program,
    mode: track.mode,
    style: track.style,
    volume: track.volume,
    pan: track.pan,
    isPercussion: track.program === -1,
    events,
  }
}

export function buildScoreRows(
  score: Score | null | undefined,
  beatsPerRow: number = DEFAULT_BEATS_PER_ROW,
): ScoreRow[] {
  if (!score) return []
  // 显式 beatsPerRow 必须原样生效：6/8（3 拍）、2/4（2 拍）等按小节分行不能用 4 拍下限兜底
  const width =
    Number.isFinite(beatsPerRow) && beatsPerRow > 0 ? beatsPerRow : DEFAULT_BEATS_PER_ROW
  const total = Math.max(width, scoreTotalBeats(score))
  const rowCount = Math.max(1, Math.ceil(total / width))
  const rows: ScoreRow[] = []
  for (let index = 0; index < rowCount; index += 1) {
    const start = index * width
    const end = Math.min(total, start + width)
    rows.push({
      index,
      start,
      end,
      beats: Math.max(1e-6, end - start),
      melody: positionMelody(score.melody ?? [], start, end),
      chords: positionChords(score.chords ?? [], start, end),
      tracks: (score.accompaniment_tracks ?? []).map((track) => positionTrack(track, start, end)),
    })
  }
  return rows
}

/**
 * 点击 x → 拍位（按 0.25 拍吸附；返回值限制在行范围内）
 *
 * @deprecated 生产代码请用 `features/compose/staffLayout.ts` 的 `beatToX` / `xToBeatWithTicks`
 * （按 VexFlow 实际排版锚点换算）。本函数是线性拍位近似，仅供 scoreLayout 自身的测试与
 * 历史调用面保留（GN-004 F5）。
 */
export function beatAtX(
  x: number,
  left: number,
  width: number,
  row: ScoreRow,
  step = 0.25,
): number {
  if (width <= 0) return row.start
  const fraction = clamp((x - left) / width, 0, 1)
  const raw = row.start + fraction * row.beats
  const snapped = Math.round(raw / step) * step
  return clamp(snapped, row.start, row.end)
}

/**
 * 拍位 → 行内 x（用于播放指针 / 命中目标定位）
 *
 * @deprecated 生产代码请用 `staffLayout.ts` 的 `beatToX`（GN-004 F5）。
 */
export function xForBeat(beat: number, left: number, width: number, row: ScoreRow): number {
  if (row.beats <= 0) return left
  const fraction = clamp((beat - row.start) / row.beats, 0, 1)
  return left + fraction * width
}

/**
 * 点击 y → 音高（top/height 为某条谱线区域；默认 C3–C6）
 *
 * @deprecated 生产代码请用 `staffLayout.ts` 的 `pitchForY`（GN-004 F5）。
 */
export function pitchFromY(
  y: number,
  top: number,
  height: number,
  lowMidi = 48,
  highMidi = 84,
): string {
  if (height <= 0) return midiToPitch(Math.round((lowMidi + highMidi) / 2))
  const fraction = clamp((y - top) / height, 0, 1)
  const midi = highMidi - fraction * (highMidi - lowMidi)
  return midiToPitch(Math.round(midi))
}

/** 打击乐轨：点击 y → 鼓键（鼓键在高位=底鼓，低位=拍手，按列表顺序纵向排列） */
export function drumKeyFromY(y: number, top: number, height: number): string {
  if (height <= 0) return DRUM_KEYS[0].key
  const fraction = clamp((y - top) / height, 0, 1)
  const index = Math.round(fraction * (DRUM_KEYS.length - 1))
  return DRUM_KEYS[index]?.key ?? DRUM_KEYS[0].key
}

/** 某轨在行内、给定拍位附近（tolerance 拍）的音符序号 */
export function findNoteIndexAtBeat(
  notes: Array<{ index: number; start: number }>,
  beat: number,
  tolerance = 0.35,
): number | null {
  let bestIndex: number | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  notes.forEach((note) => {
    const distance = Math.abs(note.start - beat)
    if (distance <= tolerance && distance < bestDistance) {
      bestIndex = note.index
      bestDistance = distance
    }
  })
  return bestIndex
}

/** melody 轨插入序号：点击拍位 → 第一个 start >= beat 的音符下标 */
export function insertIndexForBeat(starts: MelodyNoteStarts[], beat: number): number {
  const found = starts.findIndex((note) => note.start >= beat - 1e-6)
  return found === -1 ? starts.length : found
}

/** 旋律轨拖拽落点 → 重排序号（按 start 计算，排除自身后插入） */
export function reorderIndexForBeat(
  starts: MelodyNoteStarts[],
  fromIndex: number,
  beat: number,
): number {
  const others = starts.filter((note) => note.index !== fromIndex)
  return insertIndexForBeat(others, beat)
}

export function drumLabel(pitch: string): string {
  const entry = findDrumKey(pitch)
  return entry ? entry.name : pitch
}

export function trackById(score: Score | null | undefined, trackId: string): AccompanimentTrack | undefined {
  return score?.accompaniment_tracks?.find((track) => track.id === trackId)
}
