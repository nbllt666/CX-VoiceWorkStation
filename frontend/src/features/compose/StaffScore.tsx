/**
 * StaffScore：VexFlow 受控渲染的总谱（五线谱 / 简谱双视图）。
 *
 * - 主旋律置顶（和弦标记 + 逐字歌词），伴奏轨纵向堆叠（同拍事件合并为和弦）
 * - 谱号按实际音高自动选择，行高按加线数量扩张，低音区不会被裁掉
 * - 命中测试用 VexFlow 排版后的真实 x：点音符头=选中，点空白=按拍位插入
 * - 简谱视图由 JianpuScore 承担，共用同一套回调（可编辑）
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import {
  Accidental,
  Annotation,
  Dot,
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
import type { TranslationKey } from '@/i18n'
import {
  buildScoreRows,
  drumKeyFromY,
  staffBeatsPerRow,
} from './music/scoreLayout'
import type { ScoreRow } from './music/scoreLayout'
import {
  durationFromBeats,
  durationSpec,
  drumPitchToPitchName,
  parsePitch,
  toVexKey,
  transposeDiatonic,
} from './music/pitch'
import { isLastMelodyNote } from './music/scoreGuards'
import {
  adjacentIndex,
  anchorsForSelection,
  bandAtY,
  beatToX,
  computeRowLayout,
  DRAG_MOVE_THRESHOLD,
  DRAG_PITCH_THRESHOLD,
  ghostBeatsPlan,
  groupTrackEvents,
  mergeTicksByBeat,
  noteAtPoint,
  pitchForY,
  xToBeat,
  xToBeatWithTicks,
  yForPitch,
} from './staffLayout'
import type { NoteAnchor, RowLayout, StaffGeometry } from './staffLayout'
import { findSelectedNote, isChordIndexSelected } from './music/selection'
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

/**
 * 插入/调整时值下拉的数据源。
 *
 * `dotted` 为附点时值（3 = 附点二分、1.5 = 附点四分、0.75 = 附点八分），
 * 标签复用基础时值的文案并在末尾追加附点符号（不新增 i18n key）。
 */
const INSERT_BEATS: Array<{
  value: number
  key:
    | 'compose.durationWhole'
    | 'compose.durationHalf'
    | 'compose.durationQuarter'
    | 'compose.durationEighth'
    | 'compose.durationSixteenth'
  dotted?: boolean
}> = [
  { value: 4, key: 'compose.durationWhole' },
  { value: 3, key: 'compose.durationHalf', dotted: true },
  { value: 2, key: 'compose.durationHalf' },
  { value: 1.5, key: 'compose.durationQuarter', dotted: true },
  { value: 1, key: 'compose.durationQuarter' },
  { value: 0.75, key: 'compose.durationEighth', dotted: true },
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
  /** 键盘删除路径（与鼠标/工具栏共享同一 `isLastMelodyNote` 守卫） */
  onDeleteNote?: (trackId: string, noteIndex: number) => void
  /** Esc 取消选中 */
  onClearSelection?: () => void
}

/** 传给行视图的回调集合（经 ref 下发，保证 memo 生效且不产生陈旧闭包） */
interface RowHandlers {
  onSeek?: (beat: number) => void
  onSelectNote: (trackId: string, noteIndex: number) => void
  onSelectChord: (index: number) => void
  onAddNote: (input: AddNoteInput) => void
  onMoveNote: (input: MoveNoteInput) => void
  onEditLyric: (noteIndex: number, lyric: string) => void
  onDeleteNote?: (trackId: string, noteIndex: number) => void
  onClearSelection?: () => void
}

