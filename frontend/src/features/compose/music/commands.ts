/**
 * 交互 → 命令映射（纯函数）。
 *
 * 所有谱面修改都必须经服务端命令总线；本模块只负责把 UI 交互翻译成
 * command-protocol.schema.json 允许的 args 形状，不直接改本地快照。
 */
import type { AccompanimentTrack, CommandName, ScoreNote } from '@/api/types'
import type { TranslationKey } from '@/i18n/zh-CN'
import { isStaleVersion } from '@/stores/composerStore'
import { melodyStarts } from './scoreLayout'

export interface CommandCall {
  command: CommandName
  args: Record<string, unknown>
}

/** command-protocol.schema.json x-error-codes（10 个） */
export const MUSIC_ERROR_CODES = [
  'SCORE_VALIDATION_FAILED',
  'DRAFT_NOT_FOUND',
  'COMMAND_UNKNOWN',
  'COMMAND_ARGS_INVALID',
  'TRACK_NOT_FOUND',
  'NOTE_NOT_FOUND',
  'CHORD_NOT_FOUND',
  'STYLE_UNKNOWN',
  'TRACK_MODE_INVALID',
  'SUBMIT_FAILED',
] as const

export type MusicErrorCode = (typeof MUSIC_ERROR_CODES)[number]

const ERROR_KEYS: Record<MusicErrorCode, TranslationKey> = {
  SCORE_VALIDATION_FAILED: 'compose.error.SCORE_VALIDATION_FAILED',
  DRAFT_NOT_FOUND: 'compose.error.DRAFT_NOT_FOUND',
  COMMAND_UNKNOWN: 'compose.error.COMMAND_UNKNOWN',
  COMMAND_ARGS_INVALID: 'compose.error.COMMAND_ARGS_INVALID',
  TRACK_NOT_FOUND: 'compose.error.TRACK_NOT_FOUND',
  NOTE_NOT_FOUND: 'compose.error.NOTE_NOT_FOUND',
  CHORD_NOT_FOUND: 'compose.error.CHORD_NOT_FOUND',
  STYLE_UNKNOWN: 'compose.error.STYLE_UNKNOWN',
  TRACK_MODE_INVALID: 'compose.error.TRACK_MODE_INVALID',
  SUBMIT_FAILED: 'compose.error.SUBMIT_FAILED',
}

export function isMusicErrorCode(code: string | undefined): code is MusicErrorCode {
  return Boolean(code && (MUSIC_ERROR_CODES as readonly string[]).includes(code))
}

export function commandErrorKey(code: string | undefined): TranslationKey {
  return isMusicErrorCode(code) ? ERROR_KEYS[code] : 'compose.error.UNKNOWN'
}

export function commandErrorText(
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
  code: string | undefined,
  message?: string,
): string {
  const base = t(commandErrorKey(code))
  return message && message !== base ? `${base}（${message}）` : base
}

/** 版本守卫：服务端返回旧 version 时整包丢弃（含序号推进判断） */
export function shouldAcceptVersion(current: number, incoming: number | undefined): boolean {
  return !isStaleVersion(current, incoming)
}

/** 空白草稿的占位旋律（单个 C4 全音符、无歌词）；首次 add_note 会被替换 */
export function isPlaceholderMelody(melody: ScoreNote[]): boolean {
  return (
    melody.length === 1 &&
    melody[0].pitch === 'C4' &&
    melody[0].beats === 4 &&
    (melody[0].lyric ?? '') === ''
  )
}

/**
 * 点击旋律轨空白按拍位插入音符。
 *
 * melody 轨 add_note 只追加到末尾（协议语义），因此插入到中间需要：
 * add_note（追加）→ move_note（把追加序号移到目标位置）。
 */
export function buildAddMelodyNoteCommands(
  melody: ScoreNote[],
  insertIndex: number,
  pitch: string,
  beats: number,
  lyric = '',
): CommandCall[] {
  const add: CommandCall = { command: 'add_note', args: { track: 'melody', pitch, beats, lyric } }
  if (isPlaceholderMelody(melody)) return [add]
  const appendIndex = melody.length
  const target = Math.max(0, Math.min(insertIndex, melody.length))
  if (target >= appendIndex) return [add]
  return [
    add,
    { command: 'move_note', args: { track: 'melody', note_id: appendIndex, new_offset: target } },
  ]
}

export function buildAddEventCommand(
  trackId: string,
  pitch: string,
  beats: number,
  offset: number,
): CommandCall {
  return {
    command: 'add_note',
    args: { track: trackId, pitch, beats, offset, lyric: '' },
  }
}

