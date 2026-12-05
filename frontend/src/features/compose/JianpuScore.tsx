/**
 * JianpuScore：可编辑简谱视图。
 *
 * - 按小节分行（拍号分子决定每行拍数），行内按拍位等比排布数字
 * - 数字 = 调内级数（1–7），带升降号、高低音点、时值线（横线/下划线）与歌词
 * - 可编辑：点数字选中、点空白按拍位插入、左右拖动改拍位、上下拖动改八度
 * - 与五线谱共用同一组回调（onAddNote / onMoveNote / onEditLyric），不新增后端命令
 */
import { useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { Score } from '@/api/types'
import type { Selection } from '@/stores/composerStore'
import { cn } from '@/lib/cn'
import { useI18n } from '@/i18n'
import { buildScoreRows, compoundGroupOffsets, drumLabel, staffBeatsPerRow } from './music/scoreLayout'
import type { ScoreRow } from './music/scoreLayout'
import { clamp, durationSpec, midiToPitch, parsePitch } from './music/pitch'
import { isLastMelodyNote } from './music/scoreGuards'
import { isChordSelected, isNoteSelected, noteStartBeat } from './music/selection'
import { adjacentIndex, groupTrackEvents } from './staffLayout'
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
  /** 键盘删除路径（与鼠标/工具栏共享同一 `isLastMelodyNote` 守卫） */
  onDeleteNote?: (trackId: string, noteIndex: number) => void
  /** Esc 取消选中 */
  onClearSelection?: () => void
}

interface DragState {
  trackId: string
  noteIndex: number
  startX: number
  startY: number
  moved: boolean
}

/**
 * 调号 → 简谱主音（0–11）。
 *
 * 小调按**关系大调**取主音（`Am` → C、`Em` → G、`Dm` → F），否则 Am 谱整体错位一个三度；
 * 无法识别小调标记时保持大调口径。
 */
