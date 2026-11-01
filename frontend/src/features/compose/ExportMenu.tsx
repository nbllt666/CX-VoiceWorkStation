/**
 * 导出 UI：WAV / MIDI / MusicXML 常驻；MP3 仅在 ffmpeg 可用时条件显示。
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

const BASE_FORMATS: ExportFormat[] = ['wav', 'midi', 'musicxml']

export interface ExportMenuProps {
  onExport: (format: ExportFormat) => void | Promise<void>
  mp3Available?: boolean
  busyFormat?: ExportFormat | null
  disabled?: boolean
  compact?: boolean
}

export function ExportMenu({
  onExport,
  mp3Available = false,
  busyFormat = null,
  disabled = false,
  compact = false,
}: ExportMenuProps) {
  const { t } = useI18n()
  const formats = mp3Available ? [...BASE_FORMATS, 'mp3' as const] : BASE_FORMATS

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
