/**
 * JianpuScore：可编辑简谱视图。
 *
 * - 按小节分行（拍号分子决定每行拍数），行内按拍位等比排布数字
 * - 数字 = 调内级数（1–7），带升降号、高低音点、时值线（横线/下划线）与歌词
 * - 可编辑：点数字选中、点空白按拍位插入、左右拖动改拍位、上下拖动改八度
 * - 与五线谱共用同一组回调（onAddNote / onMoveNote / onEditLyric），不新增后端命令
 */
import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { Score } from '@/api/types'
import type { Selection } from '@/stores/composerStore'
import { cn } from '@/lib/cn'
import { useI18n } from '@/i18n'
import { buildScoreRows, drumLabel } from './music/scoreLayout'
import type { ScoreRow } from './music/scoreLayout'
import { clamp, midiToPitch, parsePitch } from './music/pitch'
import { groupTrackEvents } from './staffLayout'
import type { AddNoteInput, MoveNoteInput } from './StaffScore'

/** 1 拍对应的像素宽度（zoom = 1 时） */
export const JIANPU_BEAT_WIDTH = 64
/** 行首/行尾留白：避免第 1 拍的数字与和弦标记被边框裁掉 */
export const JIANPU_CONTENT_PAD = 28
const CHORD_HEIGHT = 22
const MELODY_HEIGHT = 76
const TRACK_HEIGHT = 48
const ROW_PADDING = 10

const KEY_SEMITONES: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
}

const DEGREE_TABLE: Record<number, string> = {
  0: '1',
  1: '#1',
  2: '2',
  3: 'b3',
  4: '3',
  5: '4',
  6: '#4',
  7: '5',
  8: 'b6',
  9: '6',
  10: 'b7',
  11: '7',
}

export interface JianpuScoreProps {
  score: Score
  selection: Selection
  beat?: number
  zoom?: number
  insertBeats?: number
  disabled?: boolean
  onSelectNote: (trackId: string, noteIndex: number) => void
  onSelectChord: (index: number) => void
  onAddNote: (input: AddNoteInput) => void
  onMoveNote: (input: MoveNoteInput) => void
  onEditLyric: (noteIndex: number, lyric: string) => void
}

interface DragState {
  trackId: string
  noteIndex: number
  startX: number
  startY: number
  moved: boolean
}

function keyRootOf(key: string | undefined): number {
  if (!key) return 0
  const letter = key.trim().charAt(0).toUpperCase()
  const base = KEY_SEMITONES[letter] ?? 0
  const accidental = key.trim().charAt(1)
  if (accidental === '#') return (base + 1) % 12
  if (accidental === 'b') return (base + 11) % 12
  return base
}

/** 音高 → 简谱级数、升降号与高低音点数量 */
export function jianpuToken(
  pitch: string,
  keyRoot: number,
): { degree: string; dotsAbove: number; dotsBelow: number } | null {
  const parsed = parsePitch(pitch)
  if (!parsed) return null
  const relative = ((parsed.midi - keyRoot) % 12 + 12) % 12
  const degree = DEGREE_TABLE[relative] ?? '1'
  // 高低音点相对「调主音所在的第 4 八度」计算；不能只看绝对八度，否则非 C 调会整体错位
  const pitchClass = ((parsed.midi % 12) + 12) % 12
  const dots = pitchClass >= keyRoot ? parsed.octave - 4 : parsed.octave - 5
  return {
    degree,
    dotsAbove: dots > 0 ? Math.min(2, dots) : 0,
    dotsBelow: dots < 0 ? Math.min(2, -dots) : 0,
  }
}

/** 拍数 → 简谱时值标记：整数拍用横线，半拍/四分之一拍用下划线 */
export function durationMarks(beats: number): { dashes: number; underlines: number } {
  if (beats >= 0.999) {
    return { dashes: Math.max(0, Math.round(beats) - 1), underlines: 0 }
  }
  if (beats >= 0.49) return { dashes: 0, underlines: 1 }
  return { dashes: 0, underlines: 2 }
}

