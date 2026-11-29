/**
 * 走带条：播放/暂停 / 停止 / 循环与区间 / 拍位跳转 / BPM / 跟随。
 *
 * 只消费共享 transport（TransportProvider），自身不创建播放实例。
 * 音源可能是本地合成预览或合成成品；成品态展示徽标并可一键回到本地预览。
 */
import { useEffect, useState } from 'react'
import { Eye, EyeOff, Pause, Play, Repeat, SkipBack, SkipForward, Square } from 'lucide-react'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'
import { useTransportBeat } from './music/playback'
import type { TransportState } from './music/playback'

export interface TransportBarProps {
  transport: TransportState
  disabled?: boolean
  /** BPM 提交：由上层写回草稿（走带与草稿统一） */
  onBpmCommit?: (bpm: number) => void
}

export function TransportBar({ transport, disabled = false, onBpmCommit }: TransportBarProps) {
  const { t } = useI18n()
  // 位置显示是本组件唯一的高频依赖：订阅拍位，避免整棵 Provider 子树跟着 10 Hz 重渲染
  const beat = useTransportBeat(transport)
  const [bpmDraft, setBpmDraft] = useState(String(transport.bpm))
  useEffect(() => {
    setBpmDraft(String(transport.bpm))
  }, [transport.bpm])
  const commitBpm = () => {
    const value = Number(bpmDraft)
    if (!Number.isFinite(value) || value <= 0) {
      setBpmDraft(String(transport.bpm))
      return
    }
    // 未编辑直接失焦：原样回填，不写草稿（工具面可写入 30–300 之外或分数 BPM）
    if (value === transport.bpm) {
      setBpmDraft(String(transport.bpm))
      return
    }
    // UI 与本地试听统一在 30–300；契约上限 400 留给工具面/脚本
    const next = Math.round(Math.min(300, Math.max(30, value)))
    setBpmDraft(String(next))
    transport.setBpm(next)
    onBpmCommit?.(next)
  }
  const beatLabel = `${Math.round(beat * 4) / 4}`
  const totalLabel = `${Math.max(1, Math.round(transport.totalBeats * 4) / 4)}`
  const maxBeat = Math.max(1, transport.totalBeats)

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-surface-2/50 px-2 py-1.5"
      aria-label={t('compose.transport')}
      data-testid="compose-transport-bar"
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
        onClick={transport.playing ? transport.pause : transport.play}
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
          max={maxBeat}
          step={0.25}
          value={beatLabel}
          aria-label={t('compose.seekBeat')}
          className="h-6 w-16 rounded border border-border bg-surface px-1 font-mono text-[11px] text-fg"
          onChange={(event) => transport.seek(Number(event.target.value) || 0)}
        />
      </label>

      <label className="flex items-center gap-1 text-[10px] text-muted">
        {t('compose.bpm')}
        <input
          type="number"
          min={30}
          max={300}
          step={1}
          value={bpmDraft}
          aria-label={t('compose.bpm')}
          title={transport.source === 'master' ? t('compose.masterBpmLocked') : undefined}
          disabled={disabled || transport.source === 'master'}
          className="h-6 w-14 rounded border border-border bg-surface px-1 font-mono text-[11px] text-fg disabled:opacity-50"
          onChange={(event) => setBpmDraft(event.target.value)}
          onBlur={commitBpm}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
      </label>

      {transport.loop ? (
        <span className="flex items-center gap-1 text-[10px] text-muted">
          {t('compose.loopRange')}
          <input
            type="number"
            min={0}
            max={maxBeat}
            step={0.25}
            value={Math.round(transport.loopStart * 4) / 4}
            aria-label={t('compose.loopStart')}
            className="h-6 w-14 rounded border border-border bg-surface px-1 font-mono text-[11px] text-fg"
            onChange={(event) => transport.setLoopRange(Number(event.target.value) || 0, transport.loopEnd)}
          />
          <span aria-hidden="true">–</span>
          <input
            type="number"
            min={0}
            max={maxBeat}
            step={0.25}
            value={Math.round(transport.loopEnd * 4) / 4}
            aria-label={t('compose.loopEnd')}
            className="h-6 w-14 rounded border border-border bg-surface px-1 font-mono text-[11px] text-fg"
            onChange={(event) => transport.setLoopRange(transport.loopStart, Number(event.target.value) || 0)}
          />
        </span>
      ) : null}

      <button
        type="button"
        className={cn(
          'grid h-7 w-7 place-items-center rounded',
          transport.follow ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-surface-3 hover:text-fg',
        )}
        aria-label={t('compose.follow')}
        aria-pressed={transport.follow}
        title={t('compose.follow')}
        disabled={disabled}
        onClick={transport.toggleFollow}
      >
        {transport.follow ? (
          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </button>

      <span className="font-mono text-[10px] text-muted" data-testid="transport-position">
        {beatLabel} / {totalLabel} · {transport.bpm} BPM
      </span>
      {transport.source === 'master' ? (
        <span className="flex items-center gap-1" data-testid="transport-master-badge">
          <span className="rounded bg-success/15 px-1 py-0.5 text-[10px] text-success">
            {t('compose.masterBadge')}
          </span>
          <button
            type="button"
            className="rounded px-1 text-[10px] text-muted underline-offset-2 hover:text-fg hover:underline"
            onClick={transport.exitMaster}
          >
            {t('compose.backToPreview')}
          </button>
        </span>
      ) : null}
      {transport.error ? (
        <span className="text-[10px] text-danger" role="status">
          {transport.error}
        </span>
      ) : null}
      <span className="ml-auto text-[10px] text-muted/70">
        {transport.source === 'master' ? t('compose.masterHint') : t('compose.previewHint')}
      </span>
    </div>
  )
}
