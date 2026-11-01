/**
 * 轨道头（名称/静音/独奏/增益/删除）与轨道泳道（片段渲染、拖动、修剪）。
 */
import { useRef } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { Button } from '@/components/ui'
import { cn } from '@/lib/cn'
import { ClipWaveform } from './ClipWaveform'
import { projectAssetUrl } from './api'
import type { TimelineApi } from './api'
import {
  MIN_CLIP_DURATION,
  clipDuration,
  collectSnapTargets,
  formatTimecode,
  moveClip,
  snapThreshold,
  trimClipEdge,
} from './model'
import type { AudioProject, TimelineClip, TimelineTrack } from './types'
import { useAssetPeaks } from './useAssetPeaks'
import { useProjectStore } from './useProjectStore'

export const TIMELINE_TRACK_HEIGHT = 64
export const TIMELINE_HEADER_WIDTH = 168

export interface TrackHeaderProps {
  track: TimelineTrack
  api?: TimelineApi
}

export function TrackHeader({ track, api }: TrackHeaderProps) {
  const setTrackPatch = useProjectStore((state) => state.setTrackPatch)
  const saveProject = useProjectStore((state) => state.saveProject)
  const removeTrack = useProjectStore((state) => state.removeTrack)

  const toggle = (field: 'muted' | 'solo') => {
    setTrackPatch(track.id, { [field]: !track[field] })
    void saveProject(api)
  }

  return (
    <div
      className="flex w-[168px] shrink-0 flex-col justify-center gap-1 border-b border-r border-border bg-surface px-2"
      style={{ height: TIMELINE_TRACK_HEIGHT }}
      data-testid="timeline-track-header"
    >
      <div className="flex items-center gap-1">
        <span
          className={cn(
            'shrink-0 rounded px-1 py-0.5 text-[9px] font-medium',
            track.type === 'audio'
              ? 'bg-accent/15 text-accent'
              : 'bg-warning/15 text-warning',
          )}
        >
          {track.type === 'audio' ? '音频' : '谱面'}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-fg" title={track.name}>
          {track.name}
        </span>
        <button
          type="button"
          className="grid h-4 w-4 shrink-0 place-items-center rounded text-[11px] text-muted hover:bg-danger/15 hover:text-danger"
          aria-label={`删除轨道 ${track.name}`}
          title="删除轨道"
          onClick={() => {
            removeTrack(track.id)
            void saveProject(api)
          }}
        >
          ×
        </button>
      </div>

      <div className="flex items-center gap-1">
        <button
          type="button"
          className={cn(
            'h-5 w-5 rounded text-[9px] font-semibold',
            track.muted ? 'bg-danger/20 text-danger' : 'bg-surface-3 text-muted hover:text-fg',
          )}
          aria-label={`静音轨道 ${track.name}`}
          aria-pressed={track.muted}
          onClick={() => toggle('muted')}
        >
          M
        </button>
        <button
          type="button"
          className={cn(
            'h-5 w-5 rounded text-[9px] font-semibold',
            track.solo ? 'bg-accent/25 text-accent' : 'bg-surface-3 text-muted hover:text-fg',
          )}
          aria-label={`独奏轨道 ${track.name}`}
          aria-pressed={track.solo}
          onClick={() => toggle('solo')}
        >
          S
        </button>
        <input
          type="range"
          min={0}
          max={2}
          step={0.01}
          value={track.gain}
          aria-label={`轨道增益 ${track.name}`}
          className="h-1.5 min-w-0 flex-1 cursor-pointer"
          style={{ accentColor: 'rgb(var(--vws-accent))' }}
          onChange={(event) => setTrackPatch(track.id, { gain: Number(event.target.value) })}
          onPointerUp={() => void saveProject(api)}
          onKeyUp={() => void saveProject(api)}
        />
        <span className="w-7 shrink-0 text-right font-mono text-[9px] text-muted">
          {track.gain.toFixed(2)}
        </span>
      </div>
    </div>
  )
}

export interface TrackLaneProps {
  project: AudioProject
  track: TimelineTrack
  zoom: number
  playhead: number
  width: number
  api?: TimelineApi
}

export function TrackLane({ project, track, zoom, playhead, width, api }: TrackLaneProps) {
  const selection = useProjectStore((state) => state.selection)
  const setPlayhead = useProjectStore((state) => state.setPlayhead)

  return (
    <div
      className="relative border-b border-border/70 bg-surface-2/20"
      style={{ height: TIMELINE_TRACK_HEIGHT, width }}
      data-testid={`timeline-lane-${track.id}`}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        setPlayhead((event.clientX - rect.left) / zoom)
      }}
    >
      {track.clips.map((clip) => (
        <TimelineClipView
          key={clip.id}
          project={project}
          track={track}
          clip={clip}
          zoom={zoom}
          playhead={playhead}
          selected={selection?.trackId === track.id && selection.clipId === clip.id}
          api={api}
        />
      ))}
    </div>
  )
}