export function JianpuScore({
  score,
  selection,
  beat = 0,
  zoom = 1,
  insertBeats = 1,
  disabled = false,
  onSelectNote,
  onSelectChord,
  onAddNote,
  onMoveNote,
  onEditLyric,
}: JianpuScoreProps) {
  const { t } = useI18n()
  const dragRef = useRef<DragState | null>(null)
  const [dragging, setDragging] = useState(false)
  const measureBeats = (() => {
    const [numerator] = (score.time_signature ?? '4/4').split('/')
    const value = Number(numerator)
    return Number.isFinite(value) && value >= 2 && value <= 12 ? value : 4
  })()
  const rows = buildScoreRows(score, measureBeats)
  const keyRoot = keyRootOf(score.key)
  const beatWidth = JIANPU_BEAT_WIDTH * zoom

  const rowElementOf = (event: ReactPointerEvent<HTMLElement>): HTMLElement | null => {
    const target = event.currentTarget as HTMLElement
    return target.closest('[data-jianpu-row]') as HTMLElement | null
  }

  const beatFromPointer = (event: ReactPointerEvent<HTMLElement>, row: ScoreRow): number => {
    const rowElement = rowElementOf(event)
    const rect = (rowElement ?? (event.currentTarget as HTMLElement)).getBoundingClientRect()
    const usable = Math.max(1, rect.width - JIANPU_CONTENT_PAD * 2)
    const ratio = rect.width > 0
      ? clamp((event.clientX - rect.left - JIANPU_CONTENT_PAD) / usable, 0, 1)
      : 0
    const raw = row.start + ratio * row.beats
    return clamp(Math.round(raw * 4) / 4, row.start, row.end)
  }

  const beginDrag = (
    event: ReactPointerEvent<HTMLElement>,
    trackId: string,
    noteIndex: number,
  ) => {
    onSelectNote(trackId, noteIndex)
    if (disabled) return
    dragRef.current = {
      trackId,
      noteIndex,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    }
    setDragging(true)
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const endDrag = (event: ReactPointerEvent<HTMLElement>, row: ScoreRow) => {
    const drag = dragRef.current
    dragRef.current = null
    setDragging(false)
    if (!drag || !drag.moved) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    const targetBeat = beatFromPointer(event, row)
    let pitch: string | undefined
    if (Math.abs(dy) >= 18) {
      const track =
        drag.trackId === 'melody'
          ? null
          : score.accompaniment_tracks?.find((item) => item.id === drag.trackId)
      const current =
        drag.trackId === 'melody'
          ? score.melody[drag.noteIndex]?.pitch
          : track?.events?.[drag.noteIndex]?.pitch
      const parsed = parsePitch(current)
      if (parsed && track?.program !== -1) {
        const octaveShift = Math.max(1, Math.round(Math.abs(dy) / 24)) * (dy < 0 ? 1 : -1)
        pitch = midiToPitch(parsed.midi + octaveShift * 12)
      }
    }
    onMoveNote({
      trackId: drag.trackId,
      noteIndex: drag.noteIndex,
      beat: dx > 6 || dx < -6 ? targetBeat : dragRowStart(drag, row),
      pitch,
    })
  }

  const dragRowStart = (drag: DragState, row: ScoreRow): number => {
    // 仅上下拖动（改八度）时保持原拍位：主旋律按累计拍位，伴奏按事件 offset
    if (drag.trackId === 'melody') {
      // score.melody 的拍位是从 0 起的绝对累计值，不能再叠加行起点
      return score.melody.slice(0, drag.noteIndex).reduce((sum, note) => sum + note.beats, 0)
    }
    const track = score.accompaniment_tracks?.find((item) => item.id === drag.trackId)
    return track?.events?.[drag.noteIndex]?.offset ?? row.start
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag) return
    if (
      Math.abs(event.clientX - drag.startX) > 6 ||
      Math.abs(event.clientY - drag.startY) > 8
    ) {
      drag.moved = true
    }
  }

  const insertNote = (trackId: string, targetBeat: number, pitch: string) => {
    if (disabled) return
    onAddNote({ trackId, beat: targetBeat, pitch, beats: insertBeats })
  }

  const nearestPitch = (row: ScoreRow, targetBeat: number): string => {
    const notes = row.melody
    if (notes.length === 0) return 'C4'
    let best = notes[0]
    notes.forEach((note) => {
      if (note.start <= targetBeat + 1e-6) best = note
    })
    return best.pitch
  }

  return (
    <div
      className="min-h-0 flex-1 overflow-auto rounded-md border border-border bg-surface"
      data-testid="jianpu-scroll"
      aria-label={t('compose.jianpuScore')}
    >
      {rows.map((row) => {
        const rowWidth = Math.max(360, row.beats * beatWidth + JIANPU_CONTENT_PAD * 2)
        const xOf = (value: number) => JIANPU_CONTENT_PAD + (value - row.start) * beatWidth
        const melodyTop = CHORD_HEIGHT
        const tracksTop = melodyTop + MELODY_HEIGHT
        const height = tracksTop + row.tracks.length * TRACK_HEIGHT + ROW_PADDING
        const playheadX = xOf(beat)
        const measureSelected = beat >= row.start && beat < row.end
        return (
          <div
            key={`${row.index}-${row.start}`}
            className="relative border-b border-border/60 last:border-b-0"
            style={{ width: rowWidth, minHeight: height }}
            data-testid={`jianpu-row-${row.index}`}
            data-jianpu-row={row.index}
          >
            <span className="absolute left-1 top-0.5 font-mono text-[10px] text-muted/70">
              {row.index + 1}
            </span>
            {measureSelected ? (
              <div
                className="pointer-events-none absolute bottom-1 top-1 w-px bg-accent/70"
                style={{ left: playheadX }}
                data-testid="jianpu-playhead"
                aria-hidden="true"
              />
            ) : null}

            {row.chords.map((chord) => (
              <button
                key={`${chord.index}-${chord.start}`}
                type="button"
                className={cn(
                  'absolute z-10 -translate-x-1/2 rounded border px-1 py-0.5 font-mono text-[10px]',
                  selection.chordIndex === chord.index
                    ? 'border-accent bg-accent/15 text-accent'
                    : 'border-border bg-surface-2 text-muted hover:text-fg',
                )}
                style={{ left: xOf(chord.start), top: 2 }}
                aria-label={t('compose.chordChip', { chord: chord.chord, index: chord.index })}
                onClick={() => onSelectChord(chord.index)}
              >
                {chord.chord}
              </button>
            ))}

            {/* 主旋律 */}
            <div
              className="absolute inset-x-0"
              style={{ top: melodyTop, height: MELODY_HEIGHT }}
              data-testid={`jianpu-lane-melody`}
              onPointerDown={(event) => {
                const targetBeat = beatFromPointer(event, row)
                insertNote('melody', targetBeat, nearestPitch(row, targetBeat))
              }}
            >
              <div className="absolute inset-x-0 top-1 flex items-end gap-0" style={{ height: 44 }}>
                {row.melody.map((note) => {
                  const token = jianpuToken(note.pitch, keyRoot)
                  const marks = durationMarks(note.beats)
                  const width = Math.max(26, note.beats * beatWidth)
                  const selected =
                    selection.trackId === 'melody' && selection.noteIndex === note.index
                  return (
                    <button
                      key={note.index}
                      type="button"
                      data-testid={`jianpu-note-${note.index}`}
                      aria-pressed={selected}
                      aria-label={t('compose.jianpuNote', {
                        index: note.index,
                        pitch: note.pitch,
                      })}
                      className={cn(
                        'absolute top-1 flex h-10 cursor-pointer flex-col items-start justify-center rounded pl-1',
                        selected ? 'bg-accent/15 text-accent' : 'text-fg hover:bg-surface-2',
                      )}
                      style={{
                        left: xOf(note.start),
                        width,
                      }}
                      onPointerDown={(event) => {
                        event.stopPropagation()
                        beginDrag(event, 'melody', note.index)
                      }}
                      onPointerMove={handlePointerMove}
                      onPointerUp={(event) => {
                        event.stopPropagation()
                        endDrag(event, row)
                      }}
                    >
                      <span className="h-2.5 text-[9px] leading-none text-accent/80">
                        {token && token.dotsAbove > 0 ? '•'.repeat(token.dotsAbove) : ''}
                      </span>
                      <span
                        className={cn(
                          'flex items-center px-1 font-mono text-[15px] leading-none',
                          marks.underlines === 1 && 'border-b border-current',
                          marks.underlines === 2 && 'border-b-[3px] border-double border-current',
                        )}
                      >
                        {token?.degree ?? '1'}
                        {Array.from({ length: marks.dashes }).map((_, dashIndex) => (
                          <span key={dashIndex} className="mx-0.5 text-muted">
                            –
                          </span>
                        ))}
                      </span>
                      <span className="h-2.5 text-[9px] leading-none text-accent/80">
                        {token && token.dotsBelow > 0 ? '•'.repeat(token.dotsBelow) : ''}
                      </span>
                    </button>
                  )
                })}
              </div>

              <div className="absolute inset-x-0 top-12 flex">
                {row.melody.map((note) => (
                  <label
                    key={note.index}
                    className="absolute top-0"
                    style={{ left: xOf(note.start) + 4 }}
                  >
                    <input
                      key={`${note.index}:${note.lyric}`}
                      type="text"
                      maxLength={8}
                      defaultValue={note.lyric}
                      disabled={disabled}
                      aria-label={t('compose.lyricInput', { index: note.index })}
                      placeholder={t('compose.lyricPlaceholder')}
                      className="h-5 w-8 rounded border border-border bg-surface px-1 text-center text-[10px] text-fg"
                      onPointerDown={(event) => event.stopPropagation()}
                      onBlur={(event) => {
                        if (event.currentTarget.value !== note.lyric) {
                          onEditLyric(note.index, event.currentTarget.value)
                        }
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                      }}
                    />
                  </label>
                ))}
              </div>
            </div>

            {/* 伴奏轨 */}
            {row.tracks.map((track, trackIndex) => {
              const laneTop = tracksTop + trackIndex * TRACK_HEIGHT
              return (
                <div
                  key={track.id}
                  className="absolute inset-x-0 border-t border-border/40"
                  style={{ top: laneTop, height: TRACK_HEIGHT }}
                  data-testid={`jianpu-lane-${track.id}`}
                  onPointerDown={(event) => {
                    const targetBeat = beatFromPointer(event, row)
                    const events = track.events
                    const previous = events.filter((item) => item.offset <= targetBeat + 1e-6).pop()
                    insertNote(track.id, targetBeat, previous?.pitch ?? events[0]?.pitch ?? 'C3')
                  }}
                >
                  <span className="absolute right-1 top-0.5 max-w-[70px] truncate text-[9px] text-muted/60">
                    {track.name}
                  </span>
                  {groupTrackEvents(track.events).map((group) => {
                    const width = Math.max(22, group.beats * beatWidth)
                    const selected =
                      selection.trackId === track.id &&
                      selection.noteIndex !== null &&
                      group.indices.includes(selection.noteIndex)
                    const token = track.isPercussion
                      ? null
                      : jianpuToken(group.pitches[0], keyRoot)
                    const marks = durationMarks(group.beats)
                    const drumNames = group.pitches.map((pitch) => drumLabel(pitch)).join(' / ')
                    return (
                      <button
                        key={`${group.indices[0]}-${group.offset}`}
                        type="button"
                        data-testid={`jianpu-track-note-${track.id}-${group.indices[0]}`}
                        aria-pressed={selected}
                        aria-label={t('compose.jianpuTrackNote', {
                          track: track.name,
                          pitch: track.isPercussion ? drumNames : group.pitches.join(' / '),
                        })}
                        className={cn(
                          'absolute top-2 flex h-8 items-center justify-start rounded pl-1 font-mono text-[13px]',
                          selected ? 'bg-accent/15 text-accent' : 'text-fg hover:bg-surface-2',
                        )}
                        style={{ left: xOf(group.offset), width }}
                        onPointerDown={(event_) => {
                          event_.stopPropagation()
                          beginDrag(event_, track.id, group.indices[0])
                        }}
                        onPointerMove={handlePointerMove}
                        onPointerUp={(event_) => {
                          event_.stopPropagation()
                          endDrag(event_, row)
                        }}
                      >
                        {track.isPercussion ? (
                          <span title={drumNames}>×</span>
                        ) : (
                          <span className="relative inline-flex items-center">
                            {token && token.dotsAbove > 0 ? (
                              <span className="absolute -top-2 left-1/2 -translate-x-1/2 text-[8px] leading-none">
                                •{token.dotsAbove > 1 ? '•' : ''}
                              </span>
                            ) : null}
                            {token && token.dotsBelow > 0 ? (
                              <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 text-[8px] leading-none">
                                •{token.dotsBelow > 1 ? '•' : ''}
                              </span>
                            ) : null}
                            <span
                              className={cn(
                                marks.underlines === 1 && 'border-b border-current',
                                marks.underlines === 2 && 'border-b-[3px] border-double border-current',
                              )}
                            >
                              {token?.degree ?? '1'}
                            </span>
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )
            })}



            {dragging ? <div className="pointer-events-none absolute inset-0 border border-accent/30" /> : null}
          </div>
        )
      })}
    </div>
  )
}
