/**
 * StaffScore：VexFlow 受控渲染的总谱（五线谱 / 简谱双视图）。
 *
 * - 主旋律置顶（和弦标记 + 逐字歌词），伴奏轨纵向堆叠（同拍事件合并为和弦）
 * - 谱号按实际音高自动选择，行高按加线数量扩张，低音区不会被裁掉
 * - 命中测试用 VexFlow 排版后的真实 x：点音符头=选中，点空白=按拍位插入
 * - 简谱视图由 JianpuScore 承担，共用同一套回调（可编辑）
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  Accidental,
  Annotation,
  Formatter,
  GhostNote,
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
  buildScoreRows,
  DEFAULT_BEATS_PER_ROW,
  drumKeyFromY,
} from './music/scoreLayout'
import type { ScoreRow } from './music/scoreLayout'
import {
  durationFromBeats,
  drumPitchToPitchName,
  parsePitch,
  toVexKey,
} from './music/pitch'
import {
  bandAtY,
  beatToX,
  computeRowLayout,
  ghostBeatsPlan,
  groupTrackEvents,
  mergeTicksByBeat,
  noteAtPoint,
  pitchForY,
  xToBeat,
  xToBeatWithTicks,
} from './staffLayout'
import type { NoteAnchor, RowLayout, StaffGeometry } from './staffLayout'
import { JianpuScore } from './JianpuScore'

const NOTE_LEFT = 44
const NOTE_RIGHT_PAD = 36
const BEAT_PX = 56
const VIEW_STORAGE_KEY = 'vws.score.view'

type ScoreView = 'staff' | 'jianpu'

function readStoredView(): ScoreView {
  try {
    return window.localStorage.getItem(VIEW_STORAGE_KEY) === 'jianpu' ? 'jianpu' : 'staff'
  } catch {
    return 'staff'
  }
}

const INSERT_BEATS: Array<{
  value: number
  key:
    | 'compose.durationWhole'
    | 'compose.durationHalf'
    | 'compose.durationQuarter'
    | 'compose.durationEighth'
    | 'compose.durationSixteenth'
}> = [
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

/**
 * 把「音符序列 + 补白」组装成声部：补白用幽灵音符占位，
 * 使音符的横向位置与实际拍位一致（否则短声部会被拉伸到整行）。
 */
function buildVoice(
  tickables: Array<{ node: StaveNote | GhostNote; beat: number }>,
  totalBeats: number,
  cursor: number,
): Voice {
  const voice = new Voice({ numBeats: Math.max(1, totalBeats), beatValue: 4 })
  voice.setMode(Voice.Mode.SOFT)
  let beat = cursor
  ghostBeatsPlan(totalBeats - cursor).forEach((value) => {
    tickables.push({ node: new GhostNote({ duration: durationFromBeats(value) }), beat })
    beat += value
  })
  voice.addTickables(tickables.map((item) => item.node))
  return voice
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
  const [view, setView] = useState<ScoreView>(readStoredView)
  const rows = useMemo(() => buildScoreRows(score, beatsPerRow), [score, beatsPerRow])
  const layouts = useMemo(() => rows.map((row) => computeRowLayout(row)), [rows])
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({})
  const lastFollowRowRef = useRef<number | null>(null)

  const changeView = (next: ScoreView) => {
    setView(next)
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next)
    } catch {
      // 本地存储不可用时仅本会话生效
    }
  }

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
        <span
          className="flex items-center gap-0.5 rounded border border-border p-0.5"
          role="group"
          aria-label={t('compose.viewLabel')}
        >
          {(['staff', 'jianpu'] as const).map((item) => (
            <button
              key={item}
              type="button"
              data-testid={`score-view-${item}`}
              aria-pressed={view === item}
              onClick={() => changeView(item)}
              className={cn(
                'rounded px-1.5 py-0.5 text-[10px] transition-colors',
                view === item
                  ? 'bg-accent/15 font-medium text-accent'
                  : 'text-muted hover:bg-surface-3 hover:text-fg',
              )}
            >
              {t(item === 'staff' ? 'compose.viewStaff' : 'compose.viewJianpu')}
            </button>
          ))}
        </span>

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
          {disabled
            ? t('compose.playingLocked')
            : view === 'jianpu'
              ? t('compose.jianpuHint')
              : t('compose.staffHint')}
        </span>
      </div>

      {view === 'jianpu' ? (
        <JianpuScore
          score={score}
          selection={selection}
          beat={beat}
          zoom={zoom}
          insertBeats={insertBeats}
          disabled={disabled}
          onSelectNote={onSelectNote}
          onSelectChord={onSelectChord}
          onAddNote={onAddNote}
          onMoveNote={onMoveNote}
          onEditLyric={onEditLyric}
        />
      ) : (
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
                layout={layouts[row.index]}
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
      )}
    </div>
  )
}

