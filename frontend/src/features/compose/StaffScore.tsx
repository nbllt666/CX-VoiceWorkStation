/**
 * StaffScore：VexFlow 受控渲染的总谱。
 *
 * - 主旋律置顶（和弦标记 + 逐字歌词），伴奏轨纵向堆叠
 * - 行级分段渲染 + 横向滚动 + 缩放（0.7–1.8）
 * - 点击空白按拍位插入音符；点击/拖动音符发出命令映射回调
 * - 歌词在行内直接编辑（失焦 / Enter 提交）
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  Accidental,
  Annotation,
  Formatter,
  Renderer,
  Stave,
  StaveNote,
  Voice,
} from 'vexflow'
import { Minus, Plus } from 'lucide-react'
import type { Score } from '@/api/types'
import type { Selection } from '@/stores/composerStore'
import { cn } from '@/lib/cn'
import { useI18n } from '@/i18n'
import {
  beatAtX,
  buildScoreRows,
  DEFAULT_BEATS_PER_ROW,
  drumKeyFromY,
  findNoteIndexAtBeat,
  pitchFromY,
  xForBeat,
} from './music/scoreLayout'
import type { ScoreRow } from './music/scoreLayout'
import { drumPitchToPitchName, durationFromBeats, parsePitch, toVexKey } from './music/pitch'

const NOTE_LEFT = 44
const NOTE_RIGHT_PAD = 36
const MELODY_TOP = 26
const MELODY_BLOCK = 100
const TRACK_BLOCK = 82
const ROW_TOP_PAD = 18
const ROW_BOTTOM_PAD = 10
const MELODY_CLICK_TOP = 8
const MELODY_CLICK_HEIGHT = 66
const TRACK_CLICK_TOP_OFFSET = 12
const TRACK_CLICK_HEIGHT = 56
const BEAT_PX = 56

const INSERT_BEATS: Array<{ value: number; key: 'compose.durationWhole' | 'compose.durationHalf' | 'compose.durationQuarter' | 'compose.durationEighth' | 'compose.durationSixteenth' }> = [
  { value: 4, key: 'compose.durationWhole' },
  { value: 2, key: 'compose.durationHalf' },
  { value: 1, key: 'compose.durationQuarter' },
  { value: 0.5, key: 'compose.durationEighth' },
  { value: 0.25, key: 'compose.durationSixteenth' },
]

export interface AddNoteInput {
  trackId: string
  beat: number
  pitch: string
  beats: number
}

export interface MoveNoteInput {
  trackId: string
  noteIndex: number
  beat: number
  pitch?: string
}

export interface SetDurationInput {
  trackId: string
  noteIndex: number
  beats: number
}

export interface StaffScoreProps {
  score: Score
  selection: Selection
  beat?: number
  beatsPerRow?: number
  /** 播放中：禁止新增/拖动/改时值，但仍允许选择与定位 */
  disabled?: boolean
  /** 播放时谱面自动跟随 */
  follow?: boolean
  onSeek?: (beat: number) => void
  onSelectNote: (trackId: string, noteIndex: number) => void
  onSelectChord: (index: number) => void
  onAddNote: (input: AddNoteInput) => void
  onMoveNote: (input: MoveNoteInput) => void
  onSetDuration?: (input: SetDurationInput) => void
  onEditLyric: (noteIndex: number, lyric: string) => void
}

