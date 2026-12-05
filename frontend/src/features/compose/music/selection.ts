/**
 * 选中口径唯一来源（05#10）。
 *
 * 五线谱（`StaffScore`）与简谱（`JianpuScore`）此前各自内联「选中判定 / 当前选中音符 /
 * 音符起始拍位」，同一 `Selection` 在两个视图的高亮与拖拽口径要靠人肉保持一致。
 * 本模块只做纯计算，不依赖 store / 渲染层，供两个视图与检查器共用：
 * - `isNoteSelected` / `isChordSelected`：高亮判定；
 * - `findSelectedNote`：当前选中音符（工具栏读取 beats）；
 * - `noteStartBeat`：音符起始拍位（melody 走 `melodyStarts` 累计，伴奏走 event.offset）。
 */
import type { Score, ScoreNote, TrackEvent } from '@/api/types'
import { melodyStarts } from './scoreLayout'

/** 与 `composerStore.Selection` 结构一致（独立声明，避免 music 层反向依赖 store） */
export interface ScoreSelection {
  trackId: string
  noteIndex: number | null
  chordIndex: number | null
}

/** 标量版选中判定（行组件按 props 持有选中标量时用） */
export function isNoteIndexSelected(
  selectedTrackId: string,
  selectedNoteIndex: number | null,
  trackId: string,
  noteIndex: number,
): boolean {
  return selectedNoteIndex !== null && selectedTrackId === trackId && selectedNoteIndex === noteIndex
}

/** 音符是否选中：`noteIndex === null` 时恒 false（无选中不可能是"选中第 0 个"） */
export function isNoteSelected(
  selection: ScoreSelection,
  trackId: string,
  noteIndex: number,
): boolean {
  return isNoteIndexSelected(selection.trackId, selection.noteIndex, trackId, noteIndex)
}

/** 标量和弦选中判定 */
export function isChordIndexSelected(
  selectedChordIndex: number | null,
  chordIndex: number,
): boolean {
  return selectedChordIndex !== null && selectedChordIndex === chordIndex
}

/** 和弦是否选中 */
export function isChordSelected(selection: ScoreSelection, chordIndex: number): boolean {
  return isChordIndexSelected(selection.chordIndex, chordIndex)
}

/** 当前选中音符/事件；无选中、越界或轨道不存在返回 null */
export function findSelectedNote(
  score: Score | null | undefined,
  selection: ScoreSelection,
): ScoreNote | TrackEvent | null {
  if (!score || selection.noteIndex === null) return null
  if (selection.trackId === 'melody') {
    return score.melody?.[selection.noteIndex] ?? null
  }
  const track = (score.accompaniment_tracks ?? []).find((item) => item.id === selection.trackId)
  return track?.events?.[selection.noteIndex] ?? null
}

/**
 * 音符起始拍位（全局绝对拍位）：
 * - melody：`melodyStarts` 的累计起点（与 `buildScoreRows` 同一真相源）；
 * - 伴奏轨：事件自身的 `offset`。
 * 越界/轨道不存在返回 null，由调用方决定回退（如拖拽保持原拍位时回退行首）。
 */
export function noteStartBeat(
  score: Score | null | undefined,
  trackId: string,
  noteIndex: number,
): number | null {
  if (!score) return null
  if (trackId === 'melody') {
    const notes = score.melody ?? []
    if (noteIndex < 0 || noteIndex >= notes.length) return null
    return melodyStarts(notes)[noteIndex].start
  }
  const track = (score.accompaniment_tracks ?? []).find((item) => item.id === trackId)
  const event = track?.events?.[noteIndex]
  return event ? event.offset : null
}
