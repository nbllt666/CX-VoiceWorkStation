/**
 * 导出 UI：WAV / MIDI / MusicXML 常驻；MP3 仅在 ffmpeg 可用时条件显示。
 *
 * `allowAudio={false}` 用于草稿导出——草稿不含音频，后端对 wav/mp3 必然 400，
 * 因此只暴露 MIDI / MusicXML 两种可谱面渲染的格式。
 */
import { Download, Loader2 } from 'lucide-react'
import { useI18n } from '@/i18n'
import type { TranslationKey } from '@/i18n'
import { cn } from '@/lib/cn'
import type { ExportFormat } from '@/api/types'

const FORMAT_LABEL: Record<ExportFormat, TranslationKey> = {
  wav: 'compose.exportWav',
  midi: 'compose.exportMidi',
  musicxml: 'compose.exportMusicXml',
  mp3: 'compose.exportMp3',
}

const SCORE_FORMATS: ExportFormat[] = ['midi', 'musicxml']

export interface ExportMenuProps {
  onExport: (format: ExportFormat) => void | Promise<void>
  mp3Available?: boolean
  /** 为 false 时只渲染 MIDI / MusicXML（草稿导出） */
  allowAudio?: boolean
  busyFormat?: ExportFormat | null
  disabled?: boolean
  compact?: boolean
}

export function ExportMenu({
  onExport,
  mp3Available = false,
  allowAudio = true,
  busyFormat = null,
  disabled = false,
  compact = false,
}: ExportMenuProps) {
  const { t } = useI18n()
  const formats = allowAudio
    ? mp3Available
      ? (['wav', ...SCORE_FORMATS, 'mp3'] as ExportFormat[])
      : (['wav', ...SCORE_FORMATS] as ExportFormat[])
    : SCORE_FORMATS

  return (
    <div
      className="flex flex-wrap items-center gap-1"
      aria-label={t('compose.export')}
    >
      {formats.map((format) => (
        <button
          key={format}
          type="button"
          disabled={disabled || busyFormat !== null}
          className={cn(
            'inline-flex items-center gap-1 rounded border border-border bg-surface-2 text-muted transition-colors',
            'hover:bg-surface-3 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50',
            compact ? 'h-6 px-1.5 text-[10px]' : 'h-7 px-2 text-[11px]',
          )}
          aria-label={t('compose.exportFormat', { format: t(FORMAT_LABEL[format]) })}
          onClick={() => void onExport(format)}
        >
          {busyFormat === format ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="h-3 w-3" aria-hidden="true" />
          )}
          {t(FORMAT_LABEL[format])}
        </button>
      ))}
    </div>
  )
}