export function StaffScore({
  score,
  selection,
  beat = 0,
  beatsPerRow = DEFAULT_BEATS_PER_ROW,
  disabled = false,
  follow = true,
  onSeek,
  onSelectNote,
  onSelectChord,
  onAddNote,
  onMoveNote,
  onSetDuration,
  onEditLyric,
}: StaffScoreProps) {
  const { t } = useI18n()
  const [zoom, setZoom] = useState(1)
  const [insertBeats, setInsertBeats] = useState(1)
  const rows = useMemo(() => buildScoreRows(score, beatsPerRow), [score, beatsPerRow])
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({})
  const lastFollowRowRef = useRef<number | null>(null)

  const changeZoom = (delta: number) => {
    setZoom((value) => Math.min(1.8, Math.max(0.7, Math.round((value + delta) * 10) / 10)))
  }

  const activeRow = rows.find((row) => beat >= row.start && beat < row.end) ?? rows[rows.length - 1]

  useEffect(() => {
    if (!follow || !activeRow) return
    if (lastFollowRowRef.current === activeRow.index) return
    lastFollowRowRef.current = activeRow.index
    const element = rowRefs.current[activeRow.index]
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' })
    }
  }, [follow, activeRow])

  const selectedNote = selection.noteIndex === null
    ? undefined
    : selection.trackId === 'melody'
      ? score.melody[selection.noteIndex]
      : score.accompaniment_tracks?.find((track) => track.id === selection.trackId)?.events?.[
          selection.noteIndex
        ]

  return (
    <div className="flex min-h-0 flex-col gap-2" aria-label={t('compose.score')}>
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-2/50 px-2 py-1.5 text-[11px]">
        <span className="flex items-center gap-1">
          <button
            type="button"
            className="grid h-6 w-6 place-items-center rounded border border-border text-muted hover:text-fg"
            aria-label={t('compose.zoomOut')}
            onClick={() => changeZoom(-0.1)}
          >
            <Minus className="h-3 w-3" aria-hidden="true" />
          </button>
          <span data-testid="staff-zoom" className="w-10 text-center font-mono text-muted">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="grid h-6 w-6 place-items-center rounded border border-border text-muted hover:text-fg"
            aria-label={t('compose.zoomIn')}
            onClick={() => changeZoom(0.1)}
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
          </button>
        </span>

        <label className="flex items-center gap-1 text-muted">
          {t('compose.insertDuration')}
          <select
            aria-label={t('compose.insertDuration')}
            className="h-6 rounded border border-border bg-surface px-1 font-mono text-[11px] text-fg"
            value={insertBeats}
            onChange={(event) => setInsertBeats(Number(event.target.value))}
          >
            {INSERT_BEATS.map((item) => (
              <option key={item.key} value={item.value}>
                {t(item.key)}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1 text-muted">
          {t('compose.duration')}
          <select
            aria-label={t('compose.duration')}
            data-testid="staff-duration-select"
            className="h-6 rounded border border-border bg-surface px-1 font-mono text-[11px] text-fg disabled:opacity-50"
            value={selectedNote?.beats ?? ''}
            disabled={!selectedNote || disabled || !onSetDuration}
            onChange={(event) => {
              if (selection.noteIndex === null) return
              onSetDuration?.({
                trackId: selection.trackId,
                noteIndex: selection.noteIndex,
                beats: Number(event.target.value),
              })
            }}
          >
            <option value="" disabled>
              {t('compose.duration')}
            </option>
            {INSERT_BEATS.map((item) => (
              <option key={item.key} value={item.value}>
                {t(item.key)}
              </option>
            ))}
          </select>
        </label>

        <span className="ml-auto text-[10px] text-muted/80">
          {disabled ? t('compose.playingLocked') : t('compose.staffHint')}
        </span>
      </div>

      <div
        className="min-h-0 flex-1 overflow-x-auto overflow-y-auto rounded-md border border-border bg-surface"
        data-testid="staff-scroll"
      >
        {rows.map((row) => {
          const width = Math.max(560, row.beats * BEAT_PX) * zoom
          return (
            <ScoreRowView
              key={`${row.index}-${row.start}`}
              row={row}
              width={width}
              zoom={zoom}
              timeSignature={score.time_signature ?? '4/4'}
              selection={selection}
              beat={beat}
              insertBeats={insertBeats}
              disabled={disabled}
              onSeek={onSeek}
              registerRef={(element) => {
                rowRefs.current[row.index] = element
              }}
              onSelectNote={onSelectNote}
              onSelectChord={onSelectChord}
              onAddNote={onAddNote}
              onMoveNote={onMoveNote}
              onEditLyric={onEditLyric}
            />
          )
        })}
      </div>
    </div>
  )
}

interface ScoreRowViewProps {
  row: ScoreRow
  width: number
  zoom: number
  timeSignature: string
  selection: Selection
  beat: number
  insertBeats: number
  disabled: boolean
  registerRef: (element: HTMLDivElement | null) => void
  onSeek?: (beat: number) => void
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

function rowHeight(row: ScoreRow): number {
  return ROW_TOP_PAD + MELODY_BLOCK + row.tracks.length * TRACK_BLOCK + ROW_BOTTOM_PAD
}

function trackStaveTop(index: number): number {
  return ROW_TOP_PAD + MELODY_BLOCK + index * TRACK_BLOCK
}

function ScoreRowView({
  row,
  width,
  zoom,
  timeSignature,
  selection,
  beat,
  insertBeats,
  disabled,
  registerRef,
  onSeek,
  onSelectNote,
  onSelectChord,
  onAddNote,
  onMoveNote,
  onEditLyric,
}: ScoreRowViewProps) {
  const { t } = useI18n()
  const vexRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const noteWidth = Math.max(120, width - NOTE_LEFT - NOTE_RIGHT_PAD)
  const height = rowHeight(row)

  useEffect(() => {
    if (!vexRef.current) return
    try {
      drawRow(vexRef.current, row, width, timeSignature, selection)
    } catch {
      // 测试环境 / 字体缺失时保持行容器可用（交互层与渲染层解耦）
      vexRef.current.innerHTML = ''
    }
  }, [row, width, timeSignature, selection])

  const localPoint = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const scale = rect.width > 0 ? width / rect.width : 1
    return {
      x: (event.clientX - rect.left) * scale,
      y: (event.clientY - rect.top) * scale,
    }
  }

  const trackPitchAt = (trackIndex: number, y: number): string => {
    const track = row.tracks[trackIndex]
    const top = trackStaveTop(trackIndex) + TRACK_CLICK_TOP_OFFSET
    if (track.isPercussion) return drumKeyFromY(y, top, TRACK_CLICK_HEIGHT)
    return pitchFromY(y, top, TRACK_CLICK_HEIGHT)
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const { x, y } = localPoint(event)
    const targetBeat = beatAtX(x, NOTE_LEFT, noteWidth, row)

    if (y < MELODY_TOP + MELODY_BLOCK) {
      const noteIndex = findNoteIndexAtBeat(row.melody, targetBeat)
      if (noteIndex !== null) {
        onSelectNote('melody', noteIndex)
        if (!disabled) {
          dragRef.current = { trackId: 'melody', noteIndex, startX: x, startY: y, moved: false }
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }
        return
      }
      // 播放中：空白点击只定位，不新增
      if (disabled) {
        onSeek?.(targetBeat)
        return
      }
      onAddNote({
        trackId: 'melody',
        beat: targetBeat,
        pitch: pitchFromY(y, MELODY_CLICK_TOP, MELODY_CLICK_HEIGHT),
        beats: insertBeats,
      })
      return
    }

    const trackIndex = Math.floor((y - MELODY_TOP - MELODY_BLOCK) / TRACK_BLOCK)
    const track = row.tracks[trackIndex]
    if (!track) return
    const noteIndex = findNoteIndexAtBeat(
      track.events.map((event) => ({ index: event.index, start: event.offset })),
      targetBeat,
    )
    if (noteIndex !== null) {
      onSelectNote(track.id, noteIndex)
      if (!disabled) {
        dragRef.current = { trackId: track.id, noteIndex, startX: x, startY: y, moved: false }
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }
      return
    }
    if (disabled) {
      onSeek?.(targetBeat)
      return
    }
    onAddNote({
      trackId: track.id,
      beat: targetBeat,
      pitch: trackPitchAt(trackIndex, y),
      beats: insertBeats,
    })
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const { x, y } = localPoint(event)
    if (Math.abs(x - drag.startX) > 8 || Math.abs(y - drag.startY) > 8) drag.moved = true
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag || !drag.moved) return
    const { x, y } = localPoint(event)
    const targetBeat = beatAtX(x, NOTE_LEFT, noteWidth, row)
    let pitch: string | undefined
    if (drag.trackId === 'melody') {
      pitch = pitchFromY(y, MELODY_CLICK_TOP, MELODY_CLICK_HEIGHT)
    } else {
      const trackIndex = row.tracks.findIndex((item) => item.id === drag.trackId)
      if (trackIndex >= 0) pitch = trackPitchAt(trackIndex, y)
    }
    onMoveNote({ trackId: drag.trackId, noteIndex: drag.noteIndex, beat: targetBeat, pitch })
  }

  const playheadX =
    beat >= row.start && beat <= row.end ? xForBeat(beat, NOTE_LEFT, noteWidth, row) : null

  return (
    <div
      ref={registerRef}
      className="relative border-b border-border/60 last:border-b-0"
      style={{ width, minHeight: height }}
      data-testid={`score-row-${row.index}`}
      data-disabled={disabled || undefined}
    >
      <div className="absolute left-1 top-1 text-[10px] font-mono text-muted/70">
        {row.index + 1}
      </div>
      <div ref={vexRef} style={{ width, height }} aria-hidden="true" />

      {row.chords.length > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 top-1 h-5">
          {row.chords.map((chord) => (
            <button
              key={`${chord.index}-${chord.start}`}
              type="button"
              className={cn(
                'pointer-events-auto absolute -translate-x-1/2 rounded border px-1 py-0.5 font-mono text-[10px]',
                selection.chordIndex === chord.index
                  ? 'border-accent bg-accent/15 text-accent'
                  : 'border-border bg-surface-2 text-muted hover:text-fg',
              )}
              style={{ left: xForBeat(chord.start, NOTE_LEFT, noteWidth, row) }}
              aria-label={t('compose.chordChip', { chord: chord.chord, index: chord.index })}
              onClick={() => onSelectChord(chord.index)}
            >
              {chord.chord}
            </button>
          ))}
        </div>
      ) : null}

      <div
        role="application"
        tabIndex={0}
        aria-label={t('compose.staffRow', { row: row.index + 1 })}
        data-testid={`staff-row-hit-${row.index}`}
        className="absolute inset-0 cursor-crosshair focus:outline-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      />

      {playheadX !== null ? (
        <div
          className="pointer-events-none absolute bottom-2 top-2 w-px bg-accent/70"
          style={{ left: playheadX }}
          data-testid="staff-playhead"
          aria-hidden="true"
        />
      ) : null}

      {row.melody.length > 0 ? (
        <div
          className="relative z-10 flex flex-wrap items-center gap-1 px-2 pb-1"
          style={{ marginTop: -6, transform: `scale(${Math.min(1, zoom)})`, transformOrigin: 'left top' }}
        >
          {row.melody.map((note) => (
            <label key={note.index} className="flex items-center gap-1 text-[10px] text-muted">
              <span className="font-mono text-fg/70">{note.index}</span>
              <input
                key={`${note.index}:${note.lyric}`}
                type="text"
                maxLength={8}
                defaultValue={note.lyric}
                disabled={disabled}
                aria-label={t('compose.lyricInput', { index: note.index })}
                placeholder={t('compose.lyricPlaceholder')}
                className="h-5 w-7 rounded border border-border bg-surface px-1 text-center text-[10px] text-fg"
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
      ) : null}
    </div>
  )
}

function accidentalOf(pitch: string): string | null {
  const parsed = parsePitch(pitch)
  if (!parsed || !parsed.accidental) return null
  return parsed.accidental
}

function styleNote(note: StaveNote, selected: boolean): void {
  if (selected) {
    note.setStyle({ fillStyle: '#5a9eff', strokeStyle: '#5a9eff' })
  }
}

function drawRow(
  container: HTMLDivElement,
  row: ScoreRow,
  width: number,
  timeSignature: string,
  selection: Selection,
): void {
  container.innerHTML = ''
  const height = rowHeight(row)
  const renderer = new Renderer(container, Renderer.Backends.SVG)
  renderer.resize(Math.max(320, width), height)
  const ctx = renderer.getContext()
  ctx.setFont('Arial', 9)
  const staveWidth = Math.max(160, width - NOTE_LEFT - NOTE_RIGHT_PAD)

  const melodyStave = new Stave(NOTE_LEFT, ROW_TOP_PAD + 12, staveWidth)
  melodyStave.addClef('treble').addTimeSignature(timeSignature)
  melodyStave.setContext(ctx).draw()

  const notes: StaveNote[] = row.melody.map((note) => {
    const vexNote = new StaveNote({
      keys: [toVexKey(note.pitch)],
      duration: durationFromBeats(note.beats),
      clef: 'treble',
    })
    const accidental = accidentalOf(note.pitch)
    if (accidental) vexNote.addModifier(new Accidental(accidental), 0)
    const chord = row.chords.find((item) => Math.abs(item.start - note.start) < 0.001)
    if (chord) {
      const annotation = new Annotation(chord.chord)
      annotation.setVerticalJustification('top')
      annotation.setTextLine(1)
      vexNote.addModifier(annotation, 0)
    }
    if (note.lyric) {
      const lyric = new Annotation(note.lyric)
      lyric.setVerticalJustification('bottom')
      lyric.setTextLine(1)
      vexNote.addModifier(lyric, 0)
    }
    styleNote(vexNote, selection.trackId === 'melody' && selection.noteIndex === note.index)
    return vexNote
  })

  if (notes.length > 0) {
    const voice = new Voice({ numBeats: Math.max(1, row.beats), beatValue: 4 })
    voice.setMode(Voice.Mode.SOFT)
    voice.addTickables(notes)
    new Formatter().joinVoices([voice]).format([voice], Math.max(80, staveWidth - 48))
    voice.draw(ctx, melodyStave)
  }

  row.tracks.forEach((track, trackIndex) => {
    const top = trackStaveTop(trackIndex)
    const clef = track.isPercussion
      ? 'percussion'
      : track.program >= 32 && track.program <= 47
        ? 'bass'
        : 'treble'
    const trackStave = new Stave(NOTE_LEFT, top, staveWidth)
    trackStave.addClef(clef)
    trackStave.setContext(ctx).draw()

    if (track.events.length === 0) return
    const trackNotes = track.events.map((event) => {
      const pitchName = track.isPercussion ? drumPitchToPitchName(event.pitch) : event.pitch
      const vexNote = new StaveNote({
        keys: [toVexKey(pitchName)],
        duration: durationFromBeats(event.beats),
        clef,
      })
      const accidental = track.isPercussion ? null : accidentalOf(pitchName)
      if (accidental) vexNote.addModifier(new Accidental(accidental), 0)
      styleNote(vexNote, selection.trackId === track.id && selection.noteIndex === event.index)
      return vexNote
    })
    const voice = new Voice({ numBeats: Math.max(1, row.beats), beatValue: 4 })
    voice.setMode(Voice.Mode.SOFT)
    voice.addTickables(trackNotes)
    new Formatter().joinVoices([voice]).format([voice], Math.max(80, staveWidth - 48))
    voice.draw(ctx, trackStave)
  })
}