interface TimelineClipViewProps {
  project: AudioProject
  track: TimelineTrack
  clip: TimelineClip
  zoom: number
  playhead: number
  selected: boolean
  api?: TimelineApi
}

type DragMode = 'move' | 'trim-start' | 'trim-end'

interface DragState {
  mode: DragMode
  startX: number
  origin: TimelineClip
  moved: boolean
}

function TimelineClipView({
  project,
  track,
  clip,
  zoom,
  playhead,
  selected,
  api,
}: TimelineClipViewProps) {
  const updateClip = useProjectStore((state) => state.updateClip)
  const saveProject = useProjectStore((state) => state.saveProject)
  const selectClip = useProjectStore((state) => state.selectClip)
  const dragRef = useRef<DragState | null>(null)
  const asset = project.assets.find((item) => item.id === clip.asset_id) ?? null
  const peaks = useAssetPeaks(project.id, asset, api)

  const duration = clipDuration(clip)
  const left = Math.max(0, clip.start) * zoom
  const minWidth = Math.max(10, MIN_CLIP_DURATION * zoom)
  const width = Math.max(minWidth, duration * zoom)

  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>, mode: DragMode) => {
    event.stopPropagation()
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragRef.current = { mode, startX: event.clientX, origin: clip, moved: false }
    selectClip({ trackId: track.id, clipId: clip.id })
  }

  const handleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    event.stopPropagation()
    const deltaSeconds = (event.clientX - drag.startX) / zoom
    if (Math.abs(event.clientX - drag.startX) > 1) drag.moved = true
    const targets = collectSnapTargets(project.tracks, clip.id, [playhead])

    if (drag.mode === 'move') {
      updateClip(track.id, clip.id, {
        start: moveClip(drag.origin, drag.origin.start + deltaSeconds, targets, snapThreshold(zoom))
          .start,
      })
      return
    }
    const trimmed = trimClipEdge(
      drag.origin,
      drag.mode === 'trim-start' ? 'start' : 'end',
      deltaSeconds,
      asset?.duration ?? Number.POSITIVE_INFINITY,
    )
    updateClip(track.id, clip.id, {
      start: trimmed.start,
      trim_in: trimmed.trim_in,
      trim_out: trimmed.trim_out,
    })
  }

  const endDrag = () => {
    const drag = dragRef.current
    dragRef.current = null
    if (drag?.moved) void saveProject(api)
  }

  const colorClass =
    track.type === 'audio'
      ? 'border-accent/60 bg-accent/20 text-accent'
      : 'border-warning/60 bg-warning/20 text-warning'

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`片段 ${asset?.filename ?? clip.asset_id} ${formatTimecode(clip.start)}`}
      aria-pressed={selected}
      className={cn(
        'absolute top-1.5 bottom-1.5 touch-none overflow-hidden rounded border',
        colorClass,
        selected ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface' : 'hover:brightness-110',
      )}
      style={{ left, width }}
      data-testid={`timeline-clip-${clip.id}`}
      onPointerDown={(event) => beginDrag(event, 'move')}
      onPointerMove={handleMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          selectClip({ trackId: track.id, clipId: clip.id })
        }
      }}
    >
      <div className="pointer-events-none absolute inset-0 px-1 py-0.5 opacity-80">
        <ClipWaveform
          peaks={peaks.peaks}
          assetDuration={peaks.duration ?? asset?.duration ?? 0}
          trimIn={clip.trim_in}
          trimOut={clip.trim_out}
          src={selected && asset ? projectAssetUrl(project.id, asset.path) : undefined}
          height={TIMELINE_TRACK_HEIGHT - 18}
          className="w-full"
        />
      </div>
      <div className="pointer-events-none absolute left-1 top-0.5 max-w-[calc(100%-8px)] truncate rounded bg-bg/70 px-1 text-[9px] font-medium text-fg">
        {asset?.filename ?? '素材缺失'}
      </div>
      <div
        role="presentation"
        aria-label="修剪片段起点"
        className="absolute inset-y-0 left-0 w-2 cursor-ew-resize rounded-l bg-fg/20 hover:bg-accent/70"
        data-testid={`timeline-trim-start-${clip.id}`}
        onPointerDown={(event) => beginDrag(event, 'trim-start')}
        onPointerMove={handleMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
      <div
        role="presentation"
        aria-label="修剪片段终点"
        className="absolute inset-y-0 right-0 w-2 cursor-ew-resize rounded-r bg-fg/20 hover:bg-accent/70"
        data-testid={`timeline-trim-end-${clip.id}`}
        onPointerDown={(event) => beginDrag(event, 'trim-end')}
        onPointerMove={handleMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
    </div>
  )
}

/** 轨道空态提示（无轨道时使用） */
export function TimelineEmptyTracks({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-md border border-dashed border-border bg-surface-2/40 p-4 text-xs text-muted">
      <span>还没有轨道。新增音频轨后即可导入/录制音频。</span>
      <Button size="sm" variant="secondary" onClick={onCreate}>
        新增音频轨
      </Button>
    </div>
  )
}