interface ScoreRowViewProps {
  row: ScoreRow
  layout: RowLayout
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

function ScoreRowView({
  row,
  layout,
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
  const [geometry, setGeometry] = useState<StaffGeometry | null>(null)
  const staveWidth = Math.max(160, width - NOTE_LEFT - NOTE_RIGHT_PAD)
  const height = layout.height

  useEffect(() => {
    if (!vexRef.current) return
    try {
      const geo = drawRow(vexRef.current, row, layout, staveWidth, height, timeSignature, selection)
      setGeometry(geo)
    } catch (error) {
      // 渲染失败时退化为线性近似，保证谱面仍可查看（开发态给出提示便于排障）
      if (import.meta.env.DEV) {
        console.warn('[StaffScore] 谱面渲染失败，已回退线性命中：', error)
      }
      vexRef.current.innerHTML = ''
      setGeometry(null)
    }
  }, [row, layout, staveWidth, height, timeSignature, selection])

  const localPoint = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const scale = rect.width > 0 ? width / rect.width : 1
    return {
      x: (event.clientX - rect.left) * scale,
      y: (event.clientY - rect.top) * scale,
    }
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const { x, y } = localPoint(event)
    const zone = bandAtY(layout, y)

    if (zone === 'melody') {
      const anchor = noteAtPoint(geometry?.melodyNotes, x)
      if (anchor) {
        onSelectNote('melody', anchor.index)
        if (!disabled) {
          dragRef.current = { trackId: 'melody', noteIndex: anchor.index, startX: x, startY: y, moved: false }
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }
        return
      }
      const targetBeat = xToBeat(x, geometry, row)
      if (disabled) {
        onSeek?.(targetBeat)
        return
      }
      onAddNote({
        trackId: 'melody',
        beat: targetBeat,
        pitch: pitchForY(y, layout.melody),
        beats: insertBeats,
      })
      return
    }

    if (typeof zone === 'number') {
      const track = row.tracks[zone]
      const band = layout.tracks[zone]
      if (!track || !band) return
      const anchor = noteAtPoint(geometry?.trackNotes[track.id], x)
      if (anchor) {
        onSelectNote(track.id, anchor.index)
        if (!disabled) {
          dragRef.current = { trackId: track.id, noteIndex: anchor.index, startX: x, startY: y, moved: false }
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }
        return
      }
      const targetBeat = xToBeatWithTicks(
        x,
        geometry?.trackTicks[track.id],
        geometry?.area ?? { left: 0, width: 0 },
        row,
      )
      if (disabled) {
        onSeek?.(targetBeat)
        return
      }
      onAddNote({
        trackId: track.id,
        beat: targetBeat,
        pitch: track.isPercussion
          ? drumKeyFromY(y, band.top + 10, Math.max(20, band.height - 20))
          : pitchForY(y, band),
        beats: insertBeats,
      })
    }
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
    const ticks = drag.trackId === 'melody' ? geometry?.ticks : geometry?.trackTicks[drag.trackId]
    const targetBeat = xToBeatWithTicks(x, ticks, geometry?.area ?? { left: 0, width: 0 }, row)
    let pitch: string | undefined
    if (drag.trackId === 'melody') {
      pitch = pitchForY(y, layout.melody)
    } else {
      const trackIndex = row.tracks.findIndex((item) => item.id === drag.trackId)
      const band = trackIndex >= 0 ? layout.tracks[trackIndex] : undefined
      if (band && !row.tracks[trackIndex].isPercussion) pitch = pitchForY(y, band)
    }
    onMoveNote({ trackId: drag.trackId, noteIndex: drag.noteIndex, beat: targetBeat, pitch })
  }

  const playheadX =
    beat >= row.start && beat <= row.end ? beatToX(beat, geometry, row) : null

  const anchorsAttr = geometry
    ? geometry.melodyNotes.map((note) => `${note.index}:${Math.round(note.x)}`).join(',')
    : ''
  const trackAnchorsAttr = geometry
    ? Object.entries(geometry.trackNotes)
        .flatMap(([trackId, notes]) =>
          notes.map((note) => `${trackId},${note.index},${Math.round(note.x)}`),
        )
        .join(';')
    : ''

  return (
    <div
      ref={registerRef}
      className="relative border-b border-border/60 last:border-b-0"
      style={{ width, minHeight: height }}
      data-testid={`score-row-${row.index}`}
      data-disabled={disabled || undefined}
      data-clefs={[layout.melody.clef, ...layout.tracks.map((band) => band.clef)].join(',')}
      data-row-height={Math.round(height)}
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
              style={{ left: beatToX(chord.start, geometry, row) }}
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
        data-note-left={geometry ? Math.round(geometry.area.left) : undefined}
        data-note-width={geometry ? Math.round(geometry.area.width) : undefined}
        data-melody-anchors={anchorsAttr || undefined}
        data-track-anchors={trackAnchorsAttr || undefined}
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

/**
 * 绘制一行：主旋律 + 各伴奏轨；返回拍位/音符的真实 x 锚点供命中与指针使用。
 */
function drawRow(
  container: HTMLDivElement,
  row: ScoreRow,
  layout: RowLayout,
  staveWidth: number,
  height: number,
  timeSignature: string,
  selection: Selection,
): StaffGeometry {
  container.innerHTML = ''
  const renderer = new Renderer(container, Renderer.Backends.SVG)
  renderer.resize(Math.max(320, staveWidth + NOTE_LEFT + NOTE_RIGHT_PAD), height)
  const ctx = renderer.getContext()
  ctx.setFont('Arial', 9)

  const melodyStave = new Stave(NOTE_LEFT, layout.melody.staveTop, staveWidth)
  const melodyClef =
    layout.melody.clef === 'percussion' ? 'percussion' : layout.melody.clef
  melodyStave.addClef(melodyClef).addTimeSignature(timeSignature)
  melodyStave.setContext(ctx).draw()

  const noteStart = melodyStave.getNoteStartX()
  const noteEnd = melodyStave.getNoteEndX()
  const area = {
    left: noteStart,
    width: Math.max(60, noteEnd - noteStart),
  }
  const geometry: StaffGeometry = {
    ticks: [],
    trackTicks: {},
    melodyNotes: [],
    trackNotes: {},
    area,
  }

  const melodyTickables: Array<{ node: StaveNote | GhostNote; beat: number; index?: number }> = []
  let cursor = 0
  row.melody.forEach((note) => {
    const vexNote = new StaveNote({
      keys: [toVexKey(note.pitch)],
      duration: durationFromBeats(note.beats),
      clef: melodyClef,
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
    melodyTickables.push({ node: vexNote, beat: cursor, index: note.index })
    cursor += note.beats
  })

  interface TrackPart {
    track: ScoreRow['tracks'][number]
    band: (typeof layout.tracks)[number]
    stave: Stave
    tickables: Array<{
      node: StaveNote | GhostNote
      beat: number
      index?: number
      indices?: number[]
    }>
    voice: Voice
  }

  const voices: Voice[] = []
  let melodyVoice: Voice | null = null
  if (melodyTickables.length > 0) {
    melodyVoice = buildVoice(melodyTickables, row.beats, cursor)
    voices.push(melodyVoice)
  }

  const trackParts: TrackPart[] = []
  row.tracks.forEach((track, trackIndex) => {
    const band = layout.tracks[trackIndex]
    if (!band) return
    const clef = band.clef
    const stave = new Stave(NOTE_LEFT, band.staveTop, staveWidth)
    stave.addClef(clef)
    // 与主旋律共用音符区起点：否则谱号宽度差会让伴奏谱表的拍位整体偏移
    stave.setNoteStartX(noteStart)
    stave.setContext(ctx).draw()

    const groups = groupTrackEvents(track.events)
    const tickables: TrackPart['tickables'] = []
    let trackCursor = 0
    groups.forEach((group) => {
      const relativeOffset = group.offset - row.start
      if (relativeOffset - trackCursor > 1e-6) {
        ghostBeatsPlan(relativeOffset - trackCursor).forEach((value) => {
          tickables.push({ node: new GhostNote({ duration: durationFromBeats(value) }), beat: trackCursor })
          trackCursor += value
        })
      }
      const keys = group.pitches.map((pitch) =>
        toVexKey(track.isPercussion ? drumPitchToPitchName(pitch) : pitch),
      )
      const vexNote = new StaveNote({
        keys,
        duration: durationFromBeats(group.beats),
        clef,
      })
      if (!track.isPercussion) {
        group.pitches.forEach((pitch, keyIndex) => {
          const accidental = accidentalOf(pitch)
          if (accidental) vexNote.addModifier(new Accidental(accidental), keyIndex)
        })
      }
      const selected =
        selection.trackId === track.id &&
        selection.noteIndex !== null &&
        group.indices.includes(selection.noteIndex)
      styleNote(vexNote, selected)
      tickables.push({
        node: vexNote,
        beat: relativeOffset,
        index: group.indices[0],
        indices: group.indices,
      })
      trackCursor += group.beats
    })

    if (tickables.length === 0) return
    const voice = buildVoice(tickables, row.beats, trackCursor)
    voices.push(voice)
    trackParts.push({ track, band, stave, tickables, voice })
  })

  // 所有声部一起排版：同一拍在不同谱表上共享 tick 上下文 → 音符与播放指针对齐
  if (voices.length > 0) {
    const formatter = new Formatter()
    formatter.joinVoices(voices).format(voices, Math.max(80, area.width))
  }
  if (melodyVoice) {
    melodyVoice.draw(ctx, melodyStave)
    melodyTickables.forEach(({ node, beat, index }) => {
      const x = node.getAbsoluteX()
      geometry.ticks.push({ beat, x })
      if (index !== undefined) {
        const ys = node instanceof StaveNote ? node.getYs() : []
        geometry.melodyNotes.push({
          index,
          beat,
          x,
          y: ys[0] ?? layout.melody.staveTop + layout.melody.staveHeight / 2,
        })
      }
    })
  }

  trackParts.forEach(({ track, band, stave, tickables, voice }) => {
    voice.draw(ctx, stave)
    const anchors: NoteAnchor[] = []
    const trackTicks: StaffGeometry['trackTicks'][string] = []
    tickables.forEach(({ node, beat, index, indices }) => {
      const x = node.getAbsoluteX()
      trackTicks.push({ beat, x })
      if (index === undefined) return
      const ys = node instanceof StaveNote ? node.getYs() : []
      const y = ys[0] ?? band.staveTop + band.staveHeight / 2
      ;(indices ?? [index]).forEach((eventIndex) => {
        anchors.push({ index: eventIndex, beat, x, y })
      })
    })
    geometry.trackTicks[track.id] = trackTicks
    geometry.trackNotes[track.id] = anchors
  })

  // 合并各谱表的真实拍位锚点：同一拍优先用真实音符位置，播放指针/和弦标记不再被单条声部带偏
  const allTicks = [
    ...geometry.ticks,
    ...Object.values(geometry.trackTicks).flat(),
  ]
  if (allTicks.length > 0) {
    geometry.ticks = mergeTicksByBeat(allTicks)
  }

  return geometry
}