export function buildAppendEventCommand(
  track: AccompanimentTrack,
  pitch: string,
  beats = 1,
): CommandCall {
  const tail = (track.events ?? []).reduce(
    (max, event) => Math.max(max, event.offset + Math.max(0, event.beats)),
    0,
  )
  return buildAddEventCommand(track.id, pitch, beats, tail)
}

export function buildUpdateNoteCommand(
  trackId: string,
  noteId: number,
  patch: Record<string, unknown>,
): CommandCall {
  return { command: 'update_note', args: { track: trackId, note_id: noteId, patch } }
}

export function buildMoveNoteCommand(
  trackId: string,
  noteId: number,
  newOffset: number,
  newPitch?: string,
): CommandCall {
  const args: Record<string, unknown> = { track: trackId, note_id: noteId, new_offset: newOffset }
  if (newPitch) args.new_pitch = newPitch
  return { command: 'move_note', args }
}

export function buildDeleteNoteCommand(trackId: string, noteId: number): CommandCall {
  return { command: 'delete_note', args: { track: trackId, note_id: noteId } }
}

export function buildSetLyricCommand(noteId: number, lyric: string): CommandCall {
  return { command: 'set_lyric', args: { note_id: noteId, lyric } }
}

export function buildAddTrackCommand(input: {
  name: string
  program: number
  mode: 'auto' | 'manual'
  style?: string
}): CommandCall {
  const args: Record<string, unknown> = {
    name: input.name,
    program: input.program,
    mode: input.mode,
  }
  if (input.style) args.style = input.style
  return { command: 'add_track', args }
}

export function buildRemoveTrackCommand(trackId: string): CommandCall {
  return { command: 'remove_track', args: { track_id: trackId } }
}

export function buildSetInstrumentCommand(trackId: string, program: number): CommandCall {
  return { command: 'set_track_instrument', args: { track_id: trackId, program } }
}

export function buildSetModeCommand(trackId: string, mode: 'auto' | 'manual'): CommandCall {
  return { command: 'set_track_mode', args: { track_id: trackId, mode } }
}

/** 修改草稿 BPM（走带 BPM 与草稿统一，幂等：相同值=空操作） */
export function buildSetBpmCommand(bpm: number): CommandCall {
  return { command: 'set_bpm', args: { bpm } }
}

export function buildRenameTrackCommand(trackId: string, name: string): CommandCall {
  return { command: 'rename_track', args: { track_id: trackId, name } }
}

export function buildArrangeCommand(trackId: string, style?: string): CommandCall {
  const args: Record<string, unknown> = { track_id: trackId }
  if (style) args.style = style
  return { command: 'arrange_track', args }
}

export function buildSetMixCommand(
  trackId: string,
  patch: { volume?: number; pan?: number },
): CommandCall {
  return { command: 'set_track_mix', args: { track_id: trackId, ...patch } }
}

export function buildAddChordCommand(chord: string, beats: number, index?: number): CommandCall {
  const args: Record<string, unknown> = { chord, beats }
  if (index !== undefined) args.index = index
  return { command: 'add_chord', args }
}

export function buildUpdateChordCommand(index: number, patch: Record<string, unknown>): CommandCall {
  return { command: 'update_chord', args: { index, patch } }
}

export function buildDeleteChordCommand(index: number): CommandCall {
  return { command: 'delete_chord', args: { index } }
}

export function buildUndoCommand(): CommandCall {
  return { command: 'undo', args: {} }
}

export function buildRedoCommand(): CommandCall {
  return { command: 'redo', args: {} }
}

export function buildValidateCommand(): CommandCall {
  return { command: 'validate_draft', args: {} }
}

export function buildSubmitCommand(params: {
  svc_model?: string
  speaker_id?: number
  transpose?: number
  vocal_gain?: number
  accompaniment_gain?: number
}): CommandCall {
  return { command: 'submit_draft', args: { ...params } }
}

/** 拖动旋律音符时按落点拍位计算重排序号 */
export function buildMelodyDragCommand(
  melody: ScoreNote[],
  noteIndex: number,
  beat: number,
  newPitch?: string,
): CommandCall {
  const starts = melodyStarts(melody)
  const others = starts.filter((item) => item.index !== noteIndex)
  const target = others.findIndex((item) => item.start >= beat - 1e-6)
  const newOffset = target === -1 ? others.length : target
  return buildMoveNoteCommand('melody', noteIndex, newOffset, newPitch)
}