export function keyRootOf(key: string | undefined): number {
  if (!key) return 0
  const raw = key.trim()
  const letter = raw.charAt(0).toUpperCase()
  const base = KEY_SEMITONES[letter] ?? 0
  const second = raw.charAt(1)
  const accidentalOffset = second === '#' ? 1 : second === 'b' ? -1 : 0
  const root = (((base + accidentalOffset) % 12) + 12) % 12
  const suffix = raw.slice(accidentalOffset ? 2 : 1).trim().toLowerCase()
  // 'm' / 'min' / 'minor' / '小调' → 小调；'maj' / 'major' 不算
  const isMinor = suffix.length > 0 && suffix.startsWith('m') && !suffix.startsWith('maj')
  return isMinor ? (root + 3) % 12 : root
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

/** 基础时值（拍）→ 简谱时值记号：1 拍以上用横线，半拍以下用下划线 */
const BASE_BEATS_OF_DURATION: Record<string, number> = {
  w: 4,
  h: 2,
  q: 1,
  '8': 0.5,
  '16': 0.25,
  '32': 0.125,
  '64': 0.0625,
}

/**
 * 拍数 → 简谱时值标记：横线（每多一拍一条）、下划线（半拍 1 条 / 四分之一 2 条）与附点个数。
 *
 * 附点按 `durationSpec` 拆解（1.5 → 0 横线 + 1 附点、3 → 1 横线 + 1 附点），
 * 不再把附点时值读成无附点的整数拍。
 */
export function durationMarks(beats: number): {
  dashes: number
  underlines: number
  dots: number
} {
  const spec = durationSpec(beats)
  const baseBeats = BASE_BEATS_OF_DURATION[spec.duration.replace(/d+$/, '')] ?? 1
  if (baseBeats >= 1) {
    return { dashes: Math.max(0, Math.round(baseBeats) - 1), underlines: 0, dots: spec.dots }
  }
  return { dashes: 0, underlines: baseBeats >= 0.49 ? 1 : 2, dots: spec.dots }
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
  onDeleteNote,
  onClearSelection,
}: JianpuScoreProps) {
  const { t } = useI18n()
  const dragRef = useRef<DragState | null>(null)
  const [dragging, setDragging] = useState(false)
  const [guardHint, setGuardHint] = useState<string | null>(null)
  // 简谱默认「一行一小节」，但极小拍号（1/8、1/16）会把行数放大到 4×拍数：
  // 用 ≥4 拍取整小节兜底（常规拍号结果不变：4/4→4、3/4→3、6/8→3、12/8→6）。
  const measureBeats = staffBeatsPerRow(score.time_signature, 4)
  const rows = useMemo(() => buildScoreRows(score, measureBeats), [score, measureBeats])
  /** 复拍子（6/8、9/8、12/8）的组边界：按 3 个八分音符一组画虚线 */
  const groupOffsets = useMemo(
    () => compoundGroupOffsets(score.time_signature),
    [score.time_signature],
  )
  const keyRoot = keyRootOf(score.key)
  const beatWidth = JIANPU_BEAT_WIDTH * zoom
  const deleteBlocked = isLastMelodyNote(score, selection.trackId, selection.noteIndex)

  /** 整谱音符下标（键盘跨行导航用） */
  const indexesOf = (trackId: string): number[] => {
    if (trackId === 'melody') return (score.melody ?? []).map((_, index) => index)
    const track = score.accompaniment_tracks?.find((item) => item.id === trackId)
    return (track?.events ?? []).map((_, index) => index)
  }

  const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    const trackIds = ['melody', ...(score.accompaniment_tracks ?? []).map((item) => item.id)]
    const currentTrack = trackIds.includes(selection.trackId) ? selection.trackId : 'melody'
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const next = adjacentIndex(
        indexesOf(currentTrack),
        selection.noteIndex,
        event.key === 'ArrowRight' ? 1 : -1,
      )
      if (next === null) return
      event.preventDefault()
      setGuardHint(null)
      onSelectNote(currentTrack, next)
      return
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const position = Math.max(0, trackIds.indexOf(currentTrack))
      const nextPosition = Math.min(
        trackIds.length - 1,
        Math.max(0, position + (event.key === 'ArrowDown' ? 1 : -1)),
      )
      const nextTrack = trackIds[nextPosition]
      const next = adjacentIndex(indexesOf(nextTrack), null, 1)
      event.preventDefault()
      if (next === null) return
      setGuardHint(null)
      onSelectNote(nextTrack, next)
      return
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (selection.noteIndex === null) return
      event.preventDefault()
      if (deleteBlocked) {
        setGuardHint(t('compose.keepOneMelodyNote'))
        return
      }
      setGuardHint(null)
      onDeleteNote?.(currentTrack, selection.noteIndex)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setGuardHint(null)
      onClearSelection?.()
    }
    // Tab 不拦截：交给浏览器移动焦点
  }

  const rowElementOf = (event: ReactPointerEvent<HTMLElement>): HTMLElement | null => {
    const target = event.currentTarget as HTMLElement
    return target.closest('[data-jianpu-row]') as HTMLElement | null
  }

  const beatFromPointer = (event: ReactPointerEvent<HTMLElement>, row: ScoreRow): number => {
    const rowElement = rowElementOf(event)
    const rect = (rowElement ?? (event.currentTarget as HTMLElement)).getBoundingClientRect()
    // 与绘制同一把尺：音符按 beatWidth 定位（xOf），命中不能再按「整行宽度均摊」，
    // 否则行宽被 360px 下限兜底时（6/8 等短小节）会与可见音符错位（GN-004 F2）
    const raw = row.start + (event.clientX - rect.left - JIANPU_CONTENT_PAD) / Math.max(1, beatWidth)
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
    // 仅上下拖动（改八度）时保持原拍位：melody 走 melodyStarts 累计、伴奏走 event.offset，
    // 与五线谱 `buildScoreRows` 同一真相源（05#10：不再在此重复累计求和）
    return noteStartBeat(score, drag.trackId, drag.noteIndex) ?? row.start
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
            className="relative border-b border-border/60 last:border-b-0 focus:outline-none"
            style={{ width: rowWidth, minHeight: height }}
            data-testid={`jianpu-row-${row.index}`}
            data-jianpu-row={row.index}
            role="group"
            tabIndex={0}
            aria-label={t('compose.jianpuScore')}
            onKeyDown={handleRowKeyDown}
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
                aria-pressed={isChordSelected(selection, chord.index)}
                className={cn(
                  'absolute z-10 -translate-x-1/2 rounded border px-1 py-0.5 font-mono text-[10px]',
                  isChordSelected(selection, chord.index)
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

            {/* 复拍子分组线（6/8 = 3+3 等）：纯装饰，不参与命中 */}
            {groupOffsets
              .map((offset) => row.start + offset)
              .filter((groupBeat) => groupBeat > row.start + 1e-9 && groupBeat < row.end - 1e-9)
              .map((groupBeat) => (
                <div
                  key={`group-${groupBeat}`}
                  data-testid={`jianpu-group-${row.index}-${Math.round(groupBeat * 100) / 100}`}
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-1 top-8 border-l border-dashed border-border/70"
                  style={{ left: xOf(groupBeat) }}
                />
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
                  const selected = isNoteSelected(selection, 'melody', note.index)
                  return (
                    <button
                      key={`${note.index}-${note.start}`}
                      type="button"
                      data-testid={`jianpu-note-${note.index}`}
                      data-continues-from-prev={note.continuesFromPrev || undefined}
                      data-continues-next={note.continuesNext || undefined}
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
                      {note.continuesFromPrev ? (
                        <span
                          aria-hidden="true"
                          className="absolute -top-1.5 left-0 text-[10px] leading-none text-accent/70"
                        >
                          ⌒
                        </span>
                      ) : null}
                      {note.continuesNext ? (
                        <span
                          aria-hidden="true"
                          className="absolute -top-1.5 right-0 text-[10px] leading-none text-accent/70"
                        >
                          ⌒
                        </span>
                      ) : null}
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
                        {marks.dots > 0 ? (
                          <span className="text-accent">{'·'.repeat(marks.dots)}</span>
                        ) : null}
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
                {row.melody
                  .filter((note) => !note.continuesFromPrev)
                  .map((note) => (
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
                    const selected = group.indices.some((index) =>
                      isNoteSelected(selection, track.id, index),
                    )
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
                              {marks.dots > 0 ? (
                                <span className="text-accent">{'·'.repeat(marks.dots)}</span>
                              ) : null}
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
      <span className="sr-only" role="status" aria-live="polite" data-testid="jianpu-key-hint">
        {guardHint ?? ''}
      </span>
    </div>
  )
}
