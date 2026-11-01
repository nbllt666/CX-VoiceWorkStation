/**
 * 走带条：播放 / 停止 / 循环 / 拍位跳转（本地预览，Tone.js）。
 */
import { Pause, Play, Repeat, SkipBack, SkipForward, Square } from 'lucide-react'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'
import type { TransportState } from './music/playback'

export interface TransportBarProps {
  transport: TransportState
  bpm?: number
  disabled?: boolean
}

export function TransportBar({ transport, bpm = 120, disabled = false }: TransportBarProps) {
  const { t } = useI18n()
  const beatLabel = `${Math.round(transport.beat * 4) / 4}`
  const totalLabel = `${Math.max(1, Math.round(transport.totalBeats * 4) / 4)}`

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-surface-2/50 px-2 py-1.5"
      aria-label={t('compose.transport')}
    >
      <button
        type="button"
        className="grid h-7 w-7 place-items-center rounded text-muted hover:bg-surface-3 hover:text-fg disabled:opacity-40"
        aria-label={t('compose.prevBeat')}
        disabled={disabled}
        onClick={() => transport.jumpBeats(-1)}
      >
        <SkipBack className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        className={cn(
          'grid h-7 w-7 place-items-center rounded',
          transport.playing ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-surface-3 hover:text-fg',
        )}
        aria-label={transport.playing ? t('compose.pause') : t('compose.play')}
        aria-pressed={transport.playing}
        disabled={disabled || transport.totalBeats <= 0}
        onClick={transport.play}
      >
        {transport.playing ? (
          <Pause className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </button>
      <button
        type="button"
        className="grid h-7 w-7 place-items-center rounded text-muted hover:bg-surface-3 hover:text-fg disabled:opacity-40"
        aria-label={t('compose.stop')}
        disabled={disabled}
        onClick={transport.stop}
      >
        <Square className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        className={cn(
          'grid h-7 w-7 place-items-center rounded',
          transport.loop ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-surface-3 hover:text-fg',
        )}
        aria-label={t('compose.loop')}
        aria-pressed={transport.loop}
        disabled={disabled}
        onClick={transport.toggleLoop}
      >
        <Repeat className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        className="grid h-7 w-7 place-items-center rounded text-muted hover:bg-surface-3 hover:text-fg disabled:opacity-40"
        aria-label={t('compose.nextBeat')}
        disabled={disabled}
        onClick={() => transport.jumpBeats(1)}
      >
        <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      <label className="flex items-center gap-1 text-[10px] text-muted">
        {t('compose.seekBeat')}
        <input
          type="number"
          min={0}
          max={Math.max(1, transport.totalBeats)}
          step={0.25}
          value={beatLabel}
          aria-label={t('compose.seekBeat')}
          className="h-6 w-16 rounded border border-border bg-surface px-1 font-mono text-[11px] text-fg"
          onChange={(event) => transport.seek(Number(event.target.value) || 0)}
        />
      </label>
      <span className="font-mono text-[10px] text-muted" data-testid="transport-position">
        {beatLabel} / {totalLabel} · {bpm} BPM
      </span>
      {transport.error ? (
        <span className="text-[10px] text-danger" role="status">
          {transport.error}
        </span>
      ) : null}
      <span className="ml-auto text-[10px] text-muted/70">{t('compose.previewHint')}</span>
    </div>
  )
}