/** 时值下拉标签：附点时值在基础文案后追加附点符号 */
function durationLabel(
  t: (key: TranslationKey) => string,
  item: (typeof INSERT_BEATS)[number],
): string {
  const base = t(item.key)
  return item.dotted ? `${base}·` : base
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

/** 给附点时值音符挂附点修饰符（tick 已由 duration 串的 `d` 后缀计入） */
function attachDots(note: StaveNote): void {
  Dot.buildAndAttach([note], { all: true })
}

export function StaffScore({
  score,
  selection,
  beat = 0,
  beatsPerRow = staffBeatsPerRow(score.time_signature),
  disabled = false,
  follow = true,
  onSeek,
  onSelectNote,
  onSelectChord,
  onAddNote,
  onMoveNote,
  onSetDuration,
  onEditLyric,
  onDeleteNote,
  onClearSelection,
}: StaffScoreProps) {
  const { t } = useI18n()
  const [zoom, setZoom] = useState(1)
  const [insertBeats, setInsertBeats] = useState(1)
  const [view, setView] = useState<ScoreView>(readStoredView)
  const rows = useMemo(() => buildScoreRows(score, beatsPerRow), [score, beatsPerRow])
  const layouts = useMemo(() => rows.map((row) => computeRowLayout(row)), [rows])
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({})
  const lastFollowRowRef = useRef<number | null>(null)

  // 回调经 ref 下发：身份稳定（memo 生效），取值始终是最近一次渲染的版本（无陈旧闭包）
  const handlersRef = useRef<RowHandlers>({
    onSelectNote,
    onSelectChord,
    onAddNote,
    onMoveNote,
    onEditLyric,
  })
  handlersRef.current = {
    onSeek,
    onSelectNote,
    onSelectChord,
    onAddNote,
    onMoveNote,
    onEditLyric,
    onDeleteNote,
    onClearSelection,
  }

  // 键盘导航用的「整谱音符下标」：跨行移动，而不是只看当前行
  const navIndexes = useMemo(() => {
    const tracks: Record<string, number[]> = {}
    ;(score.accompaniment_tracks ?? []).forEach((track) => {
      tracks[track.id] = (track.events ?? []).map((_, index) => index)
    })
    return { melody: (score.melody ?? []).map((_, index) => index), tracks }
  }, [score])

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

  // 选中口径唯一来源（05#10）：与简谱/检查器共用同一实现
  const selectedNote = findSelectedNote(score, selection)

  // 时值下拉：当前值不在候选集内（如导入的 0.4 拍）时追加只读 option，避免下拉显示为空
  const currentBeats = selectedNote?.beats
  const hasMatchingOption =
    currentBeats !== undefined && INSERT_BEATS.some((item) => item.value === currentBeats)
  const deleteBlocked = isLastMelodyNote(score, selection.trackId, selection.noteIndex)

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
              <option key={item.key + String(item.value)} value={item.value}>
                {durationLabel(t, item)}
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
              <option key={item.key + String(item.value)} value={item.value}>
                {durationLabel(t, item)}
              </option>
            ))}
            {currentBeats !== undefined && !hasMatchingOption ? (
              <option value={currentBeats}>{currentBeats}</option>
            ) : null}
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
          onDeleteNote={onDeleteNote}
          onClearSelection={onClearSelection}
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
                selectedTrackId={selection.trackId}
                selectedNoteIndex={selection.noteIndex}
                selectedChordIndex={selection.chordIndex}
                beat={beat}
                insertBeats={insertBeats}
                disabled={disabled}
                deleteBlocked={deleteBlocked}
                navIndexes={navIndexes}
                rowRefs={rowRefs}
                handlers={handlersRef}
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
  selectedTrackId: string
  selectedNoteIndex: number | null
  selectedChordIndex: number | null
  beat: number
  insertBeats: number
  disabled: boolean
  /** 当前选中音符是否被「主旋律至少保留一个音符」守卫挡住 */
  deleteBlocked: boolean
  /** 整谱音符下标（键盘跨行导航用） */
  navIndexes: { melody: number[]; tracks: Record<string, number[]> }
  rowRefs: React.MutableRefObject<Record<number, HTMLDivElement | null>>
  handlers: React.MutableRefObject<RowHandlers>
}

interface DragState {
  trackId: string
  noteIndex: number
  startX: number
  startY: number
  /** 抓取时音符头的 y（纵向位移按音级差换算） */
  noteY: number | null
  /** 抓取时的原音高（用于保留升降号） */
  pitch: string | null
  moved: boolean
}

