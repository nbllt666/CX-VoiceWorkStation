/**
 * 时间线标尺：按缩放计算刻度间隔，点击/拖动设置播放头。
 */
import { useMemo } from 'react'
import { formatTimecode, roundSeconds, timeStepForZoom } from './model'

export interface TimelineRulerProps {
  totalDuration: number
  zoom: number
  playhead: number
  onSeek: (seconds: number) => void
  width?: number
  height?: number
}

export function TimelineRuler({
  totalDuration,
  zoom,
  playhead,
  onSeek,
  width: explicitWidth,
  height = 30,
}: TimelineRulerProps) {
  const width = explicitWidth ?? Math.max(1, totalDuration * zoom)
  const step = timeStepForZoom(zoom)
  const ticks = useMemo(() => {
    const visibleSeconds = Math.max(totalDuration, width / zoom)
    const count = Math.ceil(visibleSeconds / step) + 1
    return Array.from({ length: Math.max(1, count) }, (_, index) => index * step)
  }, [step, totalDuration, width, zoom])

  const seekFromEvent = (clientX: number, target: HTMLDivElement) => {
    const rect = target.getBoundingClientRect()
    const seconds = Math.max(0, (clientX - rect.left) / zoom)
    onSeek(roundSeconds(Math.min(seconds, Math.max(totalDuration, 0))))
  }

  return (
    <div
      className="sticky top-0 z-10 cursor-pointer select-none border-b border-border bg-surface-2/95 backdrop-blur"
      style={{ height, width }}
      role="slider"
      aria-label="时间线标尺"
      aria-valuemin={0}
      aria-valuemax={Math.max(1, Math.round(totalDuration))}
      aria-valuenow={Math.round(playhead)}
      tabIndex={0}
      data-testid="timeline-ruler"
      onPointerDown={(event) => {
        (event.currentTarget as HTMLDivElement).setPointerCapture?.(event.pointerId)
        seekFromEvent(event.clientX, event.currentTarget)
      }}
      onPointerMove={(event) => {
        if (event.buttons !== 0) seekFromEvent(event.clientX, event.currentTarget)
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight') onSeek(roundSeconds(playhead + step))
        if (event.key === 'ArrowLeft') onSeek(roundSeconds(Math.max(0, playhead - step)))
      }}
    >
      <div className="relative h-full">
        {ticks.map((time) => (
          <div
            key={time}
            className="absolute top-0 flex h-full flex-col justify-end pb-1"
            style={{ left: time * zoom }}
          >
            <span className="absolute left-1 top-1 whitespace-nowrap font-mono text-[10px] text-muted">
              {formatTimecode(time)}
            </span>
            <span className="h-2 w-px bg-border-strong" />
          </div>
        ))}
        <div
          className="absolute top-0 h-full w-px bg-accent/70"
          style={{ left: Math.max(0, playhead) * zoom }}
          aria-hidden="true"
        />
      </div>
    </div>
  )
}
