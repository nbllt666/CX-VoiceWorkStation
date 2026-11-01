import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Pause, Play } from 'lucide-react'
import type WaveSurfer from 'wavesurfer.js'
import { Button } from '@/components/ui'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'

export interface WaveformPlayerProps {
  src: string
  peaks?: number[]
  duration?: number
  downloadName?: string
  label?: string
  height?: number
  className?: string
}

const BAR_COUNT = 96

function samplePeaks(peaks: number[], count: number): number[] {
  if (peaks.length <= count) return peaks
  const step = peaks.length / count
  return Array.from({ length: count }, (_, index) =>
    peaks[Math.min(peaks.length - 1, Math.floor(index * step))] ?? 0,
  )
}

function PeaksWaveform({ peaks, height }: { peaks: number[]; height: number }) {
  const { t } = useI18n()
  const values = useMemo(() => samplePeaks(peaks, BAR_COUNT), [peaks])
  const max = useMemo(() => Math.max(0.0001, ...values.map((value) => Math.abs(value))), [values])
  const innerHeight = Math.max(16, height - 8)
  return (
    <svg
      role="img"
      aria-label={t('audio.waveform')}
      viewBox={`0 0 ${BAR_COUNT} ${innerHeight}`}
      preserveAspectRatio="none"
      className="block w-full text-accent"
      style={{ height }}
    >
      {values.map((value, index) => {
        const barHeight = Math.max(1, (Math.abs(value) / max) * (innerHeight - 2))
        return (
          <rect
            key={index}
            x={index + 0.2}
            y={(innerHeight - barHeight) / 2}
            width={0.6}
            height={barHeight}
            rx={0.3}
            fill="currentColor"
            opacity={0.85}
          />
        )
      })}
    </svg>
  )
}

function accentColor(token: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue(token).trim()
  return raw ? `rgb(${raw})` : fallback
}

/**
 * 波形播放器：
 * - 有服务端 peaks 时直接绘制静态波形（无额外解码成本）；
 * - peaks 缺失（T12 未就绪 / 接口失败）时回退 WaveSurfer 解码；
 * - WaveSurfer 不可用（如 jsdom/无 AudioContext）时保留原生 audio 播放。
 */
export function WaveformPlayer({
  src,
  peaks,
  downloadName,
  label,
  height = 56,
  className,
}: WaveformPlayerProps) {
  const { t } = useI18n()
  const containerRef = useRef<HTMLDivElement>(null)
  const [waveSurferReady, setWaveSurferReady] = useState(false)
  const [waveSurferFailed, setWaveSurferFailed] = useState(false)
  const [playing, setPlaying] = useState(false)
  const instanceRef = useRef<WaveSurfer | null>(null)

  const hasPeaks = Boolean(peaks && peaks.length > 1)

  useEffect(() => {
    if (!src || hasPeaks) return
    // 无 AudioContext 的环境（如 jsdom、极端裁剪浏览器）直接回退原生播放，
    // 避免 WaveSurfer 在无法解码时抛出噪声错误。
    const audioContextCtor =
      window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!audioContextCtor) {
      setWaveSurferFailed(true)
      return
    }
    let cancelled = false
    setWaveSurferReady(false)
    setWaveSurferFailed(false)
    setPlaying(false)

    void (async () => {
      try {
        const { default: WaveSurferCtor } = await import('wavesurfer.js')
        if (cancelled || !containerRef.current) return
        const instance = WaveSurferCtor.create({
          container: containerRef.current,
          url: src,
          height,
          waveColor: accentColor('--vws-muted', '#9ca6b7'),
          progressColor: accentColor('--vws-accent', '#5a9eff'),
          cursorColor: accentColor('--vws-accent', '#5a9eff'),
          normalize: true,
          interact: true,
        })
        instanceRef.current = instance
        instance.on('ready', () => {
          if (!cancelled) setWaveSurferReady(true)
        })
        instance.on('play', () => setPlaying(true))
        instance.on('pause', () => setPlaying(false))
        instance.on('finish', () => setPlaying(false))
        instance.on('error', () => {
          if (!cancelled) setWaveSurferFailed(true)
        })
      } catch {
        if (!cancelled) setWaveSurferFailed(true)
      }
    })()

    return () => {
      cancelled = true
      instanceRef.current?.destroy()
      instanceRef.current = null
    }
  }, [src, hasPeaks, height])

  const showNativeAudio = hasPeaks || waveSurferFailed || !waveSurferReady

  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      {hasPeaks ? (
        <div className="overflow-hidden rounded-md border border-border bg-surface-2/40">
          <PeaksWaveform peaks={peaks as number[]} height={height} />
        </div>
      ) : (
        <div className="relative overflow-hidden rounded-md border border-border bg-surface-2/40">
          <div ref={containerRef} style={{ height }} aria-label={t('audio.waveform')} />
          {!waveSurferReady && !waveSurferFailed ? (
            <div
              className="pointer-events-none absolute inset-0 flex items-center justify-center text-[10px] text-muted"
              aria-hidden="true"
            >
              {t('common.loading')}
            </div>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {waveSurferReady && !hasPeaks ? (
          <Button
            size="sm"
            variant="secondary"
            iconLeft={
              playing ? (
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
              )
            }
            onClick={() => {
              const instance = instanceRef.current
              if (!instance) return
              void instance.playPause()
            }}
          >
            {playing ? t('transport.stop') : t('cover.play')}
          </Button>
        ) : null}

        {showNativeAudio ? (
          <audio
            controls
            preload="metadata"
            src={src}
            aria-label={label ?? t('audio.play')}
            className="h-8 w-full min-w-[180px] flex-1"
          />
        ) : null}

        {downloadName ? (
          <a
            href={src}
            download={downloadName}
            className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            {t('audio.download')}
          </a>
        ) : null}
      </div>
    </div>
  )
}