function ScoreRowViewImpl({
  row,
  layout,
  width,
  zoom,
  timeSignature,
  selectedTrackId,
  selectedNoteIndex,
  selectedChordIndex,
  beat,
  insertBeats,
  disabled,
  deleteBlocked,
  navIndexes,
  rowRefs,
  handlers,
}: ScoreRowViewProps) {
  const { t } = useI18n()
  const vexRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const [geometry, setGeometry] = useState<StaffGeometry | null>(null)
  /** 每次真正重绘 +1：用于断言「选中不触发全量重绘」 */
  const [drawCount, setDrawCount] = useState(0)
  const [guardHint, setGuardHint] = useState<string | null>(null)
  const staveWidth = Math.max(160, width - NOTE_LEFT - NOTE_RIGHT_PAD)
  const height = layout.height

  const setRowRef = useCallback(
    (element: HTMLDivElement | null) => {
      rowRefs.current[row.index] = element
    },
    [rowRefs, row.index],
  )

  // 绘制输入不含选中态：选中只更新高亮层，不重建 VexFlow
  useEffect(() => {
    if (!vexRef.current) return
    try {
      const geo = drawRow(vexRef.current, row, layout, staveWidth, height, timeSignature)
      setGeometry(geo)
    } catch (error) {
      // 渲染失败时退化为线性近似，保证谱面仍可查看（开发态给出提示便于排障）
      if (import.meta.env.DEV) {
        console.warn('[StaffScore] 谱面渲染失败，已回退线性命中：', error)
      }
      vexRef.current.innerHTML = ''
      setGeometry(null)
    }
    setDrawCount((value) => value + 1)
  }, [row, layout, staveWidth, height, timeSignature])

  const localPoint = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const scale = rect.width > 0 ? width / rect.width : 1
    return {
      x: (event.clientX - rect.left) * scale,
      y: (event.clientY - rect.top) * scale,
    }
  }

  /** 抓取点对应的原音高（用于拖动时保留升降号的音级差换算） */
  const pitchOf = (trackId: string, noteIndex: number): string | null => {
    if (trackId === 'melody') {
      return row.melody.find((note) => note.index === noteIndex)?.pitch ?? null
    }
    const track = row.tracks.find((item) => item.id === trackId)
    if (!track || track.isPercussion) return null
    return track.events.find((event) => event.index === noteIndex)?.pitch ?? null
  }

  const bandOf = (trackId: string) => {
    if (trackId === 'melody') return layout.melody
    const index = row.tracks.findIndex((item) => item.id === trackId)
    return index >= 0 ? layout.tracks[index] : undefined
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const { x, y } = localPoint(event)
    const zone = bandAtY(layout, y)
    const h = handlers.current

    if (zone === 'melody') {
      // yTolerance = 半谱表高：单音符行等价「命中带内任意 y」（用户不必精确点符头），
      // 同 x 多音高（和弦）时由 dy 取最近锚点（GN-004 F6 已登记该口径）。
      const anchor = noteAtPoint(geometry?.melodyNotes, x, y, 16, layout.melody.staveHeight / 2)
      if (anchor) {
        h.onSelectNote('melody', anchor.index)
        if (!disabled) {
          dragRef.current = {
            trackId: 'melody',
            noteIndex: anchor.index,
            startX: x,
            startY: y,
            noteY: anchor.y,
            pitch: pitchOf('melody', anchor.index),
            moved: false,
          }
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }
        return
      }
      const targetBeat = xToBeat(x, geometry, row)
      if (disabled) {
        h.onSeek?.(targetBeat)
        return
      }
      h.onAddNote({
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
      const anchor = noteAtPoint(
        geometry?.trackNotes[track.id],
        x,
        y,
        16,
        track.isPercussion ? band.height / 2 : band.staveHeight / 2,
      )
      if (anchor) {
        h.onSelectNote(track.id, anchor.index)
        if (!disabled) {
          dragRef.current = {
            trackId: track.id,
            noteIndex: anchor.index,
            startX: x,
            startY: y,
            noteY: anchor.y,
            pitch: pitchOf(track.id, anchor.index),
            moved: false,
          }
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
        h.onSeek?.(targetBeat)
        return
      }
      h.onAddNote({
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
    if (
      Math.abs(x - drag.startX) > DRAG_MOVE_THRESHOLD ||
      Math.abs(y - drag.startY) > DRAG_MOVE_THRESHOLD
    ) {
      drag.moved = true
    }
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag || !drag.moved) return
    const h = handlers.current
    const { x, y } = localPoint(event)
    // 落点校验：只拦截「落到另一条轨的谱表」。
    // 同轨的留白/和弦条属同一条手势的延伸（纵向音高按 dy 增量计算，越界由谱表
    // 重排吸收），若也取消会误伤谱表上/下缘音符的纵向改音高（GN-004 批次 6 F1）。
    const dropZone = bandAtY(layout, y)
    const expectedZone =
      drag.trackId === 'melody'
        ? 'melody'
        : row.tracks.findIndex((track) => track.id === drag.trackId)
    if (typeof dropZone === 'number' && dropZone !== expectedZone) return
    if (drag.trackId !== 'melody' && dropZone === 'melody') return
    const ticks = drag.trackId === 'melody' ? geometry?.ticks : geometry?.trackTicks[drag.trackId]
    const targetBeat = xToBeatWithTicks(x, ticks, geometry?.area ?? { left: 0, width: 0 }, row)
    // 只有纵向位移超过阈值才改音高：水平拖动只改拍位（否则会静默改写音高并丢升降号）
    let pitch: string | undefined
    const band = bandOf(drag.trackId)
    if (
      band &&
      drag.pitch &&
      drag.noteY !== null &&
      Math.abs(y - drag.startY) > DRAG_PITCH_THRESHOLD
    ) {
      const stepPx = band.staveHeight / 8
      const steps = Math.round((drag.noteY - y) / stepPx)
      pitch = steps === 0 ? undefined : transposeDiatonic(drag.pitch, steps) ?? undefined
    }
    h.onMoveNote({ trackId: drag.trackId, noteIndex: drag.noteIndex, beat: targetBeat, pitch })
  }

  const currentTrack =
    selectedTrackId === 'melody' ||
    row.tracks.some((track) => track.id === selectedTrackId)
      ? selectedTrackId
      : 'melody'

  const indexesOf = (trackId: string): number[] =>
    trackId === 'melody' ? navIndexes.melody : navIndexes.tracks[trackId] ?? []

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const h = handlers.current
    // 拼写/输入法组合期间不拦截
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const next = adjacentIndex(
        indexesOf(currentTrack),
        selectedNoteIndex,
        event.key === 'ArrowRight' ? 1 : -1,
      )
      if (next === null) return
      event.preventDefault()
      setGuardHint(null)
      h.onSelectNote(currentTrack, next)
      return
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const trackIds = ['melody', ...row.tracks.map((track) => track.id)]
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
      h.onSelectNote(nextTrack, next)
      return
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (selectedNoteIndex === null) return
      event.preventDefault()
      if (deleteBlocked) {
        setGuardHint(t('compose.keepOneMelodyNote'))
        return
      }
      setGuardHint(null)
      h.onDeleteNote?.(currentTrack, selectedNoteIndex)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setGuardHint(null)
      h.onClearSelection?.()
    }
    // Tab 不拦截：交给浏览器移动焦点（行容器本身 tabIndex=0）
  }

  const playheadX =
    beat >= row.start && beat <= row.end ? beatToX(beat, geometry, row) : null

  const anchorsAttr = geometry
    ? geometry.melodyNotes
        .map((note) => `${note.index}:${Math.round(note.x)}:${Math.round(note.y)}`)
        .join(',')
    : ''
  const trackAnchorsAttr = geometry
    ? Object.entries(geometry.trackNotes)
        .flatMap(([trackId, notes]) =>
          notes.map((note) => `${trackId},${note.index},${Math.round(note.x)},${Math.round(note.y)}`),
        )
        .join(';')
    : ''

  // 选中高亮：独立覆盖层（不参与 VexFlow 绘制，选中不再触发全量重绘）
  const selectedAnchors = anchorsForSelection(geometry, {
    trackId: selectedTrackId,
    noteIndex: selectedNoteIndex,
  })

  // 跨行长音符的延音线标记：续出段在行尾、续入段在行首各画一个小弧
  const tieMarks = row.melody.flatMap((note) => {
    if (!note.continuesFromPrev && !note.continuesNext) return []
    const anchor = geometry?.melodyNotes.find(
      (item) => item.index === note.index && Math.abs(item.beat - note.start) < 1e-6,
    )
    const y = anchor?.y ?? layout.melody.staveTop + layout.melody.staveHeight / 2
    const marks: Array<{ key: string; side: 'in' | 'out'; y: number; index: number }> = []
    if (note.continuesFromPrev) {
      marks.push({ key: `in-${note.index}`, side: 'in', y, index: note.index })
    }
    if (note.continuesNext) {
      marks.push({ key: `out-${note.index}`, side: 'out', y, index: note.index })
    }
    return marks
  })

  return (
    <div
      ref={setRowRef}
      className="relative border-b border-border/60 last:border-b-0"
      style={{ width, minHeight: height }}
      data-testid={`score-row-${row.index}`}
      data-disabled={disabled || undefined}
      data-clefs={[layout.melody.clef, ...layout.tracks.map((band) => band.clef)].join(',')}
      data-row-height={Math.round(height)}
      data-row-beats={row.beats}
      data-draw-count={drawCount}
    >
      <div className="absolute left-1 top-1 text-[10px] font-mono text-muted/70">
        {row.index + 1}
      </div>
      <div ref={vexRef} style={{ width, height }} aria-hidden="true" />

      {tieMarks.map((mark) => (
        <div
          key={mark.key}
          data-testid={`staff-tie-${mark.side}-${row.index}-${mark.index}`}
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute h-3 w-4 border-accent/70',
            mark.side === 'in'
              ? 'rounded-bl-full border-b border-l'
              : 'rounded-tr-full border-r border-t',
          )}
          style={{
            left: mark.side === 'in' ? NOTE_LEFT + 2 : width - NOTE_RIGHT_PAD - 18,
            top: mark.y - 16,
          }}
        />
      ))}

      {row.chords.length > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 top-1 z-20 h-5">
          {row.chords.map((chord) => (
            <button
              key={`${chord.index}-${chord.start}`}
              type="button"
              aria-pressed={isChordIndexSelected(selectedChordIndex, chord.index)}
              className={cn(
                'pointer-events-auto absolute -translate-x-1/2 rounded border px-1 py-0.5 font-mono text-[10px]',
                isChordIndexSelected(selectedChordIndex, chord.index)
                  ? 'border-accent bg-accent/15 text-accent'
                  : 'border-border bg-surface-2 text-muted hover:text-fg',
              )}
              style={{ left: beatToX(chord.start, geometry, row) }}
              aria-label={t('compose.chordChip', { chord: chord.chord, index: chord.index })}
              onClick={() => handlers.current.onSelectChord(chord.index)}
            >
              {chord.chord}
            </button>
          ))}
        </div>
      ) : null}

      {selectedAnchors.map((note) => (
        <div
          key={`selected-${note.index}-${Math.round(note.x)}`}
          className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-accent bg-accent/30"
          style={{ left: note.x, top: note.y }}
          data-testid={`staff-selected-${row.index}`}
          aria-hidden="true"
        />
      ))}

      <div
        role="group"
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
        onKeyDown={handleKeyDown}
      />

      <span className="sr-only" role="status" aria-live="polite" data-testid={`staff-key-hint-${row.index}`}>
        {guardHint ?? ''}
      </span>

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
          {row.melody
            .filter((note) => !note.continuesFromPrev)
            .map((note) => (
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
                    handlers.current.onEditLyric(note.index, event.currentTarget.value)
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
 * 行视图：仅「数据 props」变化才重渲染（回调经 handlers ref 下发，身份稳定）。
 *
 * 选中态由独立覆盖层承担，不在绘制输入里 → 选中一个音符不再重建任何行的 VexFlow。
 */
const ScoreRowView = memo(
  ScoreRowViewImpl,
  (prev, next) =>
    prev.row === next.row &&
    prev.layout === next.layout &&
    prev.width === next.width &&
    prev.zoom === next.zoom &&
    prev.timeSignature === next.timeSignature &&
    prev.selectedTrackId === next.selectedTrackId &&
    prev.selectedNoteIndex === next.selectedNoteIndex &&
    prev.selectedChordIndex === next.selectedChordIndex &&
    prev.beat === next.beat &&
    prev.insertBeats === next.insertBeats &&
    prev.disabled === next.disabled &&
    prev.deleteBlocked === next.deleteBlocked &&
    prev.navIndexes === next.navIndexes &&
    prev.rowRefs === next.rowRefs &&
    prev.handlers === next.handlers,
)

/**
 * 绘制一行：主旋律 + 各伴奏轨；返回拍位/音符的真实 x 锚点供命中与指针使用。
 *
 * 锚点统一写**全局绝对拍位**（主旋律 `note.start`、伴奏 `group.offset`），与消费方
 * （`beatToX` / `xToBeat*` / 播放指针 / 和弦标记）保持同一语义；行内相对量只用于幽灵补白游标。
 */
function drawRow(
  container: HTMLDivElement,
  row: ScoreRow,
  layout: RowLayout,
  staveWidth: number,
  height: number,
  timeSignature: string,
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
  // 行内相对游标（仅用于幽灵补白与 Voice 的 tick 账），锚点写全局绝对拍位
  let cursor = 0
  row.melody.forEach((note) => {
    const duration = durationSpec(note.beats)
    const vexNote = new StaveNote({
      keys: [toVexKey(note.pitch)],
      duration: duration.duration,
      clef: melodyClef,
    })
    if (duration.dots > 0) attachDots(vexNote)
    const accidental = accidentalOf(note.pitch)
    if (accidental) vexNote.addModifier(new Accidental(accidental), 0)
    // 跨行续段：和弦标记只属于首段，避免在续段行首重复标注
    if (!note.continuesFromPrev) {
      const chord = row.chords.find((item) => Math.abs(item.start - note.start) < 0.001)
      if (chord) {
        const annotation = new Annotation(chord.chord)
        annotation.setVerticalJustification('top')
        annotation.setTextLine(1)
        vexNote.addModifier(annotation, 0)
      }
    }
    if (note.lyric) {
      const lyric = new Annotation(note.lyric)
      lyric.setVerticalJustification('bottom')
      lyric.setTextLine(1)
      vexNote.addModifier(lyric, 0)
    }
    melodyTickables.push({ node: vexNote, beat: note.start, index: note.index })
    cursor = note.start - row.start + note.beats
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
      /** 该组首个音高（用于行内 y 换算） */
      pitch?: string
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
      const duration = durationSpec(group.beats)
      const vexNote = new StaveNote({
        keys,
        duration: duration.duration,
        clef,
      })
      if (duration.dots > 0) attachDots(vexNote)
      if (!track.isPercussion) {
        group.pitches.forEach((pitch, keyIndex) => {
          const accidental = accidentalOf(pitch)
          if (accidental) vexNote.addModifier(new Accidental(accidental), keyIndex)
        })
      }
      tickables.push({
        node: vexNote,
        beat: group.offset,
        index: group.indices[0],
        indices: group.indices,
        pitch: track.isPercussion ? drumPitchToPitchName(group.pitches[0]) : group.pitches[0],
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
        const melodyNote = row.melody.find((item) => item.index === index)
        geometry.melodyNotes.push({
          index,
          beat,
          x,
          // 行内 y 必须与指针的 localPoint 同一坐标系（VexFlow 的 getYs 含额外纵向偏移）
          y:
            (melodyNote ? yForPitch(melodyNote.pitch, layout.melody) : null) ??
            layout.melody.staveTop + layout.melody.staveHeight / 2,
        })
      }
    })
  }

  trackParts.forEach(({ track, band, stave, tickables, voice }) => {
    voice.draw(ctx, stave)
    const anchors: NoteAnchor[] = []
    const trackTicks: StaffGeometry['trackTicks'][string] = []
    tickables.forEach(({ node, beat, index, indices, pitch }) => {
      const x = node.getAbsoluteX()
      trackTicks.push({ beat, x })
      if (index === undefined) return
      // 打击乐不按音高定位（鼓键在五线谱上无固定线/间）；旋律轨沿用音级换算，保证与指针同一坐标系
      const y =
        track.isPercussion || !pitch
          ? band.staveTop + band.staveHeight / 2
          : yForPitch(pitch, band) ?? band.staveTop + band.staveHeight / 2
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
