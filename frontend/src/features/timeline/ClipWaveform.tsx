/**
 * 片段波形：
 * - 有服务端 peaks 时按 [trim_in, trim_out) 切片静态绘制；
 * - 无 peaks 但提供 src 时回退 WaveSurfer 解码（仅选中片段启用，避免多实例开销）；
 * - 无 peaks 且无 src / WaveSurfer 不可用时渲染占位纹理。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type WaveSurfer from 'wavesurfer.js'
import { slicePeaks } from './model'

export interface ClipWaveformProps {
  peaks: number[] | null
  assetDuration: number
  trimIn: number
  trimOut: number
  src?: string
  height?: number
  bars?: number
  className?: string
}

const VIEW_WIDTH = 100

export function ClipWaveform({
  peaks,
  assetDuration,
  trimIn,
  trimOut,
  src,
  height = 44,
  bars = 64,
  className,
}: ClipWaveformProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const instanceRef = useRef<WaveSurfer | null>(null)
  const [surferFailed, setSurferFailed] = useState(false)
  const values = useMemo(
    () => (peaks ? slicePeaks(peaks, assetDuration, trimIn, trimOut, bars) : []),
    [assetDuration, bars, peaks, trimIn, trimOut],
  )
  const max = useMemo(
    () => Math.max(0.0001, ...values.map((value) => Math.abs(value))),
    [values],
  )

  useEffect(() => {
    if (values.length > 0 || !src) return
    const audioContextCtor =
      window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!audioContextCtor) {
      setSurferFailed(true)
      return
    }
    let cancelled = false
    setSurferFailed(false)
    void (async () => {
      try {
        const { default: WaveSurferCtor } = await import('wavesurfer.js')
        if (cancelled || !containerRef.current) return
        const instance = WaveSurferCtor.create({
          container: containerRef.current,
          url: src,
          height,
          waveColor: '#9ca6b7',
          progressColor: '#5a9eff',
          cursorWidth: 0,
          interact: false,
          normalize: true,
        })
        instanceRef.current = instance
        instance.on('error', () => setSurferFailed(true))
      } catch {
        if (!cancelled) setSurferFailed(true)
      }
    })()
    return () => {
      cancelled = true
      instanceRef.current?.destroy()
      instanceRef.current = null
    }
  }, [height, src, values.length])

  if (values.length === 0 && src && !surferFailed) {
    return (
      <div
        ref={containerRef}
        className={className}
        style={{ height }}
        aria-hidden="true"
        data-testid="clip-waveform-surfer"
      />
    )
  }

  if (values.length === 0) {
    return (
      <div
        className={className}
        style={{ height }}
        aria-hidden="true"
        data-testid="clip-waveform-placeholder"
      >
        <div className="h-full w-full rounded-sm bg-[linear-gradient(135deg,rgba(255,255,255,0.08)_25%,transparent_25%,transparent_50%,rgba(255,255,255,0.08)_50%,rgba(255,255,255,0.08)_75%,transparent_75%)] bg-[length:8px_8px]" />
      </div>
    )
  }

  return (
    <svg
      viewBox={`0 0 ${VIEW_WIDTH} ${height}`}
      preserveAspectRatio="none"
      className={className}
      style={{ height }}
      aria-hidden="true"
      data-testid="clip-waveform"
    >
      {values.map((value, index) => {
        const barHeight = Math.max(1, (Math.abs(value) / max) * (height - 2))
        const width = VIEW_WIDTH / values.length
        return (
          <rect
            key={index}
            x={index * width}
            y={(height - barHeight) / 2}
            width={Math.max(0.4, width * 0.8)}
            height={barHeight}
            rx={0.4}
            fill="currentColor"
            opacity={0.55}
          />
        )
      })}
    </svg>
  )
}
